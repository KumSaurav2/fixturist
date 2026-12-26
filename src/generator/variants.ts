import ts from 'typescript';
import type { ComponentInfo } from '../analyzer/components';
import { hashSeed } from './heuristics';
import { literalOf, Synthesizer, type Mode } from './synthesize';
import { emit, lit, withProp, type Val } from './values';

export interface Variant {
  name: string;
  /** Full props for this variant. */
  props: Val;
  /** When set, this variant is the default variant with these props changed. */
  patch?: Array<{ key: string; value: Val }>;
}

export interface VariantOptions {
  seed?: number;
  fakerMap?: Record<string, string>;
  /** Upper bound on generated variants. */
  max?: number;
}

const MAX_PER_PROP = 6;
const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

function isUserDeclared(prop: ts.Symbol): boolean {
  const decls = prop.declarations ?? [];
  return decls.length > 0 && !decls.every((d) => /[\\/]node_modules[\\/]/.test(d.getSourceFile().fileName));
}

/** Literal members of a union like 'primary' | 'secondary', or [] if not a literal union. */
function literalMembers(type: ts.Type): Array<{ label: string; value: Val }> {
  if (!type.isUnion()) return [];
  const members = type.types.filter((t) => !(t.flags & NULLISH));
  if (members.length < 2 || !members.every((t) => t.isStringLiteral() || t.isNumberLiteral())) return [];
  return members.map((t) => {
    const lt = t as ts.StringLiteralType | ts.NumberLiteralType;
    return { label: String(lt.value), value: literalOf(lt) };
  });
}

function isBooleanish(type: ts.Type): boolean {
  if (type.flags & ts.TypeFlags.Boolean) return true;
  if (!type.isUnion()) return false;
  const members = type.types.filter((t) => !(t.flags & NULLISH));
  return members.length > 0 && members.every((t) => t.flags & ts.TypeFlags.BooleanLiteral);
}

function propValue(obj: Val, key: string): Val | undefined {
  return obj.kind === 'object' ? obj.props.find((p) => p.key === key)?.value : undefined;
}

/** Name for a member of a discriminated union, e.g. "kind=error". */
function discriminantName(checker: ts.TypeChecker, member: ts.Type, location: ts.Node): string | undefined {
  for (const prop of checker.getPropertiesOfType(member)) {
    const t = checker.getTypeOfSymbolAtLocation(prop, location);
    if (t.isStringLiteral() || t.isNumberLiteral()) return `${prop.getName()}=${t.value}`;
  }
  return undefined;
}

/**
 * Builds the set of fixture variants for a component:
 *   default, one per literal-union value, one per boolean flag, empty, long text.
 */
export function buildVariants(component: ComponentInfo, opts: VariantOptions = {}): Variant[] {
  const { checker, program, location, propsType } = component;
  const seed = hashSeed(component.sourceFile.fileName.split(/[\\/]/).pop() ?? '', component.displayName, opts.seed ?? 1);
  const max = opts.max ?? 16;
  const synth = (mode: Mode) =>
    new Synthesizer(checker, program, location, { mode, seed, fakerMap: opts.fakerMap });

  const variants: Variant[] = [];
  const add = (name: string, props: Val, patch?: Variant['patch']) => {
    if (variants.length >= max) return;
    const code = emit(props);
    if (variants.some((v) => v.name === name || emit(v.props) === code)) return;
    variants.push({ name, props, patch });
  };
  const addPatch = (name: string, base: Val, key: string, value: Val) =>
    add(name, withProp(base, key, value), [{ key, value }]);

  if (!propsType) {
    add('default', { kind: 'object', props: [] });
    return variants;
  }

  const nonNull = checker.getNonNullableType(propsType);

  // Discriminated-union props: one variant per member.
  // forwardRef turns `A | B` into `(A & RefAttributes) | (B & RefAttributes)`, hence Intersection.
  const isObjectish = (t: ts.Type) => (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
  if (nonNull.isUnion() && nonNull.types.every(isObjectish)) {
    nonNull.types.forEach((member, i) => {
      const name = i === 0 ? 'default' : discriminantName(checker, member, location) ?? `variant ${i + 1}`;
      add(name, synth('default').props(member));
    });
  } else {
    const base = synth('default').props(nonNull);
    add('default', base);

    const props = checker.getPropertiesOfType(nonNull).filter(isUserDeclared);
    // Literal unions first ('variant', 'size', 'status'...), they change appearance the most.
    for (const prop of props) {
      const key = prop.getName();
      const type = checker.getTypeOfSymbolAtLocation(prop, location);
      const current = propValue(base, key);
      const currentCode = current ? emit(current) : undefined;
      for (const { label, value } of literalMembers(type).slice(0, MAX_PER_PROP + 1)) {
        if (emit(value) === currentCode) continue;
        addPatch(`${key}=${label}`, base, key, value);
      }
    }
    for (const prop of props) {
      const key = prop.getName();
      const type = checker.getTypeOfSymbolAtLocation(prop, location);
      if (!isBooleanish(type)) continue;
      const current = propValue(base, key);
      const flipped = !(current?.kind === 'literal' && current.value === true);
      addPatch(flipped ? key : `${key}=false`, base, key, lit(flipped));
    }
  }

  add('empty', synth('empty').props(nonNull.isUnion() ? nonNull.types[0] : nonNull));

  // Long text: only the top-level text props change, so write it as a patch over the default.
  const base = variants[0]?.props;
  const long = synth('long').props(nonNull.isUnion() ? nonNull.types[0] : nonNull);
  if (base?.kind === 'object' && long.kind === 'object') {
    const isText = (v: Val) =>
      (v.kind === 'literal' && typeof v.value === 'string') ||
      (v.kind === 'array' && v.items.length > 0 && v.items.every((i) => i.kind === 'literal' && typeof i.value === 'string'));
    const patch = long.props.filter((p) => isText(p.value) && emit(p.value) !== emit(propValue(base, p.key) ?? lit('')));
    if (patch.length > 0) {
      let props: Val = base;
      for (const p of patch) props = withProp(props, p.key, p.value);
      add('long text', props, patch);
    }
  }
  return variants;
}
