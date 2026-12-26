// Fixturist browser runtime. Served by the preview server as /@fixturist/runtime.js
// and imported by every preview entry. Talks to the VS Code webview via postMessage.
import { Component, createElement, forwardRef } from 'react';
import { createRoot } from 'react-dom/client';

const post = (msg) => {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ source: 'fixturist', ...msg }, '*');
    }
  } catch {
    /* ignore */
  }
};

/** Turns arbitrary callback args (events, DOM nodes, cycles) into something postMessage-safe. */
function safe(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'function') return `[function ${value.name || 'anonymous'}]`;
  if (t !== 'object') return String(value);
  if (value.nativeEvent && value.type) return `[${value.constructor?.name || 'SyntheticEvent'} ${value.type}]`;
  if (typeof Event !== 'undefined' && value instanceof Event) return `[${value.constructor.name} ${value.type}]`;
  if (typeof Node !== 'undefined' && value instanceof Node) return `[${value.nodeName}]`;
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[circular]';
  if (depth > 4) return '[…]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => safe(v, depth + 1, seen));
  const out = {};
  for (const key of Object.keys(value).slice(0, 50)) out[key] = safe(value[key], depth + 1, seen);
  return out;
}

let lastAction = { key: '', time: 0 };
function report(name, args) {
  // Store methods called during render would flood the log: drop immediate repeats.
  const key = name + argsKeySafe(args);
  const now = Date.now();
  if (key === lastAction.key && now - lastAction.time < 500) return;
  lastAction = { key, time: now };
  console.info('[fixturist] action', name, ...args);
  post({ type: 'action', name, args: args.map((a) => safe(a)), time: now });
}
function argsKeySafe(args) {
  try {
    return JSON.stringify(args.map((a) => safe(a)));
  } catch {
    return String(args.length);
  }
}

/**
 * What an unknown method returns, from its name: getUserAPIStatus() -> 200 (loaded),
 * getUserAPIError() -> null, isEnabled() -> false, getCount() -> 0, anything else a stand-in.
 */
function guessReturn(name, label) {
  if (/status(code)?$/i.test(name)) return 200;
  if (/error$/i.test(name)) return null;
  if (/^(is|has|should|can|was|did)[A-Z]/.test(name)) return false;
  if (/(count|total|length)$/i.test(name)) return 0;
  return auto(`${label}()`);
}

const EMPTY_ARRAY_METHODS = new Set(['map', 'filter', 'flatMap', 'slice', 'concat', 'sort', 'reverse', 'flat', 'splice']);
const autoCache = new Map();

/**
 * Lazy stand-in for values Fixturist didn't write out (too deep, too large, recursive):
 * reading any property gives another stand-in, calling it is logged and returns one,
 * it renders as nothing, iterates as empty, and `await` resolves it to undefined.
 */
function auto(path) {
  if (autoCache.has(path)) return autoCache.get(path);
  const children = new Map();
  const target = function () {};
  const proxy = new Proxy(target, {
    get(_t, key) {
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return function* () {};
      if (typeof key === 'symbol') return undefined;
      switch (key) {
        case 'toString':
        case 'valueOf':
        case 'toLocaleString':
          return () => '';
        case 'toJSON':
          return () => null;
        case 'then':
          return (onFulfilled, onRejected) => Promise.resolve(undefined).then(onFulfilled, onRejected);
        case '$$typeof':
        case 'constructor':
        case 'prototype':
        case '__esModule':
        case 'nodeType':
          return undefined;
        case 'length':
        case 'size':
          return 0;
        case 'forEach':
          return () => undefined;
        case 'find':
          return () => undefined;
        case 'some':
        case 'every':
        case 'includes':
        case 'has':
          return () => false;
        case 'reduce':
          return (_fn, init) => init;
        case 'join':
          return () => '';
      }
      if (EMPTY_ARRAY_METHODS.has(key)) return () => [];
      if (!children.has(key)) children.set(key, auto(`${path}.${key}`));
      return children.get(key);
    },
    apply(_t, _this, args) {
      report(`${path}()`, args);
      return guessReturn(path.split('.').pop() || '', path);
    },
    construct() {
      return auto(`new ${path}()`);
    },
  });
  autoCache.set(path, proxy);
  return proxy;
}

