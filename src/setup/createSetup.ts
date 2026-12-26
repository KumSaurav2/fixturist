import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { getProgram } from '../analyzer/program';
import { Synthesizer } from '../generator/synthesize';
import { emit } from '../generator/values';
import { detectProviders } from '../runtime/providers';

/**
 * Builds a starter fixturist.preview.tsx for a project:
 *   - the global stylesheets the app imports at startup (followed from its entry),
 *   - a ThemeProvider with the project's own theme, when a theme factory can be found.
 * The router, MobX store context and i18n setup are added automatically at runtime.
 */

const STYLE_EXT = /\.(css|scss|sass|less|styl)$/;
const CODE_EXT = ['.tsx', '.ts', '.jsx', '.js'];

export interface SetupDraft {
  source: string;
  styles: string[];
  theme?: { file: string; exportName: string; call: string };
  notes: string[];
}

function resolveRelative(from: string, spec: string): string | undefined {
  const base = path.resolve(path.dirname(from), spec);
  for (const candidate of [base, ...CODE_EXT.map((e) => base + e), ...CODE_EXT.map((e) => path.join(base, 'index' + e))]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/** Entry files: index.html's module script, else src/index.* / src/main.*. */
export function entryFiles(projectRoot: string): string[] {
  const html = path.join(projectRoot, 'index.html');
  const out: string[] = [];
  if (fs.existsSync(html)) {
    for (const m of fs.readFileSync(html, 'utf8').matchAll(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/g)) {
      const f = resolveRelative(html, '.' + (m[1].startsWith('/') ? m[1] : '/' + m[1]));
      if (f) out.push(f);
    }
  }
  if (out.length === 0) {
    for (const name of ['index', 'main']) {
      const f = resolveRelative(path.join(projectRoot, 'src', 'x'), `./${name}`);
      if (f) out.push(f);
    }
  }
  return out;
}

/** Module specifiers a file imports (static, side-effect and dynamic). */
function importsOf(file: string): Array<{ spec: string; sideEffect: boolean }> {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: Array<{ spec: string; sideEffect: boolean }> = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      out.push({ spec: stmt.moduleSpecifier.text, sideEffect: !stmt.importClause });
    }
  }
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      out.push({ spec: n.arguments[0].text, sideEffect: false });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Global stylesheets: CSS imported by the entry and the startup files it loads (a few levels deep). */
export function findGlobalStyles(projectRoot: string, maxDepth = 3, maxFiles = 60): { styles: string[]; from: string[] } {
  const styles: string[] = [];
  const from = new Set<string>();
  const seen = new Set<string>();
  let queue = entryFiles(projectRoot).map((f) => ({ file: f, depth: 0 }));
  while (queue.length > 0 && seen.size < maxFiles) {
    const next: typeof queue = [];
    for (const { file, depth } of queue) {
      if (seen.has(file)) continue;
      seen.add(file);
      for (const { spec } of importsOf(file)) {
        // CSS Modules are scoped to the component that imports them, not global.
        if (STYLE_EXT.test(spec) && !/\.module\.[a-z]+$/.test(spec)) {
          const value = spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : spec;
          if (!styles.includes(value)) {
            styles.push(value);
            from.add(file);
          }
        } else if (spec.startsWith('.') && depth < maxDepth) {
          const f = resolveRelative(file, spec);
          if (f && !/\.(test|spec|stories)\./.test(f)) next.push({ file: f, depth: depth + 1 });
        }
      }
    }
    queue = next;
  }
  return { styles, from: [...from] };
}

/** Exported theme factories/objects, best first: getTheme(), createTheme(), lightTheme… */
function findTheme(projectRoot: string): SetupDraft['theme'] | undefined {
  const src = path.join(projectRoot, 'src');
  if (!fs.existsSync(src)) return undefined;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || /^__/.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/theme/i.test(p) && /\.(ts|tsx|js|jsx)$/.test(e.name) && !/\.(test|spec|stories|d)\./.test(e.name)) files.push(p);
    }
  };
  walk(src);

  type Candidate = { file: string; exportName: string; score: number; call: string };
  const candidates: Candidate[] = [];
  for (const file of files.slice(0, 200)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/export\s+(?:const|function)\s+((?:get|create|build|make)?[A-Za-z]*Theme)\b/g)) {
      const name = m[1];
      if (/Provider|Context|use[A-Z]|Mode$|Variables|CSS/.test(name)) continue;
      candidates.push({ file, exportName: name, score: name === 'getTheme' ? 0 : /^(get|create)Theme$/.test(name) ? 1 : /^(light|default|base)Theme$/i.test(name) ? 2 : 5, call: name });
    }
  }
  candidates.sort((a, b) => a.score - b.score || a.file.length - b.file.length);
  const best = candidates[0];
  if (!best) return undefined;

  // Work out neutral arguments for a factory: '' for strings, the first literal of a union ('light')…
  try {
    const program = getProgram(best.file);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(best.file);
    const mod = sf && checker.getSymbolAtLocation(sf);
    const sym = mod && checker.getExportsOfModule(mod).find((s) => s.getName() === best.exportName);
    const decl = sym?.valueDeclaration;
    const sig = sym && decl && checker.getTypeOfSymbolAtLocation(sym, decl).getCallSignatures()[0];
    if (sig && decl) {
      const synth = new Synthesizer(checker, program, decl, { mode: 'empty', seed: 1 });
      const args = sig.getParameters()
        .filter((p) => !(p.flags & ts.SymbolFlags.Optional) && !(p.valueDeclaration && ts.isParameter(p.valueDeclaration) && p.valueDeclaration.initializer))
        .map((p) => emit(synth.root(checker.getTypeOfSymbolAtLocation(p, decl), p.getName())));
      best.call = `${best.exportName}(${args.join(', ')})`;
    }
  } catch {
    /* fall back to the bare name */
  }
  return { file: best.file, exportName: best.exportName, call: best.call };
}

