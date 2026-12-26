import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * A prop value chosen in the Props tab, applied over the selected variant.
 *   omit    — leave the prop out
 *   value   — a JSON value (literal, text, number, null)
 *   action  — a callback that logs to the Actions tab
 *   noop    — `() => {}`
 *   code    — a TSX expression typed by the user, optionally preceded by import lines
 *   import  — an export picked from the codebase
 * `as` says how code/import values are used: wrapped so calls are logged ('function'),
 * rendered as an element (`<Picked />`, 'element'), or used as is ('value').
 */
export type PropOverride =
  | { kind: 'omit' }
  | { kind: 'value'; value: unknown }
  | { kind: 'action' }
  | { kind: 'noop' }
  | { kind: 'code'; code: string; as?: UseAs }
  | { kind: 'import'; file: string; exportName: string; as?: UseAs };

export type UseAs = 'function' | 'element' | 'value';
export type Overrides = Record<string, PropOverride>;

const needsModule = (o: PropOverride) => o.kind === 'code' || o.kind === 'import';

/** Overrides that only the preview server can provide (typed code, codebase imports). */
export function moduleOverrides(overrides: Overrides): Overrides {
  return Object.fromEntries(Object.entries(overrides).filter(([, o]) => needsModule(o)));
}

interface ParsedCode {
  /** The import declarations at the top of the code. */
  imports: ts.ImportDeclaration[];
  /** The expression after them. */
  expression: string;
  sourceFile: ts.SourceFile;
}

/** Splits user code into leading import declarations and the value expression. */
export function parseCode(code: string): ParsedCode | { error: string } {
  const sourceFile = ts.createSourceFile('prop.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports: ts.ImportDeclaration[] = [];
  let rest = 0;
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) break;
    imports.push(stmt);
    rest = stmt.getEnd();
  }
  const expression = code.slice(rest).trim().replace(/;\s*$/, '');
  if (!expression) return { error: 'Write an expression to use as the value, e.g. (id) => console.log(id) or <b>Hi</b>.' };
  const check = ts.transpileModule(`export default (\n${expression}\n);`, {
    fileName: 'prop.tsx',
    reportDiagnostics: true,
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  });
  const diag = check.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error);
  if (diag) {
    const line = diag.file && diag.start !== undefined ? diag.file.getLineAndCharacterOfPosition(diag.start).line : undefined;
    const where = line !== undefined && line >= 1 ? ` (line ${line + imports.length})` : '';
    return { error: ts.flattenDiagnosticMessageText(diag.messageText, '\n') + where };
  }
  return { imports, expression, sourceFile };
}

/**
 * An import declaration as statements that load the module dynamically, so each prop
 * has its own scope and a failing import only breaks that prop:
 *   import A, { b as c } from 'x'  ->  const __m0 = await import("x"); const A = __m0.default; const c = __m0["b"];
 */
function dynamicImport(decl: ts.ImportDeclaration, n: number, specifier: string): string {
  const m = `__m${n}`;
  const lines = [`const ${m} = await import(${JSON.stringify(specifier)});`];
  const clause = decl.importClause;
  if (clause && !clause.isTypeOnly) {
    if (clause.name) lines.push(`const ${clause.name.text} = ${m}.default;`);
    const named = clause.namedBindings;
    if (named && ts.isNamespaceImport(named)) lines.push(`const ${named.name.text} = ${m};`);
    if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) {
        if (el.isTypeOnly) continue;
        lines.push(`const ${el.name.text} = ${m}[${JSON.stringify((el.propertyName ?? el.name).text)}];`);
      }
    }
  }
  return lines.join(' ');
}

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs'];

/** A relative import as an absolute file, trying extensions and index files like the bundler does. */
export function resolveRelative(baseDir: string, spec: string): string {
  const base = path.resolve(baseDir, spec);
  const tries = [base, ...EXTENSIONS.map((e) => base + e), ...EXTENSIONS.map((e) => path.join(base, 'index' + e))];
  return tries.find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? base;
}

const posix = (p: string) => p.split(path.sep).join('/');
/** Vite URL for an absolute file path. */
const fsUrl = (file: string) => `/@fs${posix(file).startsWith('/') ? '' : '/'}${posix(file)}`;

export interface CompiledProps {
  /** ES module source: `export default { prop: async () => value }`. */
  source: string;
  /** Props whose code could not be compiled, with the reason. */
  errors: Record<string, string>;
}

/**
 * Builds the browser module for code and codebase overrides. Relative imports in typed
 * code resolve from `baseDir` (the component's folder), the way they would in the component.
 */
export function compileProps(overrides: Overrides, baseDir: string): CompiledProps {
  const errors: Record<string, string> = {};
  const entries: string[] = [];
  for (const [prop, o] of Object.entries(overrides)) {
    const key = JSON.stringify(prop);
    const use = (expr: string) =>
      o.kind === 'code' || o.kind === 'import'
        ? o.as === 'function'
          ? `__logged(${key}, ${expr})`
          : o.as === 'element'
            ? `__fx.createElement(${expr})`
            : expr
        : expr;
    if (o.kind === 'import') {
      entries.push(`  ${key}: async () => { const __m = await import(${JSON.stringify(fsUrl(o.file))}); const __v = __m[${JSON.stringify(o.exportName)}]; if (__v === undefined) throw new Error(${JSON.stringify(`"${o.exportName}" is not exported from ${path.basename(o.file)}`)}); return ${use('__v')}; },`);
      continue;
    }
    if (o.kind !== 'code') continue;
    const parsed = parseCode(o.code);
    if ('error' in parsed) {
      errors[prop] = parsed.error;
      continue;
    }
    const imports = parsed.imports.map((d, i) => {
      let spec = (d.moduleSpecifier as ts.StringLiteral).text;
      if (spec.startsWith('.')) spec = fsUrl(resolveRelative(baseDir, spec));
      return dynamicImport(d, i, spec);
    });
    entries.push(`  ${key}: async () => { ${imports.join(' ')} return ${use(`(\n${parsed.expression}\n)`)}; },`);
  }
  const module = [
    `import * as React from 'react';`,
    `const __fx = React;`,
    `const action = (name) => (...args) => globalThis.__fixturist && globalThis.__fixturist.action(name, args);`,
    `/** Typed and picked callbacks still show up in the Actions tab. */`,
    `const __logged = (name, fn) => typeof fn !== 'function' ? fn : function (...args) { action(name)(...args); return fn.apply(this, args); };`,
    `export default {`,
    ...entries,
    `};`,
  ].join('\n');
  const out = ts.transpileModule(module, {
    fileName: 'props.tsx',
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      jsxFactory: '__fx.createElement',
      jsxFragmentFactory: '__fx.Fragment',
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  return { source: out.outputText, errors };
}
