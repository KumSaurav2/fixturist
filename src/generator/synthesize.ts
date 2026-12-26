import ts from 'typescript';
import { Faker, en } from '@faker-js/faker';
import { guessNumber, guessString, longText } from './heuristics';
import { findProjectRoot, projectDateFormat } from '../project';
import { lit, UNDEF, type Val } from './values';

/**
 * default: realistic values for required props and the component's own optional props.
 * empty:   required props only, empty strings/arrays, zeros — exercises empty states.
 * long:    like default, but long prose and long lists — exercises overflow/wrapping.
 */
export type Mode = 'default' | 'empty' | 'long';

export interface SynthOptions {
  mode: Mode;
  seed: number;
  fakerMap?: Record<string, string>;
  /** Optional props whose names match are left out (e.g. `error` in a hook result). */
  skipOptional?: RegExp;
  /** Class instances nested deeper than this become auto() (default 2). */
  maxInstanceNesting?: number;
  /** Date-time string format; detected from the project when omitted. */
  dateFormat?: string;
}

/** Project date format per source directory, so each file is only resolved once. */
const dateFormatByDir = new Map<string, string | undefined>();
function dateFormatFor(fileName: string): string | undefined {
  const dir = fileName.slice(0, Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')));
  if (!dateFormatByDir.has(dir)) {
    const root = findProjectRoot(fileName);
    dateFormatByDir.set(dir, root ? projectDateFormat(root) : undefined);
  }
  return dateFormatByDir.get(dir);
}

export const REACT_NODE = new Set(['ReactNode', 'ReactChild', 'ReactFragment', 'ReactText', 'ReactChildren']);
export const REACT_ELEMENT = new Set(['ReactElement', 'ReactPortal', 'JSX.Element', 'Element']);
export const REACT_COMPONENT = new Set([
  'ComponentType', 'FC', 'FunctionComponent', 'ComponentClass', 'JSXElementConstructor',
  'ExoticComponent', 'NamedExoticComponent', 'LazyExoticComponent', 'MemoExoticComponent',
  'ForwardRefExoticComponent',
]);
/** Built-in callable types declared as plain interfaces (no call signature of their own). */
export const LOOSE_FUNCTION_TYPES = new Set(['Function', 'CallableFunction', 'NewableFunction']);
export const REF_TYPES = new Set(['Ref', 'RefObject', 'LegacyRef', 'MutableRefObject', 'RefCallback', 'ForwardedRef']);

/** Optional props we never fill: they only add noise to a preview. */
const SKIP_PROPS = new Set(['key', 'ref', 'className', 'style', 'sx', 'css', 'as', 'tabIndex']);
/** Optional props inherited from library types (e.g. HTML attributes) that are still worth filling. */
export const INHERITED_ALLOW = new Set(['children', 'onClick']);
/** Booleans that default to true so the component actually shows something. */
const TRUTHY_FLAG = /^(is)?(open|visible|show|shown|expanded|active|enabled|checked|selected|mounted)$/i;
/** shouldRenderIcon, shouldShowFooter, showHeader, renderActions: on by default so content shows. */
const TRUTHY_PREFIX = /^(should(Render|Show|Display)|show|render|display)[A-Z]/;

const NULLISH = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

const LIST_LENGTH: Record<Mode, number> = { default: 3, empty: 0, long: 8 };
const MAX_DEPTH = 6;
/** Values generated per top-level value (a props object, a hook result) before falling back to auto(). */
const NODE_BUDGET = 400;
/** Class instances nested inside class instances beyond this become auto(). */
const MAX_INSTANCE_NESTING = 2;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** 'tags' -> 'tag', 'categories' -> 'category' — used to name array items. */
function singular(name: string): string {
  if (/ies$/.test(name)) return name.slice(0, -3) + 'y';
  if (/(ss|us)$/.test(name)) return name;
  if (/s$/.test(name)) return name.slice(0, -1);
  return name;
}

export class Synthesizer {
  private readonly f: Faker;
  private readonly active = new Set<ts.Type>();
  private counter = 0;
  private nodes = 0;
  private instanceLevel = 0;
  /** True while generating a component's props (not a hook result or nested store data). */
  private forProps = false;

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly program: ts.Program,
    private readonly location: ts.Node,
    private readonly opts: SynthOptions,
  ) {
    this.f = new Faker({ locale: [en] });
    this.f.seed(opts.seed);
    this.dateFormat = opts.dateFormat ?? dateFormatFor(location.getSourceFile().fileName);
  }

  private readonly dateFormat: string | undefined;

  /** Generates the props object for a component's props type. */
  props(type: ts.Type | null): Val {
    if (!type) return { kind: 'object', props: [] };
    this.forProps = true;
    try {
      const v = this.root(type, 'props');
      return v.kind === 'object' ? v : { kind: 'object', props: [] };
    } finally {
      this.forProps = false;
    }
  }

  /** Generates a top-level value (props object, hook result) with a fresh size budget. */
  root(type: ts.Type, name: string): Val {
    this.nodes = 0;
    this.instanceLevel = 0;
    return this.value(type, name, 0);
  }

  value(type: ts.Type, name: string, depth: number): Val {
    if (++this.nodes > NODE_BUDGET) return { kind: 'auto', path: name };
    const { checker } = this;

    const react = this.reactValue(type, name);
    if (react) return react;

    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return this.stringValue(name);
    if (type.flags & (ts.TypeFlags.Never | ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return UNDEF;
    if (type.flags & ts.TypeFlags.Null) return lit(null);

    if (type.flags & ts.TypeFlags.Boolean || isBooleanUnion(type)) {
      // `shouldShowX` on a component's own props means "show X"; deeper in stores/data it can
      // just as well hide the component, so only top-level props default to true.
      const showProp = this.forProps && depth === 1 && TRUTHY_PREFIX.test(name);
      return lit(this.opts.mode !== 'empty' && (TRUTHY_FLAG.test(name) || showProp));
    }

    if (type.isUnion()) {
      const members = type.types.filter((t) => !(t.flags & NULLISH));
      if (members.length === 0) return UNDEF;
      if (members.length === 1) return this.value(members[0], name, depth);
      // `boolean | undefined` arrives as true | false | undefined.
      if (members.every((t) => t.flags & ts.TypeFlags.BooleanLiteral)) {
        return this.value(checker.getNonNullableType(type), name, depth);
      }
      const literal = members.find((t) => t.isLiteral() || t.flags & ts.TypeFlags.BooleanLiteral);
      if (members.every((t) => t.isLiteral() || t.flags & ts.TypeFlags.BooleanLiteral) && literal) {
        return this.value(literal, name, depth);
      }
      // Mixed union: prefer a non-function member, then fall back to the first.
      const pick = members.find((t) => t.getCallSignatures().length === 0) ?? members[0];
      return this.value(pick, name, depth);
    }

    if (type.isStringLiteral() || type.isNumberLiteral()) return literalOf(type);
    if (type.flags & ts.TypeFlags.BooleanLiteral) {
      return lit(checker.typeToString(type) === 'true');
    }
    if (type.flags & ts.TypeFlags.TemplateLiteral) return lit('');
    if (type.flags & ts.TypeFlags.StringLike) return this.stringValue(name);
    if (type.flags & ts.TypeFlags.NumberLike) {
      return lit(this.opts.mode === 'empty' ? 0 : guessNumber(this.f, name));
    }
    if (type.flags & ts.TypeFlags.BigIntLike) return { kind: 'raw', code: '1n' };
    if (type.flags & ts.TypeFlags.ESSymbolLike) return { kind: 'raw', code: `Symbol(${JSON.stringify(name)})` };

    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = checker.getBaseConstraintOfType(type);
      return constraint && constraint !== type ? this.value(constraint, name, depth) : this.stringValue(name);
    }

    // The `object` keyword type.
    if (type.flags & ts.TypeFlags.NonPrimitive) return { kind: 'object', props: [] };
    if (type.flags & ts.TypeFlags.Object || type.isIntersection()) {
      // Depth only limits nested objects; primitives deep inside still get values.
      if (depth > MAX_DEPTH) return UNDEF;
      return this.objectish(type, name, depth);
    }
    return UNDEF;
  }

  private stringValue(name: string): Val {
    if (this.opts.mode === 'empty') return lit('');
    const guess = guessString(this.f, name, `${name}${this.counter++}`, this.opts.fakerMap, { dateFormat: this.dateFormat });
    if (this.opts.mode === 'long' && guess.kind === 'text') return lit(longText(this.f, guess.value));
    return lit(guess.value);
  }

  private textFor(name: string): string {
    if (this.opts.mode === 'empty') return '';
    const base =
      name === 'children' || name === 'props'
        ? cap(this.f.lorem.words(2))
        : guessString(this.f, name, `${name}${this.counter++}`, this.opts.fakerMap, { dateFormat: this.dateFormat }).value;
    return this.opts.mode === 'long' ? longText(this.f, base) : base;
  }

  /** React-specific types: nodes, elements, component types, refs, CSS. */
  private reactValue(type: ts.Type, name: string): Val | undefined {
    const names = typeNames(this.checker, type);
    const has = (set: Set<string>) => names.some((n) => set.has(n));

    if (has(REF_TYPES)) return UNDEF;
    if (names.includes('CSSProperties')) return { kind: 'object', props: [] };
    if (names.includes('ElementType')) return lit('div');
    if (has(REACT_COMPONENT)) {
      const label = JSON.stringify(cap(name));
      // forwardRef() satisfies both plain and exotic component types (LucideIcon, memo(), …).
      const js = `forwardRef(() => createElement('span', null, ${label}))`;
      return { kind: 'raw', code: `(${js} as any)`, js, needs: ['createElement', 'forwardRef'] };
    }
    if (has(REACT_NODE) || isReactNodeUnion(this.checker, type)) {
      return lit(this.textFor(name));
    }
    if (has(REACT_ELEMENT) && !isDomType(this.program, type)) {
      return {
        kind: 'raw',
        code: `createElement('span', null, ${JSON.stringify(this.textFor(name) || cap(name))})`,
        needs: ['createElement'],
      };
    }
    return undefined;
  }

  private objectish(type: ts.Type, name: string, depth: number): Val {
    const { checker } = this;
    const names = typeNames(checker, type);

    if (names.some((n) => LOOSE_FUNCTION_TYPES.has(n)) && isLibType(this.program, type)) {
      // A constructor can't be an arrow function; an empty class satisfies NewableFunction.
      return names.includes('NewableFunction') ? { kind: 'raw', code: 'class {}' } : { kind: 'action', name };
    }
    if (names.includes('Date')) return { kind: 'raw', code: `new Date('2025-01-15T10:30:00.000Z')` };
    if (names.includes('Map') || names.includes('ReadonlyMap')) return { kind: 'raw', code: 'new Map()' };
    if (names.includes('Set') || names.includes('ReadonlySet')) return { kind: 'raw', code: 'new Set()' };
    if (names.includes('Promise')) return { kind: 'raw', code: 'Promise.resolve()' };
    if (names.includes('RegExp')) return { kind: 'raw', code: '/.*/' };

    if (checker.isTupleType(type)) {
      const args = checker.getTypeArguments(type as ts.TypeReference);
      return {
        kind: 'array',
        items: args.map((t, i) => {
          const v = this.value(t, `${name}${i}`, depth + 1);
          return v.kind !== 'undefined' ? v : acceptsUndefined(t) ? EXPLICIT_UNDEFINED : { kind: 'auto', path: `${name}${i}` };
        }),
      };
    }
    if (checker.isArrayType(type)) {
      const [elem] = checker.getTypeArguments(type as ts.TypeReference);
      const n = LIST_LENGTH[this.opts.mode];
      const items: Val[] = [];
      for (let i = 0; i < n && elem; i++) {
        const v = this.value(elem, singular(name), depth + 1);
        if (v.kind === 'undefined') break; // too deep / recursive: a shorter (or empty) list is still valid
        items.push(v);
      }
      return { kind: 'array', items };
    }

    const props = checker.getPropertiesOfType(type);
    if (type.getCallSignatures().length > 0 && props.length === 0) {
      return { kind: 'action', name };
    }

    if (isDomType(this.program, type)) {
      return /Element$/.test(names[0] ?? '')
        ? { kind: 'raw', code: `document.createElement('div')` }
        : UNDEF;
    }

    if (this.active.has(type)) return UNDEF; // recursive type, stop here
    if (this.isInstanceType(type)) return this.instance(type, name, depth);
    this.active.add(type);
    try {
      if (props.length === 0) {
        const index = checker.getIndexInfosOfType(type)[0];
        if (index && this.opts.mode !== 'empty') {
          return {
            kind: 'object',
            props: [1, 2].map((i) => ({ key: `${singular(name)}${i}`, value: this.value(index.type, singular(name), depth + 1) })),
          };
        }
        return { kind: 'object', props: [] };
      }

      const out: Array<{ key: string; value: Val }> = [];
      for (const prop of props) {
        const key = prop.getName();
        // Symbol-keyed members ([Symbol.iterator] etc.) surface as internal "__@name@id" names.
        if (key.startsWith('__@')) continue;
        const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
        if (optional) {
          if (this.opts.mode === 'empty') continue;
          if (SKIP_PROPS.has(key)) continue;
          if (this.opts.skipOptional?.test(key)) continue;
          if (isInherited(prop) && !INHERITED_ALLOW.has(key)) continue;
        }
        const propType = checker.getTypeOfSymbolAtLocation(prop, this.location);
        let value = this.value(propType, key, depth + 1);
        // Required but nothing sensible to generate (cycle, depth): a lazy stand-in keeps it type-safe.
        if (!optional && value.kind === 'undefined') {
          value = acceptsUndefined(propType) ? EXPLICIT_UNDEFINED : { kind: 'auto', path: key };
        }
        out.push({ key, value });
      }
      return { kind: 'object', props: out };
    } finally {
      this.active.delete(type);
    }
  }

  /**
   * Classes (MobX stores, models, services) and library objects with methods (AxiosInstance…)
   * are behaviour, not data: an object literal can't satisfy them and expanding them explodes.
   */
  private isInstanceType(type: ts.Type): boolean {
    const sym = type.getSymbol();
    if (!sym) return false;
    if (sym.flags & ts.SymbolFlags.Class) return true;
    const decls = sym.declarations ?? [];
    const external =
      decls.length > 0 &&
      decls.every((d) => {
        const sf = d.getSourceFile();
        return /[\\/]node_modules[\\/]/.test(sf.fileName) || this.program.isSourceFileDefaultLibrary(sf);
      });
    return external && this.checker.getPropertiesOfType(type).some((p) => p.flags & ts.SymbolFlags.Method);
  }

  /** instance("UserStore", { public data fields }) — methods are supplied at runtime as logged no-ops. */
  private instance(type: ts.Type, name: string, depth: number): Val {
    const className = type.getSymbol()?.getName() ?? 'Object';
    if (this.instanceLevel >= (this.opts.maxInstanceNesting ?? MAX_INSTANCE_NESTING)) return { kind: 'auto', path: name };
    const { checker } = this;
    this.active.add(type);
    this.instanceLevel++;
    try {
      const props: Array<{ key: string; value: Val }> = [];
      for (const prop of checker.getPropertiesOfType(type)) {
        const key = prop.getName();
        if (key.startsWith('__@') || key.startsWith('#') || key.startsWith('_')) continue;
        if (prop.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.SetAccessor) && !(prop.flags & ts.SymbolFlags.GetAccessor)) continue;
        const decl = prop.valueDeclaration ?? prop.declarations?.[0];
        if (decl && ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
        const propType = checker.getTypeOfSymbolAtLocation(prop, this.location);
        // Function-valued fields (arrow-function methods) are supplied at runtime too.
        if (propType.getCallSignatures().length > 0 && checker.getPropertiesOfType(propType).length === 0) continue;
        const value = this.value(propType, key, depth + 1);
        if (value.kind !== 'undefined') props.push({ key, value });
      }
      return { kind: 'instance', name: className, data: { kind: 'object', props } };
    } finally {
      this.instanceLevel--;
      this.active.delete(type);
    }
  }
}

/** `undefined` written out (plain UNDEF values are omitted from objects). */
const EXPLICIT_UNDEFINED: Val = { kind: 'raw', code: 'undefined' };

function acceptsUndefined(type: ts.Type): boolean {
  if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  return type.isUnion() && type.types.some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
}

/**
 * Literal value for a literal type. Enum members are emitted with a cast so
 * the fixture file doesn't need to import the enum.
 */
export function literalOf(type: ts.StringLiteralType | ts.NumberLiteralType): Val {
  if (type.flags & ts.TypeFlags.EnumLiteral) {
    return { kind: 'raw', code: `(${JSON.stringify(type.value)} as any)`, js: JSON.stringify(type.value) };
  }
  return lit(type.value);
}

/** Alias / symbol names of a type, e.g. ['ReactNode'] or ['Date']. */
export function typeNames(checker: ts.TypeChecker, type: ts.Type): string[] {
  const out: string[] = [];
  if (type.aliasSymbol) out.push(type.aliasSymbol.getName());
  const sym = type.getSymbol();
  if (sym) out.push(sym.getName());
  if (out.length === 0 || out.includes('Element')) {
    const str = checker.typeToString(type);
    if (str === 'JSX.Element') out.push('JSX.Element');
  }
  return out;
}

function isBooleanUnion(type: ts.Type): boolean {
  return type.isUnion() && type.types.length === 2 && type.types.every((t) => t.flags & ts.TypeFlags.BooleanLiteral);
}

/**
 * `children?: ReactNode` loses its alias name once `| undefined` is added,
 * so recognise ReactNode by shape: a union that includes ReactElement.
 */
export function isReactNodeUnion(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (!type.isUnion()) return false;
  return type.types.some((t) => typeNames(checker, t).some((n) => n === 'ReactElement' || n === 'ReactPortal'))
    && type.types.some((t) => t.flags & ts.TypeFlags.String);
}

/** True for types declared in TypeScript's default lib files (lib.es5.d.ts, lib.dom.d.ts, …). */
export function isLibType(program: ts.Program, type: ts.Type): boolean {
  const decls = type.getSymbol()?.declarations ?? [];
  return decls.length > 0 && decls.every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()));
}

/** True for browser types from TypeScript's DOM lib (e.g. HTMLElement, MouseEvent). */
export function isDomType(program: ts.Program, type: ts.Type): boolean {
  const decl = type.getSymbol()?.declarations?.[0];
  if (!decl) return false;
  const sf = decl.getSourceFile();
  return program.isSourceFileDefaultLibrary(sf) && /lib\.(dom|webworker)/.test(sf.fileName);
}

/** Prop declared only in node_modules typings (e.g. inherited HTML attributes). */
export function isInherited(prop: ts.Symbol): boolean {
  const decls = prop.declarations ?? [];
  return decls.length > 0 && decls.every((d) => /[\\/]node_modules[\\/]/.test(d.getSourceFile().fileName));
}
