import path from 'node:path';
import ts from 'typescript';
import { propsOf, type ComponentInfo } from '../analyzer/components';
import type { PropKind } from './schema';

export interface Candidate {
  file: string;
  exportName: string;
  /** Name to show: the export name, or the declared name of a default export. */
  name: string;
  /** Its type fits the prop's type. */
  matches: boolean;
}

const MAX_FILES = 6000;

const isProjectFile = (file: string, root: string) =>
  !/[\\/]node_modules[\\/]/.test(file) &&
  !file.endsWith('.d.ts') &&
  !/\.(fixture|fixturist|test|spec|stories)\.[jt]sx?$/.test(file) &&
  !path.relative(root, file).startsWith('..');

/**
 * Exports near the component that can be passed to `propName`: components for component,
 * node and element props, functions for callbacks. "Near" means the files the component's
 * program already loaded (its own imports), so this stays fast in large repos; the rest of
 * the project is searched by name (see exportedNames). Exports whose type fits the prop
 * come first, then those closest to the component's folder.
 */
export function findCandidates(component: ComponentInfo, propName: string, kind: PropKind, projectRoot: string): Candidate[] {
  const { checker, program, location, propsType } = component;
  const propSym = propsType && checker.getPropertyOfType(checker.getNonNullableType(propsType), propName);
  const propType = propSym ? checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(propSym, location)) : undefined;
  const wantComponent = kind === 'component' || kind === 'node' || kind === 'element';
  const here = path.dirname(component.sourceFile.fileName);

  const out: Array<Candidate & { distance: number }> = [];
  let files = 0;
  for (const sf of program.getSourceFiles()) {
    if (!isProjectFile(sf.fileName, projectRoot) || ++files > MAX_FILES) continue;
    const moduleSymbol = checker.getSymbolAtLocation(sf);
    if (!moduleSymbol) continue;
    for (const exp of checker.getExportsOfModule(moduleSymbol)) {
      const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      if (!(target.flags & ts.SymbolFlags.Value)) continue;
      const decl = target.valueDeclaration ?? target.declarations?.[0];
      // Re-exports (barrels) are listed where they are declared.
      if (!decl || decl.getSourceFile() !== sf) continue;
      const exportName = exp.getName();
      const declared = ts.getNameOfDeclaration(decl);
      const name = exportName === 'default' && declared && ts.isIdentifier(declared) ? declared.text : exportName;
      const type = checker.getTypeOfSymbolAtLocation(target, decl);
      const callable = type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0 || type.isUnion();
      if (!callable) continue;

      const props = propsOf(checker, type, decl);
      const isComponent = /^[A-Z]/.test(name) && props !== undefined;
      if (wantComponent !== isComponent) continue;
      if (!wantComponent && (/^use[A-Z0-9]/.test(name) || type.getCallSignatures().length === 0)) continue;

      let matches = false;
      if (kind === 'component' || kind === 'function') matches = !!propType && checker.isTypeAssignableTo(type, propType);
      else matches = !props || requiredCount(checker, props) === 0;

      const rel = path.relative(here, sf.fileName);
      out.push({ file: sf.fileName, exportName, name, matches, distance: rel.split(/[\\/]/).length });
    }
  }
  out.sort((a, b) => Number(b.matches) - Number(a.matches) || a.distance - b.distance || a.name.localeCompare(b.name));
  return out.map(({ distance: _, ...c }) => c);
}

/** Required props of a component, so element props prefer components that render with none. */
function requiredCount(checker: ts.TypeChecker, props: ts.Type): number {
  return checker.getPropertiesOfType(checker.getNonNullableType(props)).filter((p) => !(p.flags & ts.SymbolFlags.Optional)).length;
}

const exportCache = new Map<string, { mtimeMs: number; names: Map<string, string> }>();

/**
 * Exported names of a file by local name (syntax only, cached by mtime):
 * `export function A`, `export const B`, `export { c as d }`, `export default E`.
 * Values are export names ('default' for the default export).
 */
export function exportedNames(file: string): Map<string, string> {
  let mtimeMs = 0;
  try {
    mtimeMs = ts.sys.getModifiedTime?.(file)?.getTime() ?? 0;
  } catch {
    return new Map();
  }
  const hit = exportCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.names;
  const text = ts.sys.readFile(file) ?? '';
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Map<string, string>();
  const isExported = (n: ts.Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const isDefault = (n: ts.Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
  for (const stmt of sf.statements) {
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name && isExported(stmt)) {
      names.set(stmt.name.text, isDefault(stmt) ? 'default' : stmt.name.text);
    } else if (ts.isVariableStatement(stmt) && isExported(stmt)) {
      for (const d of stmt.declarationList.declarations) if (ts.isIdentifier(d.name)) names.set(d.name.text, d.name.text);
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && ts.isIdentifier(stmt.expression)) {
      names.set(stmt.expression.text, 'default');
    } else if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) names.set((el.propertyName ?? el.name).text, el.name.text);
    }
  }
  exportCache.set(file, { mtimeMs, names });
  return names;
}
