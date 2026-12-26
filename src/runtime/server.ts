import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { hashSeed } from '../generator/heuristics';
import { buildGraph, type DepGraph, type GraphOptions } from '../graph/graph';
import { findComponent } from '../analyzer/components';
import { buildVariants } from '../generator/variants';
import { compileProps, type Overrides } from '../props/overrides';
import { LoadOrder } from './loadOrder';
import { detectProviders, providersModule, SETUP_FILES, type ProviderSetup } from './providers';
import {
  DEPS_PREFIX, ENTRY_PREFIX, FIXTURE_PREFIX, PREVIEW_PREFIX, PROPS_PREFIX, PROVIDERS_ID, PROXY_PREFIX, REAL_QUERY, RUNTIME_ID,
  depsModule, entryModule, proxyModule, toPosix, virtualFixtureModule, type Wrap,
} from './modules';

export { findProjectRoot } from '../project';

// Vite is ESM-only in recent versions. esbuild rewrites `import()` to `require()` when
// bundling to CJS, so hide a real dynamic import inside Function. Sandboxed runtimes
// (e.g. vitest's VM) reject that form; fall back to a plain import() there.
const nativeImport = new Function('specifier', 'return import(specifier)') as (s: string) => Promise<any>;
async function importESM(specifier: string): Promise<any> {
  try {
    return await nativeImport(specifier);
  } catch (err) {
    if (err instanceof Error && /dynamic import callback/i.test(err.message)) {
      return import(/* @vite-ignore */ specifier);
    }
    throw err;
  }
}

export interface PreviewTarget {
  componentFile: string;
  exportName: string;
  displayName: string;
  fixtureFile: string;
}

export interface ServerOptions {
  projectRoot: string;
  /** Path to media/client.js (the browser runtime). */
  runtimeFile: string;
  port?: number;
  /** Project-relative files imported before each preview (global CSS etc.). */
  globalImports?: string[];
  /** Options for dependency analysis (seed, faker map). */
  graph?: GraphOptions;
  /** Preview setup file to use instead of <projectRoot>/fixturist.preview.tsx. */
  setupFile?: string;
  log?: (line: string) => void;
}

/** Per-preview state shared between the middleware and the plugin hooks. */
interface PreviewState {
  target: PreviewTarget;
  graph?: DepGraph;
  /** Compiled prop overrides by version; the page imports PROPS_PREFIX + key/version.js. */
  props?: Map<number, string>;
}

export interface PropsModule {
  /** Path the preview page imports, or undefined when nothing needs compiling. */
  module?: string;
  /** Props whose code did not compile. */
  errors: Record<string, string>;
}

let propsVersion = 0;
const KEEP_PROPS_VERSIONS = 8;

/** Loads the project's own copy of Vite so its config and plugins behave exactly as in `npm run dev`. */
async function loadVite(projectRoot: string): Promise<any> {
  const req = createRequire(path.join(projectRoot, 'package.json'));
  let pkgJson: string;
  try {
    pkgJson = req.resolve('vite/package.json');
  } catch {
    throw new Error(
      `Vite was not found in ${projectRoot}. Fixturist v0.1 previews Vite projects — run "npm install" there, or add Vite to the project.`,
    );
  }
  const entry = path.join(path.dirname(pkgJson), 'dist', 'node', 'index.js');
  return importESM(pathToFileURL(entry).href);
}

/**
 * Plugins that only make sense for the whole app: they type-check or lint every file
 * and show the results as an overlay, which buries the one component being previewed.
 */
const APP_ONLY_PLUGINS = /^(vite-plugin-checker|vite:checker|vite:eslint|vite-plugin-eslint|eslint)$/;

/** Flattens Vite's plugin option (nested arrays, promises, falsy entries) into a list. */
async function flattenPlugins(option: unknown): Promise<any[]> {
  const value = await option;
  if (!value) return [];
  if (Array.isArray(value)) return (await Promise.all(value.map(flattenPlugins))).flat();
  return [value];
}

/** The project's vite.config, minus app-only plugins. */
async function loadUserConfig(
  loadConfigFromFile: any,
  projectRoot: string,
  log: (line: string) => void,
): Promise<Record<string, any>> {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, undefined, projectRoot, 'warn');
  if (!loaded) return {};
  const config = { ...loaded.config };
  const plugins = await flattenPlugins(config.plugins);
  const dropped = plugins.filter((p) => APP_ONLY_PLUGINS.test(p?.name ?? ''));
  if (dropped.length) log(`Not loading app-only Vite plugins in previews: ${dropped.map((p) => p.name).join(', ')}`);
  config.plugins = plugins.filter((p) => !APP_ONLY_PLUGINS.test(p?.name ?? ''));
  return config;
}