/** A class instance: the generated data fields, plus a logged no-op for every other member. */
function instance(name, data) {
  const methods = new Map();
  return new Proxy(data || {}, {
    get(target, key, receiver) {
      if (key in target) return Reflect.get(target, key, receiver);
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON' || key === '$$typeof') return undefined;
      if (key === 'toString') return () => `[${name}]`;
      if (!methods.has(key)) {
        const label = `${name}.${key}`;
        methods.set(key, (...args) => {
          report(`${label}()`, args);
          return guessReturn(key, label);
        });
      }
      return methods.get(key);
    },
  });
}

/**
 * Stand-in styled-components theme for projects whose real theme isn't set up in
 * fixturist.preview.tsx: `theme.colors.blue900` (any path) reads as an empty value,
 * so styles render without crashing, just without theme colours.
 */
function ThemeValue() {}
const themeCache = new Map();
function themeValue(path) {
  if (themeCache.has(path)) return themeCache.get(path);
  const proxy = new Proxy(new ThemeValue(), {
    get(_t, key) {
      if (key === Symbol.toPrimitive) return () => '';
      if (typeof key === 'symbol') return undefined;
      switch (key) {
        case 'toString':
        case 'valueOf':
          return () => '';
        case 'constructor':
          return ThemeValue; // not a plain object: styled-components stringifies it instead of expanding it
        case 'hasOwnProperty':
          return () => false;
        case 'then':
        case '$$typeof':
        case 'styledComponentId':
        case 'isCss':
        case 'toJSON':
          return undefined;
      }
      return themeValue(`${path}.${key}`);
    },
    has() {
      return false;
    },
  });
  themeCache.set(path, proxy);
  return proxy;
}
/**
 * The theme root has real own keys: styled-components (and spreads like {...theme})
 * copy only own keys, so a bare proxy would arrive empty.
 */
export function autoTheme(keys = []) {
  const theme = {};
  for (const key of keys) theme[key] = themeValue(`theme.${key}`);
  return theme;
}

/** MobX stores for `inject('userStore')` / useContext(MobXProviderContext): any store name works. */
let storesProxy;
export function autoStores() {
  if (!storesProxy) {
    const stores = new Map();
    storesProxy = new Proxy(
      {},
      {
        get(_t, key) {
          if (typeof key !== 'string' || key === 'then' || key === 'toJSON') return undefined;
          if (!stores.has(key)) stores.set(key, instance(key, {}));
          return stores.get(key);
        },
        has: (_t, key) => typeof key === 'string',
      },
    );
  }
  return storesProxy;
}

window.__fixturist = {
  action(name, args) {
    report(name, args);
  },
  auto,
  instance,
};

/** Errors seen on this page (also handy when opening a preview directly in a browser). */
window.__fixturistErrors = [];
window.addEventListener('error', (e) => {
  window.__fixturistErrors.push(`${e.message}\n${(e.error && e.error.stack) || ''}`);
  post({ type: 'error', message: e.message, stack: e.error && e.error.stack });
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  window.__fixturistErrors.push(`Unhandled rejection: ${(r && r.stack) || r}`);
  post({ type: 'error', message: `Unhandled rejection: ${(r && r.message) || r}`, stack: r && r.stack });
});

const style = document.createElement('style');
style.textContent = `
  html, body { margin: 0; min-height: 100%; }
  body { padding: 16px; box-sizing: border-box; background: #ffffff; }
  body[data-bg="dark"] { background: #1e1e1e; color: #e6e6e6; }
  body[data-bg="checker"] {
    background-color: #fff;
    background-image: linear-gradient(45deg, #eee 25%, transparent 25%), linear-gradient(-45deg, #eee 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #eee 75%), linear-gradient(-45deg, transparent 75%, #eee 75%);
    background-size: 16px 16px; background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  }
  .fixturist-error { font: 12px/1.5 ui-monospace, Menlo, monospace; color: #b00020; background: #fff0f0;
    border: 1px solid #f3c2c2; border-radius: 6px; padding: 12px; white-space: pre-wrap; margin: 0; }
  .fixturist-error strong { display: block; font-size: 13px; margin-bottom: 6px; }
`;
document.head.appendChild(style);

function errorView(title, error) {
  const stack = (error && error.stack) || String(error);
  return createElement('pre', { className: 'fixturist-error' }, createElement('strong', null, title), stack);
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    post({
      type: 'error',
      message: String((error && error.message) || error),
      stack: error && error.stack,
      componentStack: info && info.componentStack,
    });
  }
  componentDidUpdate(prev) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (this.state.error) return errorView(`Render error in variant "${String(this.props.resetKey).replace(/:\d+$/, '')}"`, this.state.error);
    return this.props.children;
  }
}

