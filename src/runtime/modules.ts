import path from 'node:path';
import type { Dep, DepGraph } from '../graph/graph';
import { emit } from '../generator/values';
import type { Variant } from '../generator/variants';

export const RUNTIME_ID = '/@fixturist/runtime.js';
export const ENTRY_PREFIX = '/@fixturist/entry/';
export const DEPS_PREFIX = '/@fixturist/deps/';
/** Fixtures generated in memory for components without a fixture file. */
export const FIXTURE_PREFIX = '/@fixturist/fixture/';
export const PREVIEW_PREFIX = '/__fixturist/preview/';
/** Props set in the panel from typed code or the codebase: PROPS_PREFIX + key/version.js. */
export const PROPS_PREFIX = '/@fixturist/props/';
/** Providers every preview is wrapped in (router, stores, theme, project setup). */
export const PROVIDERS_ID = '/@fixturist/providers.js';
/** Resolved id of a module proxy: PROXY_PREFIX + absolute posix path. */
export const PROXY_PREFIX = '\0fixturist-dep:';
/** Query that marks the original module behind a proxy. */
export const REAL_QUERY = 'fixturist-real';

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Posix form used for Vite ids and map keys. */
export const toPosix = (file: string) => file.split(path.sep).join('/');

/** Vite URL for an absolute file path. */
export function fsUrl(file: string): string {
  const p = toPosix(file);
  return `/@fs${p.startsWith('/') ? '' : '/'}${p}`;
}

export interface Wrap {
  exportName: string;
  key: string;
  kind: Dep['kind'];
}

/**
 * Stand-in for a project module: re-exports everything from the real module,
 * but routes components and hooks through the runtime's `__dep` wrapper.
 * Local exports shadow `export *`, so only the wrapped names change.
 */
export function proxyModule(file: string, wraps: Wrap[], hasDefault: boolean): string {
  const real = JSON.stringify(`${fsUrl(file)}?${REAL_QUERY}`);
  const lines = [
    `import * as __real from ${real};`,
    `import { __dep } from ${JSON.stringify(RUNTIME_ID)};`,
    `export * from ${real};`,
  ];
  let wrappedDefault = false;
  for (const w of wraps) {
    // A getter, not the value: inside an import cycle the real module may not have
    // initialised its exports yet when this proxy is evaluated.
    const call = `__dep(${JSON.stringify(w.key)}, ${JSON.stringify(w.kind)}, () => __real[${JSON.stringify(w.exportName)}])`;
    if (w.exportName === 'default') {
      lines.push(`export default ${call};`);
      wrappedDefault = true;
    } else if (IDENT.test(w.exportName)) {
      lines.push(`export const ${w.exportName} = ${call};`);
    }
  }
  if (hasDefault && !wrappedDefault) lines.push(`export { default } from ${real};`);
  return lines.join('\n') + '\n';
}

/**
 * Per-preview dependency table: default mode, reason, generated props/mocks.
 * Children that have their own fixture file use its first variant instead of generated props.
 */
export function depsModule(graph: DepGraph): string {
  const lines = [
    `import { createElement, forwardRef } from 'react';`,
    `const action = (name) => (...args) => globalThis.__fixturist && globalThis.__fixturist.action(name, args);`,
    `const instance = (name, data) => (globalThis.__fixturist ? globalThis.__fixturist.instance(name, data) : data);`,
    `const auto = (path) => globalThis.__fixturist && globalThis.__fixturist.auto(path);`,
    `const pick = (f) => (f && f.variants && (f.variants.default || Object.values(f.variants)[0])) || {};`,
  ];
  const fixtureImports = new Map<string, string>();
  for (const d of graph.deps) {
    if (d.fixtureFile && !fixtureImports.has(d.fixtureFile)) {
      const id = `fx${fixtureImports.size}`;
      fixtureImports.set(d.fixtureFile, id);
      lines.push(`import ${id} from ${JSON.stringify(fsUrl(d.fixtureFile))};`);
    }
  }
  lines.push('export default {');
  for (const d of graph.deps) {
    const fields = [
      `kind: ${JSON.stringify(d.kind)}`,
      `name: ${JSON.stringify(d.name)}`,
      `file: ${JSON.stringify(toPosix(path.relative(graph.projectRoot, d.file)))}`,
      `mode: ${JSON.stringify(d.defaultMode)}`,
    ];
    if (d.reason) fields.push(`reason: ${JSON.stringify(d.reason)}`);
    if (d.kind === 'component') {
      fields.push(`required: ${JSON.stringify(d.requiredProps ?? [])}`);
      if (d.fixtureFile) {
        fields.push(`fixtureFile: ${JSON.stringify(toPosix(path.relative(graph.projectRoot, d.fixtureFile)))}`);
        fields.push(`props: () => pick(${fixtureImports.get(d.fixtureFile)})`);
      } else if (d.props) {
        fields.push(`props: () => (${emit(d.props, 2, true)})`);
      }
    } else if (d.mock) {
      fields.push(`mock: () => (${emit(d.mock, 2, true)})`);
    }
    lines.push(`  ${JSON.stringify(d.key)}: { ${fields.join(', ')} },`);
  }
  lines.push('};');
  return lines.join('\n') + '\n';
}

export interface EntryInput {
  key: string;
  componentFile: string;
  exportName: string;
  displayName: string;
  fixtureFile?: string;
  globalImports: string[];
  /** Modules imported before the component so import cycles load in the app's order (see LoadOrder). */
  preloads?: string[];
}

/** Preview entry: registers dependency settings, then mounts the component. */
export function entryModule(e: EntryInput): string {
  return [
    `import { mount, registerDeps } from ${JSON.stringify(RUNTIME_ID)};`,
    // Before Providers: the setup file and i18n init it imports may reach the same cycles.
    ...(e.preloads ?? []).map((f) => `import ${JSON.stringify(fsUrl(f))}; // import cycle: loaded first, as in the app`),
    `import Providers from ${JSON.stringify(PROVIDERS_ID)};`,
    ...e.globalImports.map((g) => `import ${JSON.stringify(fsUrl(g))};`),
    `import deps from ${JSON.stringify(`${DEPS_PREFIX}${e.key}.js`)};`,
    `import * as mod from ${JSON.stringify(fsUrl(e.componentFile))};`,
    e.fixtureFile
      ? `import fixtures from ${JSON.stringify(fsUrl(e.fixtureFile))};`
      : `import fixtures from ${JSON.stringify(`${FIXTURE_PREFIX}${e.key}.js`)};`,
    `registerDeps(deps, fixtures);`,
    `mount({ component: mod[${JSON.stringify(e.exportName)}], fixtures, name: ${JSON.stringify(e.displayName)}, Providers });`,
  ].join('\n') + '\n';
}

/** Fixture module generated in memory (no fixture file on disk), as plain JavaScript. */
export function virtualFixtureModule(exportName: string, variants: Variant[]): string {
  const lines = [
    `import { createElement, forwardRef } from 'react';`,
    `const action = (name) => (...args) => globalThis.__fixturist && globalThis.__fixturist.action(name, args);`,
    `const instance = (name, data) => (globalThis.__fixturist ? globalThis.__fixturist.instance(name, data) : data);`,
    `const auto = (path) => globalThis.__fixturist && globalThis.__fixturist.auto(path);`,
    `export default {`,
    `  component: ${JSON.stringify(exportName)},`,
    `  generated: true,`,
    `  variants: {`,
  ];
  for (const v of variants) lines.push(`    ${JSON.stringify(v.name)}: ${emit(v.props, 2, true)},`);
  lines.push('  },', '};');
  return lines.join('\n') + '\n';
}