export class PreviewServer {
  private constructor(
    private readonly vite: any,
    readonly projectRoot: string,
    readonly origin: string,
    /** Shared with the Vite plugin, which looks previews up by key. */
    private readonly previews: Map<string, PreviewState>,
  ) {}

  static async start(opts: ServerOptions): Promise<PreviewServer> {
    const { createServer, loadConfigFromFile, mergeConfig } = await loadVite(opts.projectRoot);
    const log = opts.log ?? (() => {});
    const previews = new Map<string, PreviewState>();
    const runtimeSource = fs.readFileSync(opts.runtimeFile, 'utf8');
    let providers: ProviderSetup = detectProviders(opts.projectRoot);
    if (opts.setupFile) providers = { ...providers, setupFile: path.resolve(opts.setupFile) };
    const describe = (p: ProviderSetup) =>
      [p.router && 'Router', p.mobx && 'MobX stores', p.styledComponents && 'styled-components theme', p.reactQuery && 'React Query',
        p.i18nInit && `i18n (${path.relative(opts.projectRoot, p.i18nInit)})`, p.setupFile && path.basename(p.setupFile)]
        .filter(Boolean).join(', ') || 'none';
    log(`Preview providers: ${describe(providers)}`);
    /** Absolute posix path -> exports wrapped by its proxy. Union over all previews. */
    const proxied = new Map<string, { wraps: Map<string, Wrap>; hasDefault: boolean }>();
    let vite: any;
    const loadOrder = new LoadOrder(opts.projectRoot);
    /** Logged once per preview and set of preloads, so reloads don't repeat it. */
    const loggedPreloads = new Map<string, string>();

    const globalImports = (() => {
      const configured = opts.globalImports ?? [];
      const candidates = configured.length > 0 ? configured : ['src/index.css'];
      return candidates
        .map((p) => path.resolve(opts.projectRoot, p))
        .filter((p) => fs.existsSync(p));
    })();

    const invalidate = (id: string) => {
      const mod = vite?.moduleGraph.getModuleById(id);
      if (mod) vite.moduleGraph.invalidateModule(mod);
    };

    /**
     * Re-analyses a preview's dependency graph (on every page load, so new imports
     * and new child fixture files are picked up) and grows the proxy set.
     */
    const refresh = (key: string, state: PreviewState) => {
      try {
        state.graph = buildGraph(state.target.componentFile, opts.projectRoot, opts.graph);
      } catch (err) {
        log(`Dependency analysis failed for ${state.target.displayName}: ${err instanceof Error ? err.message : err}`);
        state.graph = undefined;
      }
      /** Files whose proxy changed: newly proxied, or wrapping more exports than before. */
      const changed = new Set<string>();
      for (const d of state.graph?.deps ?? []) {
        const file = toPosix(d.file);
        let entry = proxied.get(file);
        if (!entry) {
          entry = { wraps: new Map(), hasDefault: false };
          proxied.set(file, entry);
          changed.add(file);
        }
        if (!entry.wraps.has(d.exportName)) {
          entry.wraps.set(d.exportName, { exportName: d.exportName, key: d.key, kind: d.kind });
          changed.add(file);
        }
      }
      for (const f of state.graph?.filesWithDefault ?? []) {
        const entry = proxied.get(toPosix(f));
        if (entry && !entry.hasDefault) {
          entry.hasDefault = true;
          changed.add(toPosix(f));
        }
      }
      // Modules transformed before a file became proxied still import the real file directly:
      // re-transform just those importers (not the whole graph, which is slow in big apps).
      for (const file of changed) {
        invalidate(PROXY_PREFIX + file);
        for (const mod of vite?.moduleGraph.getModulesByFile(file) ?? []) {
          if (mod.id?.includes(REAL_QUERY)) continue;
          for (const importer of mod.importers) {
            if (!importer.id?.startsWith(PROXY_PREFIX)) vite.moduleGraph.invalidateModule(importer);
          }
        }
      }
      invalidate('\0' + ENTRY_PREFIX + key + '.js');
      invalidate('\0' + DEPS_PREFIX + key + '.js');
      invalidate('\0' + FIXTURE_PREFIX + key + '.js');
      const counts = state.graph?.deps.reduce<Record<string, number>>((acc, d) => ({ ...acc, [d.defaultMode]: (acc[d.defaultMode] ?? 0) + 1 }), {});
      log(`${state.target.displayName}: ${state.graph?.deps.length ?? 0} dependencies ${JSON.stringify(counts ?? {})}`);
    };

    const plugin = {
      name: 'fixturist',
      // Must run before Vite's own resolver, or relative imports never reach resolveId.
      enforce: 'pre' as const,
      api: {
        /**
         * @vitejs/plugin-react calls this for every file it runs Babel on. Babel resolves
         * plugins named in vite.config (e.g. '@babel/plugin-proposal-decorators') from its
         * `cwd`, which defaults to process.cwd() — `/` inside VS Code. Pin it to the project.
         */
        reactBabel(babelOptions: { cwd?: string }) {
          if (!babelOptions.cwd) babelOptions.cwd = opts.projectRoot;
        },
      },
      configureServer(server: any) {
        server.middlewares.use(async (req: any, res: any, next: any) => {
          const url: string = req.url ?? '';
          if (!url.startsWith(PREVIEW_PREFIX)) return next();
          const key = url.slice(PREVIEW_PREFIX.length).split(/[?#]/)[0];
          const state = previews.get(key);
          if (!state) {
            res.statusCode = 404;
            res.end('Unknown Fixturist preview. Re-open it from VS Code.');
            return;
          }
          refresh(key, state);
          // Pick up a fixturist.preview.tsx created or removed since the last load.
          const setupFile = opts.setupFile
            ? path.resolve(opts.setupFile)
            : SETUP_FILES.map((f) => path.join(opts.projectRoot, f)).find((f) => fs.existsSync(f));
          if (setupFile !== providers.setupFile) {
            providers = { ...providers, setupFile };
            log(`Preview providers: ${describe(providers)}`);
          }
          invalidate('\0' + PROVIDERS_ID);
          const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${state.target.displayName} · Fixturist</title>
  </head>
  <body>
    <div id="fixturist-root"></div>
    <script type="module" src="${ENTRY_PREFIX}${key}.js"></script>
  </body>
</html>`;
          try {
            const out = await server.transformIndexHtml(url, html);
            res.setHeader('Content-Type', 'text/html');
            res.setHeader('Cache-Control', 'no-store');
            res.end(out);
          } catch (err) {
            next(err);
          }
        });
      },

      async resolveId(this: any, source: string, importer: string | undefined, options: any) {
        if (source === PROVIDERS_ID) return '\0' + source;
        if (source.startsWith(PROPS_PREFIX)) return '\0' + source.split('?')[0];
        if (source === RUNTIME_ID || source.startsWith(ENTRY_PREFIX) || source.startsWith(DEPS_PREFIX) || source.startsWith(FIXTURE_PREFIX)) return '\0' + source;
        if (!importer || proxied.size === 0 || source.startsWith('\0') || source.includes(REAL_QUERY)) return undefined;
        if (importer.startsWith(PROXY_PREFIX)) return undefined;
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved || resolved.external || resolved.id.includes('?') || resolved.id.startsWith('\0')) return undefined;
        return proxied.has(toPosix(resolved.id)) ? PROXY_PREFIX + toPosix(resolved.id) : undefined;
      },

      load(id: string) {
        if (id === '\0' + RUNTIME_ID) return runtimeSource;
        if (id === '\0' + PROVIDERS_ID) return providersModule(providers, RUNTIME_ID);
        if (id.startsWith(PROXY_PREFIX)) {
          const file = id.slice(PROXY_PREFIX.length);
          const entry = proxied.get(file);
          return proxyModule(file, entry ? [...entry.wraps.values()] : [], entry?.hasDefault ?? false);
        }
        if (id.startsWith('\0' + PROPS_PREFIX)) {
          const [key, version] = id.slice(1 + PROPS_PREFIX.length).replace(/\.js$/, '').split('/');
          return previews.get(key)?.props?.get(Number(version)) ?? 'export default {};';
        }
        if (id.startsWith('\0' + DEPS_PREFIX)) {
          const key = id.slice(1 + DEPS_PREFIX.length).replace(/\.js$/, '');
          const graph = previews.get(key)?.graph;
          return graph ? depsModule(graph) : 'export default {};';
        }
        if (id.startsWith('\0' + FIXTURE_PREFIX)) {
          const key = id.slice(1 + FIXTURE_PREFIX.length).replace(/\.js$/, '');
          const state = previews.get(key);
          if (!state) return 'export default { variants: { default: {} } };';
          try {
            const component = findComponent(state.target.componentFile, state.target.exportName);
            return virtualFixtureModule(state.target.exportName, buildVariants(component, opts.graph));
          } catch (err) {
            log(`Generating fixtures for ${state.target.displayName} failed: ${err instanceof Error ? err.stack : err}`);
            return 'export default { variants: { default: {} } };';
          }
        }
        if (id.startsWith('\0' + ENTRY_PREFIX)) {
          const key = id.slice(1 + ENTRY_PREFIX.length).replace(/\.js$/, '');
          const state = previews.get(key);
          if (!state) return `throw new Error('Unknown Fixturist preview ${key}');`;
          const { target } = state;
          let preloads: string[] = [];
          try {
            // FIXTURIST_APP_LOAD_ORDER=0 turns this off (for comparing, or if it ever misjudges).
            if (process.env.FIXTURIST_APP_LOAD_ORDER !== '0') preloads = loadOrder.preloadsFor([providers.setupFile, providers.i18nInit, target.componentFile].filter((f): f is string => !!f));
          } catch (err) {
            log(`Working out the app's load order failed: ${err instanceof Error ? err.message : err}`);
          }
          const summary = preloads.map((f) => path.relative(opts.projectRoot, f)).join(', ');
          if (preloads.length && loggedPreloads.get(key) !== summary) {
            log(`${target.displayName}: ${preloads.length} import cycle${preloads.length > 1 ? 's' : ''} loaded in the app's order, starting from ${summary}`);
          }
          loggedPreloads.set(key, summary);
          return entryModule({
            preloads,
            key,
            componentFile: target.componentFile,
            exportName: target.exportName,
            displayName: target.displayName,
            fixtureFile: fs.existsSync(target.fixtureFile) ? target.fixtureFile : undefined,
            globalImports,
          });
        }
        return undefined;
      },
    };

    const userConfig = await loadUserConfig(loadConfigFromFile, opts.projectRoot, log);
    vite = await createServer(
      mergeConfig(userConfig, {
        root: opts.projectRoot,
        // Already loaded above, with app-only plugins removed.
        configFile: false,
        mode: 'development',
        clearScreen: false,
        logLevel: 'warn',
        plugins: [plugin],
        server: {
          port: opts.port ?? 5199,
          strictPort: false,
          open: false,
        },
        optimizeDeps: {
          // Pre-bundle what every preview needs, so the first load doesn't trigger a reload.
          include: ['react', 'react-dom/client'],
        },
      }),
    );
    // Imports changed: the app's load order may have too.
    for (const event of ['change', 'add', 'unlink']) vite.watcher?.on(event, (file: string) => loadOrder.invalidate(file));
    await vite.listen();
    const local: string | undefined = vite.resolvedUrls?.local?.[0];
    const origin = (local ?? `http://localhost:${vite.config.server.port}/`).replace(/\/$/, '');
    log(`Preview server for ${opts.projectRoot} running at ${origin}`);

    return new PreviewServer(vite, opts.projectRoot, origin, previews);
  }

  /** Registers a component and returns its preview URL. */
  register(target: PreviewTarget): string {
    const key = previewKey(target.componentFile, target.exportName);
    const existing = this.previews.get(key);
    if (existing) existing.target = target;
    else this.previews.set(key, { target });
    return `${this.origin}${PREVIEW_PREFIX}${key}`;
  }

  /**
   * Compiles prop values set in the panel (typed code, codebase picks) into a module the
   * preview page imports. Each call gets a new URL, so the page never sees a stale copy.
   */
  setProps(componentFile: string, exportName: string, overrides: Overrides): PropsModule {
    const key = previewKey(componentFile, exportName);
    const state = this.previews.get(key);
    if (!state) throw new Error('Unknown preview; re-open it.');
    const { source, errors } = compileProps(overrides, path.dirname(componentFile));
    const version = ++propsVersion;
    state.props ??= new Map();
    state.props.set(version, source);
    for (const old of state.props.keys()) if (state.props.size > KEEP_PROPS_VERSIONS) state.props.delete(old);
    return { module: `${PROPS_PREFIX}${key}/${version}.js`, errors };
  }

  /** Last analysed dependency graph for a preview (after its page has loaded). */
  graphFor(componentFile: string, exportName: string): DepGraph | undefined {
    return this.previews.get(previewKey(componentFile, exportName))?.graph;
  }

  async close(): Promise<void> {
    await this.vite.close();
  }
}

export const previewKey = (componentFile: string, exportName: string) => hashSeed(componentFile, exportName).toString(36);
