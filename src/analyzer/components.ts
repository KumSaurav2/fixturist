import path from 'node:path';
import ts from 'typescript';
import { getProgram } from './program';

export interface ComponentInfo {
  /** Export name; 'default' for the default export. */
  exportName: string;
  /** Name used in the UI and generated code. */
  displayName: string;
  /** Resolved props type; null when the component takes no props. */
  propsType: ts.Type | null;
  /** Node used as the location for type queries. */
  location: ts.Node;
  checker: ts.TypeChecker;
  program: ts.Program;
  sourceFile: ts.SourceFile;
}

const REACTISH_RETURN = /\b(JSX\.Element|Element|ReactElement|ReactNode|ReactPortal)\b/;

function returnsJsx(checker: ts.TypeChecker, sig: ts.Signature): boolean {
  const ret = checker.getReturnTypeOfSignature(sig);
  // A HOC returns a component (callable), not an element: `(C) => (props) => JSX.Element`.
  const members = ret.isUnion() ? ret.types : [ret];
  if (members.some((t) => t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0)) return false;
  return REACTISH_RETURN.test(checker.typeToString(ret, undefined, ts.TypeFormatFlags.NoTruncation));
}

/** Props type for a component type, or undefined if the type isn't a component. */
export function propsOf(checker: ts.TypeChecker, type: ts.Type, location: ts.Node): ts.Type | null | undefined {
  // React.ComponentType<P> (what HOCs like withTranslation()/withRouter() return) is a union
  // of a class and a function component type: unions expose no signatures of their own.
  if (type.isUnion()) {
    for (const member of type.types) {
      const props = propsOf(checker, member, location);
      if (props !== undefined) return props;
    }
    return undefined;
  }
  // Function components, memo(), forwardRef(), lazy() all expose a call signature.
  // Overloaded components (e.g. Material-UI's OverridableComponent): React's ComponentProps
  // uses the last signature, so prefer that one.
  for (const sig of [...type.getCallSignatures()].reverse()) {
    if (!returnsJsx(checker, sig)) continue;
    const param = sig.getParameters()[0];
    if (!param) return null; // component takes no props
    return checker.getTypeOfSymbolAtLocation(param, location);
  }
  // Class components: read `props` from the instance type.
  for (const sig of type.getConstructSignatures()) {
    const instance = checker.getReturnTypeOfSignature(sig);
    const propsSym = instance.getProperty('props');
    const render = instance.getProperty('render');
    if (propsSym && render) {
      return checker.getTypeOfSymbolAtLocation(propsSym, location);
    }
  }
  return undefined;
}

function localNameOf(symbol: ts.Symbol): string | undefined {
  const decl = symbol.declarations?.[0];
  if (!decl) return undefined;
  const name = ts.getNameOfDeclaration(decl);
  if (name && ts.isIdentifier(name)) return name.text;
  if (ts.isExportAssignment(decl)) return wrappedName(decl.expression);
  return undefined;
}

/** withTranslation()(observer(NoWebinarCard)) -> NoWebinarCard */
function wrappedName(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return /^[A-Z]/.test(expr.text) ? expr.text : undefined;
  if (ts.isCallExpression(expr)) {
    for (const arg of [...expr.arguments].reverse()) {
      const name = wrappedName(arg);
      if (name) return name;
    }
    return wrappedName(expr.expression);
  }
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)) return wrappedName(expr.expression);
  return undefined;
}

/** Button.tsx -> Button, NoWebinarCard/index.tsx -> NoWebinarCard */
function fileComponentName(fileName: string): string {
  const base = path.basename(fileName).replace(/\.[jt]sx?$/, '');
  const name = base === 'index' ? path.basename(path.dirname(fileName)) : base;
  const pascal = name.replace(/(^|[-_ ])(\w)/g, (_m, _s, c: string) => c.toUpperCase());
  return /^[A-Za-z_$][\w$]*$/.test(pascal) ? pascal : 'Component';
}

/** Type-checked list of React components exported from `fileName`. */
export function analyzeFile(fileName: string): ComponentInfo[] {
  const program = getProgram(fileName);
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(fileName);
  if (!sourceFile) throw new Error(`TypeScript could not load ${fileName}`);

  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return [];

  const out: ComponentInfo[] = [];
  for (const exp of checker.getExportsOfModule(moduleSymbol)) {
    const exportName = exp.getName();
    if (exportName !== 'default' && !/^[A-Z]/.test(exportName)) continue;

    const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
    const decl = target.valueDeclaration ?? target.declarations?.[0] ?? exp.declarations?.[0];
    if (!decl) continue;
    // Skip type-only exports.
    if (!(target.flags & ts.SymbolFlags.Value)) continue;

    const type = checker.getTypeOfSymbolAtLocation(target, decl);
    const propsType = propsOf(checker, type, decl);
    if (propsType === undefined) continue;

    const displayName =
      exportName === 'default' ? localNameOf(target) ?? localNameOf(exp) ?? fileComponentName(fileName) : exportName;
    out.push({ exportName, displayName, propsType, location: decl, checker, program, sourceFile });
  }
  return out;
}

export function findComponent(fileName: string, exportName: string): ComponentInfo {
  const all = analyzeFile(fileName);
  const found = all.find((c) => c.exportName === exportName);
  if (!found) {
    const names = all.map((c) => c.exportName).join(', ') || 'none';
    throw new Error(`No component exported as "${exportName}" in ${fileName} (found: ${names}).`);
  }
  return found;
}
