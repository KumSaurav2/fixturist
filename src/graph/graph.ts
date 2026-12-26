import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { propsOf } from '../analyzer/components';
import { getProgram } from '../analyzer/program';
import { fixturePathFor } from '../fixtures/paths';
import { hashSeed } from '../generator/heuristics';
import { Synthesizer } from '../generator/synthesize';
import type { Val } from '../generator/values';
import { depKey } from '../project';

/**
 * How a dependency renders in the preview.
 *   Components: fixture — the real component; required props the parent leaves undefined are
 *                         filled from the child's own fixtures (its fixture file, or generated data)
 *               real    — the real component, exactly the props the parent passes
 *               stub    — a labelled placeholder box (renders its children)
 *   Hooks:      real    — the real hook
 *               mock    — returns generated data instead of running
 */
export type DepMode = 'fixture' | 'real' | 'stub' | 'mock';
export const COMPONENT_MODES: DepMode[] = ['fixture', 'real', 'stub'];
export const HOOK_MODES: DepMode[] = ['real', 'mock'];

export interface Dep {
  /** "src/hooks/useUser.ts#useCurrentUser" */
  key: string;
  file: string;
  exportName: string;
  /** Local name, e.g. UserCard for a default export. */
  name: string;
  kind: 'component' | 'hook';
  defaultMode: DepMode;
  /** Why the default isn't the plain one, e.g. "fetches data (fetch)". */
  reason?: string;
  /** Components: generated default props (absent when a fixture file exists or no props). */
  props?: Val;
  /** Components: the child's existing fixture file, used instead of generated props. */
  fixtureFile?: string;
  /** Components: required prop names; in fixture mode only these are filled in. */
  requiredProps?: string[];
  /** Hooks: generated return value used when mocked. */
  mock?: Val;
}

export interface DepGraph {
  root: string;
  projectRoot: string;
  /** Project files reachable from the root through value imports (root excluded). */
  files: string[];
  deps: Dep[];
  /** Files with a default export (needed to build module proxies). */
  filesWithDefault: string[];
}

export interface GraphOptions {
  seed?: number;
  fakerMap?: Record<string, string>;
  /** Max files to walk. */
  maxFiles?: number;
}

/** Libraries whose hooks/components only work inside a provider. */
const PROVIDER_LIBS: Record<string, string> = {
  'react-router': '<Router>',
  'react-router-dom': '<Router>',
  '@tanstack/react-query': '<QueryClientProvider>',
  'react-query': '<QueryClientProvider>',
  'react-redux': 'Redux <Provider>',
  '@apollo/client': '<ApolloProvider>',
  'urql': 'urql <Provider>',
};
/** Identifiers from those libraries that are safe without a provider. */
const PROVIDER_SAFE = new Set(['createBrowserRouter', 'QueryClient', 'gql', 'createSlice', 'configureStore', 'Provider', 'BrowserRouter', 'MemoryRouter', 'QueryClientProvider']);

const DATA_PATTERN =
  /\b(fetch|axios|ky|useQuery|useInfiniteQuery|useSuspenseQuery|useMutation|useSWR|useSWRInfinite|useSelector|useStore|useContext|useApolloClient|XMLHttpRequest|WebSocket|EventSource|supabase|firebase|firestore)\b/;

/** Hook results describe the happy path: leave out error fields. */
const MOCK_SKIP_OPTIONAL = /^(error|errors|err|exception|failure|failureReason|isError|failed)$/i;

const isProjectFile = (file: string, projectRoot: string) =>
  !/[\\/]node_modules[\\/]/.test(file) &&
  !file.endsWith('.d.ts') &&
  !/\.(fixture|fixturist)\.tsx?$/.test(file) &&
  /\.(tsx?|jsx?|mts|cts)$/.test(file) &&
  !path.relative(projectRoot, file).startsWith('..');

/** Module specifiers a file imports at runtime (type-only imports skipped). */
function valueSpecifiers(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      const onlyTypes =
        clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly);
      if (onlyTypes) continue;
      out.push(stmt.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && !stmt.isTypeOnly) {
      out.push(stmt.moduleSpecifier.text);
    }
  }
  // Dynamic imports, e.g. lazy(() => import('./Settings')).
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      out.push(n.arguments[0].text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** identifier -> provider label, for identifiers imported from provider-only libraries. */
function providerImports(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const label = PROVIDER_LIBS[stmt.moduleSpecifier.text];
    const clause = stmt.importClause;
    if (!label || !clause || clause.isTypeOnly) continue;
    if (clause.name) out.set(clause.name.text, label);
    const named = clause.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (!el.isTypeOnly && !PROVIDER_SAFE.has(imported)) out.set(el.name.text, label);
      }
    }
  }
  return out;
}

function needsProvider(body: string, imports: Map<string, string>): string | undefined {
  for (const [ident, label] of imports) {
    if (new RegExp(`\\b${ident}\\b`).test(body)) return `needs ${label} (${ident})`;
  }
  return undefined;
}

