import path from 'node:path';
import ts from 'typescript';
import { appendEntry, defaultExportObject, propName } from '../fixtures/editDeps';
import { parseCode, type Overrides, type PropOverride } from './overrides';

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const objKey = (k: string) => (IDENT.test(k) ? k : JSON.stringify(k));

function unwrap(e: ts.Expression): ts.Expression {
  while (ts.isSatisfiesExpression(e) || ts.isAsExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** True if the expression only parses as TSX (it contains JSX). */
function hasJsx(expression: string): boolean {
  const out = ts.transpileModule(`export default (\n${expression}\n);`, {
    fileName: 'x.ts',
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  });
  return (out.diagnostics ?? []).some((d) => d.category === ts.DiagnosticCategory.Error);
}

/** The expression with JSX turned into createElement() calls, for a .ts fixture file. */
function withoutJsx(expression: string): string {
  const out = ts.transpileModule(`export default (\n${expression}\n);`, {
    fileName: 'x.tsx',
    compilerOptions: {
      jsx: ts.JsxEmit.React,
      jsxFactory: 'createElement',
      jsxFragmentFactory: 'Fragment',
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const code = out.outputText.replace(/^[\s\S]*?export default\s*/, '').replace(/;\s*(\/\/# sourceMappingURL.*)?\s*$/, '').trim();
  // Drop the parentheses the wrapper added: `(createElement(...))` -> `createElement(...)`.
  const sf = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
  const stmt = sf.statements[0];
  if (sf.statements.length === 1 && stmt && ts.isExpressionStatement(stmt) && ts.isParenthesizedExpression(stmt.expression)) {
    return stmt.expression.expression.getText(sf);
  }
  return code;
}

export interface SaveInput {
  /** Current fixture file source. */
  source: string;
  fixtureFile: string;
  /** Folder that relative imports in typed code are relative to (the component's). */
  baseDir: string;
  /** New variant name. */
  name: string;
  /** Variant the overrides were applied to. */
  baseVariant: string;
  overrides: Overrides;
}

/**
 * Adds a variant to a fixture file: the base variant with the overridden props replaced.
 * Typed code is kept as written (JSX becomes createElement calls, since fixture files
 * are .ts); its imports and codebase picks are added to the file's imports.
 */
export function addVariant(input: SaveInput): string {
  const { fixtureFile, baseDir, name, baseVariant, overrides } = input;
  let source = input.source;
  const sf = ts.createSourceFile(fixtureFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const obj = defaultExportObject(sf);
  if (!obj) throw new Error('Could not find `export default { ... }` in the fixture file.');
  const variantsProp = obj.properties.find((p) => propName(p) === 'variants');
  const variantsObj = variantsProp && ts.isPropertyAssignment(variantsProp) ? unwrap(variantsProp.initializer) : undefined;
  if (!variantsObj || !ts.isObjectLiteralExpression(variantsObj)) throw new Error('Could not find the `variants: { ... }` object in the fixture file.');
  if (variantsObj.properties.some((p) => propName(p) === name)) throw new Error(`A variant named "${name}" already exists.`);

  const fixtureDir = path.dirname(fixtureFile);
  const relSpec = (absolute: string) => {
    let rel = path.relative(fixtureDir, absolute).split(path.sep).join('/').replace(/\.(tsx?|jsx?)$/, '');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    return rel;
  };
  const taken = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n)) taken.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);

  const newImports: string[] = [];
  const reactNeeds = new Set<string>();
  const fresh = (want: string) => {
    let n = IDENT.test(want) ? want : 'Picked';
    for (let i = 2; taken.has(n); i++) n = `${want}${i}`;
    taken.add(n);
    return n;
  };

  const codeFor = (prop: string, o: PropOverride): string => {
    switch (o.kind) {
      case 'omit':
        return 'undefined';
      case 'value':
        return JSON.stringify(o.value);
      case 'noop':
        return '() => {}';
      case 'action':
        return `(...args: unknown[]): any => (globalThis as any).__fixturist?.action(${JSON.stringify(prop)}, args)`;
      case 'import': {
        const local = fresh(o.exportName === 'default' ? path.basename(o.file).replace(/\.\w+$/, '').replace(/^index$/, path.basename(path.dirname(o.file))) : o.exportName);
        const spec = relSpec(o.file);
        newImports.push(
          o.exportName === 'default'
            ? `import ${local} from '${spec}';`
            : `import { ${o.exportName === local ? local : `${o.exportName} as ${local}`} } from '${spec}';`,
        );
        if (o.as === 'element') {
          reactNeeds.add('createElement');
          return `createElement(${local})`;
        }
        return local;
      }
      case 'code': {
        const parsed = parseCode(o.code);
        if ('error' in parsed) throw new Error(`${prop}: ${parsed.error}`);
        for (const d of parsed.imports) {
          let text = d.getText(parsed.sourceFile);
          const spec = (d.moduleSpecifier as ts.StringLiteral).text;
          if (spec.startsWith('.')) text = text.replace(JSON.stringify(spec).slice(1, -1), relSpec(path.resolve(baseDir, spec)));
          if (!source.includes(text) && !newImports.includes(text)) newImports.push(text);
        }
        if (!hasJsx(parsed.expression)) return parsed.expression;
        reactNeeds.add('createElement');
        if (/\bFragment\b/.test(withoutJsx(parsed.expression))) reactNeeds.add('Fragment');
        return withoutJsx(parsed.expression);
      }
    }
  };

  const fields = Object.entries(overrides).map(([prop, o]) => `${objKey(prop)}: ${codeFor(prop, o)}`);

  // Start from the base variant: spread a shared const, or copy an inline object's other fields.
  const baseEntry = variantsObj.properties.find((p) => propName(p) === baseVariant);
  let body: string;
  if (baseEntry && ts.isPropertyAssignment(baseEntry)) {
    const init = unwrap(baseEntry.initializer);
    if (ts.isObjectLiteralExpression(init)) {
      const kept = init.properties
        .filter((p) => !(propName(p) !== undefined && propName(p)! in overrides) && !(ts.isShorthandPropertyAssignment(p) && p.name.text in overrides))
        .map((p) => p.getText(sf));
      body = `{ ${[...kept, ...fields].join(', ')} }`;
    } else {
      body = `{ ...${baseEntry.initializer.getText(sf)}, ${fields.join(', ')} }`;
    }
  } else {
    body = `{ ${fields.join(', ')} }`;
  }
  source = appendEntry(source, sf, variantsObj, `${objKey(name)}: ${body},`);

  // React helpers the new code uses, unless the file already imports them from 'react'.
  const imported = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || (stmt.moduleSpecifier as ts.StringLiteral).text !== 'react') continue;
    const named = stmt.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const el of named.elements) if (!el.isTypeOnly && !stmt.importClause?.isTypeOnly) imported.add(el.name.text);
  }
  const missing = [...reactNeeds].filter((n) => !imported.has(n));
  if (missing.length) newImports.unshift(`import { ${missing.join(', ')} } from 'react';`);

  if (newImports.length) {
    const lastImport = [...sf.statements].reverse().find(ts.isImportDeclaration);
    const at = lastImport ? lastImport.getEnd() : 0;
    // Positions before `at` are unchanged by the variant insert, which comes later in the file.
    source = source.slice(0, at) + (at ? '\n' : '') + newImports.join('\n') + (at ? '' : '\n') + source.slice(at);
  }
  return source;
}