const rel = (projectRoot: string, file: string) => {
  const r = path.relative(projectRoot, file).split(path.sep).join('/').replace(/\.(tsx?|jsx?)$/, '');
  return r.startsWith('.') ? r : `./${r}`;
};

/** Relative import path keeping the extension (stylesheets). */
const relFile = (projectRoot: string, file: string) => {
  const r = path.relative(projectRoot, file).split(path.sep).join('/');
  return r.startsWith('.') ? r : `./${r}`;
};

export function createSetupDraft(projectRoot: string): SetupDraft {
  const providers = detectProviders(projectRoot);
  const { styles, from } = findGlobalStyles(projectRoot);
  const theme = providers.styledComponents ? findTheme(projectRoot) : undefined;
  const notes: string[] = [];

  const lines: string[] = [
    '/**',
    ' * Fixturist preview setup — loaded by every component preview in this project.',
    ' *',
    ' * The default export wraps each preview: add the providers your components expect here.',
    ' * Fixturist already adds, outside this wrapper:',
    providers.router ? ` *   - a <MemoryRouter> (${providers.router})` : null,
    providers.mobx ? ' *   - a MobX store context where every store is a stand-in (mock specific stores with fixture `mocks`)' : null,
    providers.styledComponents ? ' *   - a stand-in styled-components theme (replaced by the ThemeProvider below, if any)' : null,
    providers.reactQuery ? ` *   - a <QueryClientProvider> (${providers.reactQuery})` : null,
    providers.i18nInit ? ` *   - your i18n setup: ${rel(projectRoot, providers.i18nInit)}` : null,
    ' * Export `const autoProviders = false` to turn those off.',
    ' */',
    `import type { ReactNode } from 'react';`,
  ].filter((l): l is string => l !== null);

  if (theme) {
    lines.push(`import { ThemeProvider } from 'styled-components';`);
    lines.push(`import { ${theme.exportName} } from '${rel(projectRoot, theme.file)}';`);
    notes.push(`Theme: ${theme.call} from ${path.relative(projectRoot, theme.file)}`);
  } else if (providers.styledComponents) {
    notes.push('No theme factory found: previews use a stand-in theme. Add your ThemeProvider to the wrapper.');
  }

  if (styles.length) {
    lines.push('', `// Global styles your app loads at startup (found in ${from.map((f) => path.relative(projectRoot, f)).join(', ')}).`);
    for (const s of styles) lines.push(`import '${path.isAbsolute(s) ? relFile(projectRoot, s) : s}';`);
    notes.push(`${styles.length} global stylesheet(s)`);
  } else {
    notes.push('No global stylesheets found from the app entry: add them as imports.');
  }

  lines.push('', `export default function FixturistPreview({ children }: { children: ReactNode }) {`);
  if (theme) {
    lines.push(`  return <ThemeProvider theme={${theme.call}}>{children}</ThemeProvider>;`);
  } else {
    lines.push('  return <>{children}</>;');
  }
  lines.push('}', '');
  return { source: lines.join('\n'), styles, theme, notes };
}