function localName(symbol: ts.Symbol, fallback: string): string {
  const decl = symbol.declarations?.[0];
  const name = decl && ts.getNameOfDeclaration(decl);
  return name && ts.isIdentifier(name) ? name.text : fallback;
}

/** Lower-cases the hook name for prop-name heuristics: useCurrentUser -> currentUser. */
function hookValueName(hook: string): string {
  const rest = hook.replace(/^use/, '');
  return rest.charAt(0).toLowerCase() + rest.slice(1) || 'value';
}

/**
 * Walks the runtime imports of `rootFile` within the project and classifies
 * every component and hook it can reach.
 */
export function buildGraph(rootFile: string, projectRoot: string, opts: GraphOptions = {}): DepGraph {
  const root = path.resolve(rootFile);
  const program = getProgram(root);
  const checker = program.getTypeChecker();
  const options = program.getCompilerOptions();
  const maxFiles = opts.maxFiles ?? 300;

  // Breadth-first over value imports.
  const seen = new Set<string>([root]);
  const queue = [root];
  const files: string[] = [];
  while (queue.length > 0 && files.length < maxFiles) {
    const file = queue.shift()!;
    const sf = program.getSourceFile(file);
    if (!sf) continue;
    for (const spec of valueSpecifiers(sf)) {
      const resolved = ts.resolveModuleName(spec, file, options, ts.sys).resolvedModule;
      if (!resolved || resolved.isExternalLibraryImport) continue;
      const target = path.resolve(resolved.resolvedFileName);
      if (seen.has(target) || !isProjectFile(target, projectRoot)) continue;
      seen.add(target);
      files.push(target);
      queue.push(target);
    }
  }

  const deps: Dep[] = [];
  const filesWithDefault: string[] = [];
  for (const file of files) {
    const sf = program.getSourceFile(file);
    const moduleSymbol = sf && checker.getSymbolAtLocation(sf);
    if (!sf || !moduleSymbol) continue;
    const providers = providerImports(sf);

    for (const exp of checker.getExportsOfModule(moduleSymbol)) {
      const exportName = exp.getName();
      if (exportName === 'default') filesWithDefault.push(file);
      const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      if (!(target.flags & ts.SymbolFlags.Value)) continue;
      const decl = target.valueDeclaration ?? target.declarations?.[0];
      // Only wrap things declared here; re-exports (barrels) are wrapped at their source.
      if (!decl || decl.getSourceFile() !== sf) continue;

      const name = exportName === 'default' ? localName(target, localName(exp, 'default')) : exportName;
      const type = checker.getTypeOfSymbolAtLocation(target, decl);
      const body = decl.getText(sf);
      const key = depKey(projectRoot, file, exportName);
      const seed = hashSeed(path.basename(file), name, opts.seed ?? 1);

      if (/^use[A-Z0-9]/.test(name) && type.getCallSignatures().length > 0) {
        const data = DATA_PATTERN.exec(body);
        const provider = needsProvider(body, providers);
        const reason = provider ?? (data ? `fetches data (${data[1]})` : undefined);
        const sig = type.getCallSignatures()[0];
        const synth = new Synthesizer(checker, program, decl, {
          mode: 'default',
          seed,
          fakerMap: opts.fakerMap,
          skipOptional: MOCK_SKIP_OPTIONAL,
          // Hooks like useStores() return a bag of stores; two levels keeps each store's own
          // fields and the models directly on it (userStore.userInfo…), deeper ones become auto().
          maxInstanceNesting: 2,
        });
        deps.push({
          key, file, exportName, name, kind: 'hook',
          defaultMode: reason ? 'mock' : 'real',
          reason,
          mock: synth.root(checker.getReturnTypeOfSignature(sig), hookValueName(name)),
        });
        continue;
      }

      if (exportName !== 'default' && !/^[A-Z]/.test(exportName)) continue;
      const props = propsOf(checker, type, decl);
      if (props === undefined) continue;

      const reason = needsProvider(body, providers);
      const fixtureFile = fixturePathFor(file, exportName);
      const hasFixture = fs.existsSync(fixtureFile);
      deps.push({
        key, file, exportName, name, kind: 'component',
        defaultMode: reason ? 'stub' : props ? 'fixture' : 'real',
        reason,
        fixtureFile: hasFixture ? fixtureFile : undefined,
        requiredProps: props
          ? checker.getPropertiesOfType(checker.getNonNullableType(props))
              .filter((p) => !(p.flags & ts.SymbolFlags.Optional))
              .map((p) => p.getName())
          : [],
        props: props && !hasFixture
          ? new Synthesizer(checker, program, decl, { mode: 'default', seed, fakerMap: opts.fakerMap }).props(props)
          : undefined,
      });
    }
  }

  return { root, projectRoot, files, deps, filesWithDefault };
}
