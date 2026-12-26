import ts from 'typescript';
import type { ComponentInfo } from '../analyzer/components';
import {
  INHERITED_ALLOW, LOOSE_FUNCTION_TYPES, REACT_COMPONENT, REACT_ELEMENT, REACT_NODE, REF_TYPES,
  isDomType, isInherited, isReactNodeUnion, typeNames,
} from '../generator/synthesize';

/**
 * How the Props tab edits a prop:
 *   literal   — one of a fixed set of values ('primary' | 'secondary', enums)
 *   boolean / string / number — plain values
 *   function  — callbacks: log, no-op, custom code, or a function from the codebase
 *   component — ComponentType / FC / ElementType: custom code or a component from the codebase
 *   node      — ReactNode: text, JSX, or a component from the codebase rendered as an element
 *   element   — ReactElement / JSX.Element: JSX or a component from the codebase
 *   other     — objects, arrays, class instances: custom code
 */
export type PropKind = 'literal' | 'boolean' | 'string' | 'number' | 'function' | 'component' | 'node' | 'element' | 'other';

export interface PropSchema {
  name: string;
  /** May be left out (`?:`, or missing from some members of a union). */
  optional: boolean;
  /** Accepts `null`. */
  nullable: boolean;
  /** The prop's type as written by TypeScript (shortened). */
  type: string;
  kind: PropKind;
  /** Literal kinds: the allowed values. */
  options?: Array<string | number | boolean>;
}

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
const SKIP = new Set(['key', 'ref']);
const MAX_TYPE_TEXT = 160;

/** Every prop the Props tab can edit, in declaration order. Inherited HTML attributes are left out. */
export function propSchema(component: ComponentInfo): PropSchema[] {
  const { checker, program, location, propsType } = component;
  if (!propsType) return [];
  const nonNull = checker.getNonNullableType(propsType);
  // Discriminated-union props: every member's props, optional when some member lacks them.
  const members = nonNull.isUnion() ? nonNull.types.filter((t) => !(t.flags & NULLISH)) : [nonNull];
  const byName = new Map<string, { symbols: ts.Symbol[]; inAll: boolean }>();
  for (const member of members) {
    for (const sym of checker.getPropertiesOfType(member)) {
      const entry = byName.get(sym.getName()) ?? { symbols: [], inAll: true };
      entry.symbols.push(sym);
      byName.set(sym.getName(), entry);
    }
  }
  for (const entry of byName.values()) entry.inAll = entry.symbols.length === members.length;

  const out: PropSchema[] = [];
  for (const [name, { symbols, inAll }] of byName) {
    if (SKIP.has(name)) continue;
    if (symbols.every(isInherited) && !INHERITED_ALLOW.has(name)) continue;
    const types = symbols.map((s) => checker.getTypeOfSymbolAtLocation(s, location));
    const type = types[0];
    if (typeNames(checker, checker.getNonNullableType(type)).some((n) => REF_TYPES.has(n))) continue;

    const flat = types.flatMap((t) => (t.isUnion() ? t.types : [t]));
    // `children: ReactNode` accepts undefined but is still required: only `?:` makes a prop optional.
    const optional = !inAll || symbols.some((s) => (s.flags & ts.SymbolFlags.Optional) !== 0);
    const nullable = flat.some((t) => t.flags & ts.TypeFlags.Null);
    let text = types
      .map((t) => checker.typeToString(t, location, ts.TypeFormatFlags.NoTruncation).replace(/import\("[^"]*"\)\./g, ''))
      .filter((t, i, a) => a.indexOf(t) === i)
      .join(' | ');
    if (text.length > MAX_TYPE_TEXT) text = text.slice(0, MAX_TYPE_TEXT - 1) + '…';

    const schema: PropSchema = { name, optional, nullable, type: text, kind: 'other' };
    const values = flat.filter((t) => !(t.flags & NULLISH));
    classify(checker, program, type, values, schema);
    out.push(schema);
  }
  return out;
}

function classify(checker: ts.TypeChecker, program: ts.Program, type: ts.Type, values: ts.Type[], schema: PropSchema) {
  const names = [...typeNames(checker, type), ...typeNames(checker, checker.getNonNullableType(type))];
  const has = (set: Set<string>) => names.some((n) => set.has(n));

  if (has(REACT_COMPONENT) || names.includes('ElementType')) return void (schema.kind = 'component');
  if (has(REACT_NODE) || isReactNodeUnion(checker, type)) return void (schema.kind = 'node');
  if (has(REACT_ELEMENT) && !isDomType(program, checker.getNonNullableType(type))) return void (schema.kind = 'element');
  if (values.length === 0) return;

  const isBool = (t: ts.Type) => (t.flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) !== 0;
  if (values.every(isBool)) return void (schema.kind = 'boolean');

  const literal = (t: ts.Type) => t.isStringLiteral() || t.isNumberLiteral() || (t.flags & ts.TypeFlags.BooleanLiteral) !== 0;
  if (values.every(literal)) {
    schema.kind = 'literal';
    const seen = new Set<string>();
    schema.options = [];
    for (const t of values) {
      const v = t.isStringLiteral() || t.isNumberLiteral() ? t.value : checker.typeToString(t) === 'true';
      if (seen.has(JSON.stringify(v))) continue;
      seen.add(JSON.stringify(v));
      schema.options.push(v);
    }
    return;
  }
  const callable = (t: ts.Type) =>
    t.getCallSignatures().length > 0 || typeNames(checker, t).some((n) => LOOSE_FUNCTION_TYPES.has(n));
  if (values.every(callable)) return void (schema.kind = 'function');
  if (values.every((t) => t.flags & ts.TypeFlags.StringLike)) return void (schema.kind = 'string');
  if (values.every((t) => t.flags & ts.TypeFlags.NumberLike)) return void (schema.kind = 'number');
}
