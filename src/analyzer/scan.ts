import ts from 'typescript';

/** A component found by a cheap, syntax-only scan (used for CodeLens). */
export interface ScannedComponent {
  /** Export name; 'default' for the default export. */
  exportName: string;
  /** Human-readable name (local name for default exports when available). */
  displayName: string;
  /** Character offset where the CodeLens should be anchored. */
  start: number;
}

const WRAPPERS = new Set(['memo', 'forwardRef', 'observer', 'styled']);

function isComponentName(name: string | undefined): boolean {
  return !!name && /^[A-Z]/.test(name);
}

function containsJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (
      ts.isJsxElement(n) ||
      ts.isJsxSelfClosingElement(n) ||
      ts.isJsxFragment(n)
    ) {
      found = true;
      return;
    }
    // createElement(...) also counts.
    if (
      ts.isCallExpression(n) &&
      /(^|\.)createElement$/.test(n.expression.getText())
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

function isComponentInitializer(init: ts.Expression | undefined): boolean {
  if (!init) return false;
  if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
    return containsJsx(init);
  }
  if (ts.isCallExpression(init)) {
    const callee = init.expression;
    const calleeName = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isIdentifier(callee)
        ? callee.text
        : '';
    if (WRAPPERS.has(calleeName)) return true;
  }
  return false;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return (
    ts.canHaveModifiers(node) &&
    !!ts.getModifiers(node)?.some((m) => m.kind === kind)
  );
}

/**
 * Finds exported React components in a .tsx source without type checking.
 * Fast enough to run on every keystroke for CodeLens.
 */
export function scanComponents(fileName: string, text: string): ScannedComponent[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const local = new Map<string, number>(); // local component name -> start
  const exported = new Map<string, { local: string; start: number }>();
  const result: ScannedComponent[] = [];

  for (const stmt of sf.statements) {
    const isExport = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);

    if (ts.isFunctionDeclaration(stmt) && stmt.body && containsJsx(stmt.body)) {
      const name = stmt.name?.text;
      if (isDefault) {
        result.push({ exportName: 'default', displayName: name ?? 'Component', start: stmt.getStart(sf) });
      } else if (isComponentName(name)) {
        if (isExport) result.push({ exportName: name!, displayName: name!, start: stmt.getStart(sf) });
        else local.set(name!, stmt.getStart(sf));
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.heritageClauses?.some((h) => /Component/.test(h.getText(sf)))) {
      const name = stmt.name?.text;
      if (isDefault) {
        result.push({ exportName: 'default', displayName: name ?? 'Component', start: stmt.getStart(sf) });
      } else if (isComponentName(name)) {
        if (isExport) result.push({ exportName: name!, displayName: name!, start: stmt.getStart(sf) });
        else local.set(name!, stmt.getStart(sf));
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        if (!isComponentName(name) || !isComponentInitializer(decl.initializer)) continue;
        if (isExport) result.push({ exportName: name, displayName: name, start: stmt.getStart(sf) });
        else local.set(name, stmt.getStart(sf));
      }
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const expr = stmt.expression;
      if (ts.isIdentifier(expr)) {
        exported.set('default', { local: expr.text, start: stmt.getStart(sf) });
      } else if (isComponentInitializer(expr)) {
        result.push({ exportName: 'default', displayName: 'Component', start: stmt.getStart(sf) });
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const spec of stmt.exportClause.elements) {
        const localName = (spec.propertyName ?? spec.name).text;
        exported.set(spec.name.text, { local: localName, start: stmt.getStart(sf) });
      }
    }
  }

  for (const [exportName, { local: localName }] of exported) {
    const start = local.get(localName);
    if (start !== undefined) {
      result.push({ exportName, displayName: localName, start });
    }
  }

  return result.sort((a, b) => a.start - b.start);
}