// ---------------------------------------------------------------------------
// Dependencies: components and hooks the previewed component imports are routed
// through __dep() by the preview server's module proxies. What each one does is
// decided here, per page: the generated defaults, overridden by the fixture
// file's `deps` / `mocks`.

const COMPONENT_MODES = ['fixture', 'real', 'stub'];
const HOOK_MODES = ['real', 'mock'];
let registry = { defs: {}, overrides: {}, mocks: {} };
const used = new Set();
const cache = new Map();
let reportTimer = 0;

export function registerDeps(defs, fixtures) {
  registry = {
    defs: defs || {},
    overrides: (fixtures && fixtures.deps) || {},
    mocks: (fixtures && fixtures.mocks) || {},
  };
  reportDeps();
}

function resolve(key) {
  const def = registry.defs[key];
  if (!def) return undefined;
  const allowed = def.kind === 'hook' ? HOOK_MODES : COMPONENT_MODES;
  const override = registry.overrides[key];
  return { def, mode: allowed.includes(override) ? override : def.mode, overridden: allowed.includes(override) };
}

function markUsed(key) {
  if (used.has(key)) return;
  used.add(key);
  clearTimeout(reportTimer);
  reportTimer = setTimeout(reportDeps, 50);
}

function reportDeps() {
  const deps = Object.keys(registry.defs).map((key) => {
    const r = resolve(key);
    return {
      key,
      name: r.def.name,
      kind: r.def.kind,
      file: r.def.file,
      reason: r.def.reason,
      fixtureFile: r.def.fixtureFile,
      defaultMode: r.def.mode,
      mode: r.mode,
      overridden: r.overridden,
      used: used.has(key),
    };
  });
  post({ type: 'deps', deps });
}

/** Stable value per key (and args) so effects depending on it don't loop. */
function once(cacheKey, make) {
  if (!cache.has(cacheKey)) {
    let value;
    try {
      value = make();
    } catch (err) {
      console.error('[fixturist] generating data for', cacheKey, 'failed', err);
      value = undefined;
    }
    cache.set(cacheKey, value);
  }
  return cache.get(cacheKey);
}

function argsKey(args) {
  try {
    return JSON.stringify(args);
  } catch {
    return String(args.length);
  }
}

const stubStyle = {
  border: '1px dashed #9ca3af',
  borderRadius: 6,
  padding: '6px 8px',
  margin: '4px 0',
  font: '12px/1.4 ui-monospace, Menlo, monospace',
  color: '#4b5563',
  background: 'repeating-linear-gradient(135deg, rgba(156,163,175,.08) 0 6px, transparent 6px 12px)',
};

function Stub({ def, props }) {
  const keys = Object.keys(props).filter((k) => k !== 'children');
  return createElement(
    'div',
    { style: stubStyle, 'data-fixturist-stub': def.name, title: def.file },
    createElement('strong', null, `<${def.name}>`),
    ` stub${def.reason ? ` · ${def.reason}` : ''}`,
    keys.length ? createElement('div', { style: { opacity: 0.75 } }, `props: ${keys.join(', ')}`) : null,
    props.children != null ? createElement('div', { style: { marginTop: 6 } }, props.children) : null,
  );
}

/** Fills required props the parent left undefined from the child's fixtures. */
function fillRequired(key, def, props) {
  const required = def.required || [];
  if (!def.props || !required.some((k) => props[k] === undefined)) return props;
  const fixture = once(`props:${key}`, def.props) || {};
  const out = { ...props };
  for (const k of required) if (out[k] === undefined && fixture[k] !== undefined) out[k] = fixture[k];
  return out;
}

const NO_COPY = new Set(['$$typeof', 'render', 'type', 'compare', 'displayName', 'defaultProps', 'propTypes', 'contextTypes', 'length', 'name', 'prototype']);

/**
 * Wraps a project component or hook. `getReal` returns the real export: it is read
 * lazily, at render/call time, because import cycles can evaluate this proxy before
 * the real module has initialised its exports.
 */
