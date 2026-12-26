import ts from 'typescript';

/** The object literal exported as default (`export default { ... }`), if any. */
export function defaultExportObject(sf: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
  for (const stmt of sf.statements) {
    if (!ts.isExportAssignment(stmt) || stmt.isExportEquals) continue;
    let expr: ts.Expression = stmt.expression;
    // Unwrap `{...} satisfies X`, `{...} as X`, `(...)`.
    while (ts.isSatisfiesExpression(expr) || ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr)) {
      expr = expr.expression;
    }
    if (ts.isObjectLiteralExpression(expr)) return expr;
    // `export default fixtures` where `const fixtures = {...}`.
    if (ts.isIdentifier(expr)) {
      for (const s of sf.statements) {
        if (!ts.isVariableStatement(s)) continue;
        for (const d of s.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === expr.text && d.initializer) {
            let init: ts.Expression = d.initializer;
            while (ts.isSatisfiesExpression(init) || ts.isAsExpression(init) || ts.isParenthesizedExpression(init)) init = init.expression;
            if (ts.isObjectLiteralExpression(init)) return init;
          }
        }
      }
    }
  }
  return undefined;
}

export function propName(p: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(p)) return undefined;
  const n = p.name;
  return ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) ? n.text : undefined;
}

function indentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/**
 * Sets `deps[key] = mode` in a fixture file's source, keeping everything else
 * (formatting, comments, hand edits) untouched. Adds the `deps` section if missing.
 */
export function setDepMode(source: string, key: string, mode: string): string {
  const sf = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const obj = defaultExportObject(sf);
  if (!obj) throw new Error('Could not find `export default { ... }` in the fixture file.');

  const value = JSON.stringify(mode);
  const depsProp = obj.properties.find((p) => propName(p) === 'deps');

  if (depsProp && ts.isPropertyAssignment(depsProp) && ts.isObjectLiteralExpression(depsProp.initializer)) {
    const deps = depsProp.initializer;
    const entry = deps.properties.find((p) => propName(p) === key);
    if (entry && ts.isPropertyAssignment(entry)) {
      const init = entry.initializer;
      return source.slice(0, init.getStart(sf)) + value + source.slice(init.getEnd());
    }
    return appendEntry(source, sf, depsProp.initializer, `${JSON.stringify(key)}: ${value},`);
  }

  // No deps section: add one as the last property of the default export.
  const objIndent = indentAt(source, obj.getStart(sf));
  const propIndent = obj.properties.length > 0 ? indentAt(source, obj.properties[0].getStart(sf)) : objIndent + '  ';
  const close = obj.getEnd() - 1;
  const before = source.slice(0, close).replace(/\s*$/, '');
  const needsComma = obj.properties.length > 0 && !before.endsWith(',');
  return (
    before +
    (needsComma ? ',' : '') +
    `\n${propIndent}deps: {\n${propIndent}  ${JSON.stringify(key)}: ${value},\n${propIndent}},\n${objIndent}` +
    source.slice(close)
  );
}

/** Adds `entryText` (e.g. `"a": 1,`) as the last entry of an object literal, matching its indentation. */
export function appendEntry(source: string, sf: ts.SourceFile, obj: ts.ObjectLiteralExpression, entryText: string): string {
  const close = obj.getEnd() - 1;
  const outer = indentAt(source, obj.getStart(sf));
  const inner = obj.properties.length > 0 ? indentAt(source, obj.properties[0].getStart(sf)) : outer + '  ';
  const last = obj.properties[obj.properties.length - 1];
  if (!last) return source.slice(0, close) + `\n${inner}${entryText}\n${outer}` + source.slice(close);

  // Make sure the last entry ends with a comma.
  let text = source;
  let lastEnd = last.getEnd();
  let closeAt = close;
  if (!/^\s*,/.test(text.slice(lastEnd))) {
    text = text.slice(0, lastEnd) + ',' + text.slice(lastEnd);
    closeAt++;
  }
  lastEnd = text.indexOf(',', lastEnd) + 1;
  // Insert on a new line after the last entry's line (keeps its trailing `// comment`).
  const lineEnd = text.indexOf('\n', lastEnd);
  if (lineEnd !== -1 && lineEnd < closeAt) {
    return text.slice(0, lineEnd) + `\n${inner}${entryText}` + text.slice(lineEnd);
  }
  return text.slice(0, lastEnd) + ` ${entryText}` + text.slice(lastEnd);
}
