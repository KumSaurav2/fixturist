/** Intermediate representation of a generated value, emitted later as TS source. */
export type Val =
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'undefined' }
  | { kind: 'array'; items: Val[] }
  | { kind: 'object'; props: Array<{ key: string; value: Val }> }
  /** A callback prop; emitted as `action('name')` so calls show up in the preview's action log. */
  | { kind: 'action'; name: string }
  /**
   * A class instance (store, model, service, library object): only its data fields are
   * listed; at runtime any other member is a logged no-op. Emitted as `instance("Name", {...})`.
   */
  | { kind: 'instance'; name: string; data: Val }
  /** A lazy stand-in for anything too deep, too big or recursive. Emitted as `auto("path")`. */
  | { kind: 'auto'; path: string }
  /**
   * Verbatim source, e.g. `new Date(...)`. `needs` lists helper imports it relies on.
   * `js` is a plain-JavaScript alternative when `code` uses TypeScript syntax.
   */
  | { kind: 'raw'; code: string; js?: string; needs?: Array<'createElement' | 'forwardRef'> };

export const lit = (value: string | number | boolean | null): Val => ({ kind: 'literal', value });
export const UNDEF: Val = { kind: 'undefined' };

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Emits TypeScript source for a value; `js: true` emits plain JavaScript instead. */
export function emit(v: Val, indent = 0, js = false): string {
  const pad = '  '.repeat(indent);
  const inner = '  '.repeat(indent + 1);
  switch (v.kind) {
    case 'literal':
      return typeof v.value === 'string' ? JSON.stringify(v.value) : String(v.value);
    case 'undefined':
      return 'undefined';
    case 'action':
      return `action(${JSON.stringify(v.name)})`;
    case 'auto':
      return `auto(${JSON.stringify(v.path)})`;
    case 'instance':
      return `instance(${JSON.stringify(v.name)}, ${emit(v.data, indent, js)})`;
    case 'raw':
      return js && v.js !== undefined ? v.js : v.code;
    case 'array': {
      if (v.items.length === 0) return '[]';
      const parts = v.items.map((i) => inner + emit(i, indent + 1, js));
      return `[\n${parts.join(',\n')},\n${pad}]`;
    }
    case 'object': {
      const props = v.props.filter((p) => p.value.kind !== 'undefined');
      if (props.length === 0) return '{}';
      const parts = props.map((p) => {
        const key = IDENT.test(p.key) ? p.key : JSON.stringify(p.key);
        return `${inner}${key}: ${emit(p.value, indent + 1, js)}`;
      });
      return `{\n${parts.join(',\n')},\n${pad}}`;
    }
  }
}

export type Helper = 'createElement' | 'forwardRef' | 'action' | 'auto' | 'instance';

/** Collects the helpers a value's emitted code relies on. */
export function collectNeeds(v: Val, into = new Set<Helper>()): Set<Helper> {
  switch (v.kind) {
    case 'raw':
      v.needs?.forEach((n) => into.add(n));
      break;
    case 'action':
    case 'auto':
      into.add(v.kind);
      break;
    case 'instance':
      into.add('instance');
      collectNeeds(v.data, into);
      break;
    case 'array':
      v.items.forEach((i) => collectNeeds(i, into));
      break;
    case 'object':
      v.props.forEach((p) => collectNeeds(p.value, into));
      break;
  }
  return into;
}

export function usesAction(v: Val): boolean {
  return collectNeeds(v).has('action');
}

/** Returns a copy of `obj` with `key` set to `value` (object values only). */
export function withProp(obj: Val, key: string, value: Val): Val {
  if (obj.kind !== 'object') return obj;
  const props = obj.props.filter((p) => p.key !== key);
  const idx = obj.props.findIndex((p) => p.key === key);
  const entry = { key, value };
  if (idx === -1) props.push(entry);
  else props.splice(idx, 0, entry);
  return { kind: 'object', props };
}