export function __dep(key, kind, getReal) {
  const real = () => getReal();

  if (kind === 'hook') {
    const hook = function (...args) {
      markUsed(key);
      const r = resolve(key);
      if (r && r.mode === 'mock') {
        const impl = registry.mocks[key] || r.def.mock;
        if (impl) return once(`mock:${key}:${argsKey(args)}`, () => impl(...args));
      }
      return real().apply(this, args);
    };
    Object.defineProperty(hook, 'name', { value: key.split('#')[1] });
    return hook;
  }

  const Wrapped = forwardRef(function FixturistDep(props, ref) {
    markUsed(key);
    const r = resolve(key);
    const mode = r ? r.mode : 'real';
    if (mode === 'stub') return createElement(Stub, { def: r.def, props });
    const p = mode === 'fixture' ? fillRequired(key, r.def, props) : props;
    return createElement(real(), ref ? { ...p, ref } : p);
  });
  Wrapped.displayName = key.split('#')[1] === 'default' ? key.split('/').pop().split('.')[0] : key.split('#')[1];
  // Static members (Card.Header, defaultProps…) are read from the real component on demand.
  return new Proxy(Wrapped, {
    get(target, prop, receiver) {
      if (prop in target || NO_COPY.has(prop)) return Reflect.get(target, prop, receiver);
      const r = real();
      return r == null ? undefined : r[prop];
    },
  });
}

export function mount({ component, fixtures, name, Providers }) {
  const el = document.getElementById('fixturist-root');
  const root = createRoot(el);
  const variants = (fixtures && fixtures.variants) || { default: {} };
  const names = Object.keys(variants);

  if (typeof component !== 'function' && (typeof component !== 'object' || component === null)) {
    root.render(errorView(`"${name}" is not exported as a component`, `Got: ${String(component)}`));
    post({ type: 'error', message: `"${name}" is not exported as a component` });
    return;
  }

  const current = () => {
    const h = decodeURIComponent(location.hash.slice(1));
    return names.includes(h) ? h : names[0];
  };

  // Props set in the panel's Props tab, applied over the selected variant.
  let overrides = {};
  let compiled = {};
  let propsRequest = 0;
  const callbacks = new Map();
  const logged = (name) => {
    if (!callbacks.has(name)) callbacks.set(name, (...args) => report(name, args));
    return callbacks.get(name);
  };
  const noop = () => {};

  const withOverrides = (base) => {
    const props = { ...base };
    for (const [key, o] of Object.entries(overrides)) {
      switch (o && o.kind) {
        case 'omit':
          delete props[key];
          break;
        case 'value':
          props[key] = o.value;
          break;
        case 'action':
          props[key] = logged(key);
          break;
        case 'noop':
          props[key] = noop;
          break;
        case 'code':
        case 'import':
          if (key in compiled) props[key] = compiled[key];
          break;
      }
    }
    return props;
  };

  /** Loads the compiled module for typed-code / codebase props; each prop fails on its own. */
  async function setProps(next, modulePath) {
    const request = ++propsRequest;
    const values = {};
    if (modulePath) {
      let mod;
      try {
        mod = await import(/* @vite-ignore */ modulePath);
      } catch (err) {
        post({ type: 'propError', prop: '*', message: String((err && err.message) || err) });
      }
      for (const [key, get] of Object.entries((mod && mod.default) || {})) {
        try {
          values[key] = await get();
          post({ type: 'propError', prop: key, message: null });
        } catch (err) {
          post({ type: 'propError', prop: key, message: String((err && err.message) || err) });
        }
      }
    }
    if (request !== propsRequest) return; // a newer change arrived while loading
    overrides = next || {};
    compiled = values;
    render();
  }

  const render = () => {
    const variant = current();
    const base = variants[variant] || {};
    const el = createElement(component, withOverrides(base));
    root.render(createElement(ErrorBoundary, { resetKey: variant + ':' + propsRequest }, Providers ? createElement(Providers, null, el) : el));
    post({ type: 'rendered', variant });
    // The variant's own values, shown as "Fixture value" in the Props tab.
    post({ type: 'props', variant, values: safe(base) });
  };

  window.addEventListener('hashchange', render);
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.source !== 'fixturist-host') return;
    if (d.type === 'setVariant') location.hash = encodeURIComponent(d.name);
    if (d.type === 'setBackground') document.body.dataset.bg = d.value;
    if (d.type === 'getDeps') reportDeps();
    if (d.type === 'setProps') void setProps(d.overrides, d.module);
  });

  const bg = new URLSearchParams(location.search).get('bg');
  if (bg) document.body.dataset.bg = bg;

  post({ type: 'ready', component: name, variants: names, variant: current() });
  render();
}
