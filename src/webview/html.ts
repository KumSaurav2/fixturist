import { randomBytes } from 'node:crypto';

/** Webview markup for a preview panel. Kept free of the vscode API so it can be tested in a browser. */
export function panelHtml(cspSource: string, name: string, src: string, origin: string): string {
  const nonce = randomBytes(16).toString('base64');
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; frame-src ${origin} http://localhost:* http://127.0.0.1:*; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; font: var(--vscode-font-size) var(--vscode-font-family);
    color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  body.dragging, body.dragging * { user-select: none; }
  body.dragging iframe { pointer-events: none; }
  header { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px 8px;
    border-bottom: 1px solid var(--vscode-panel-border); }
  header .name { font-weight: 600; margin-right: 4px; white-space: nowrap; }
  select, button, input, textarea { font: inherit; color: var(--vscode-foreground); }
  select { background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border);
    color: var(--vscode-dropdown-foreground); padding: 2px 4px; border-radius: 2px; max-width: 260px; }
  input, textarea { background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 2px; padding: 2px 4px; }
  input:focus, textarea:focus, select:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  button { background: transparent; border: 1px solid transparent; padding: 2px 6px; border-radius: 3px; cursor: pointer; }
  button:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }
  button:disabled { opacity: .5; cursor: default; }
  button[aria-pressed="true"] { border-color: var(--vscode-focusBorder); background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground)); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
  .group { display: inline-flex; gap: 2px; align-items: center; padding-left: 6px; border-left: 1px solid var(--vscode-panel-border); }
  .spacer { flex: 1; }

  /* Viewport size, like the browser devtools' responsive mode. */
  #dims input { width: 58px; text-align: center; font-variant-numeric: tabular-nums; -moz-appearance: textfield; }
  #dims input::-webkit-inner-spin-button { display: none; }
  #dims input.auto { color: var(--vscode-descriptionForeground); }
  #dims .x { color: var(--vscode-descriptionForeground); }

  #error { display: none; padding: 6px 10px; background: var(--vscode-inputValidation-errorBackground);
    border-bottom: 1px solid var(--vscode-inputValidation-errorBorder); color: var(--vscode-errorForeground);
    white-space: pre-wrap; font-family: var(--vscode-editor-font-family); font-size: 12px; max-height: 30%; overflow: auto; }
  main { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; align-items: safe center;
    padding: 14px 22px 22px 14px; background: var(--vscode-sideBar-background, var(--vscode-editor-background)); }
  #wrap { position: relative; flex: 1 1 auto; align-self: stretch; min-width: 0; min-height: 0; }
  #wrap.fixed-w { align-self: auto; flex-shrink: 0; }
  #wrap.fixed-h { flex: 0 0 auto; }
  iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; border-radius: 2px;
    box-shadow: 0 0 0 1px var(--vscode-panel-border); }
  .handle { position: absolute; display: flex; align-items: center; justify-content: center; opacity: .55; }
  .handle:hover, body.dragging .handle.active { opacity: 1; }
  .handle::after { content: ''; background: var(--vscode-descriptionForeground, #8b8b8b); border-radius: 2px; }
  .handle.r { top: 0; bottom: 0; right: -14px; width: 12px; cursor: ew-resize; }
  .handle.r::after { width: 3px; height: 28px; }
  .handle.b { left: 0; right: 0; bottom: -14px; height: 12px; cursor: ns-resize; }
  .handle.b::after { width: 28px; height: 3px; }
  .handle.rb { right: -14px; bottom: -14px; width: 12px; height: 12px; cursor: nwse-resize; }
  .handle.rb::after { width: 6px; height: 6px; border-radius: 1px; }

  /* Bottom panel: Props / Actions / Dependencies. */
  #split { height: 5px; margin-top: -2px; cursor: ns-resize; position: relative; z-index: 1; }
  #split:hover, body.dragging #split.active { background: var(--vscode-sash-hoverBorder, var(--vscode-focusBorder)); }
  #panel { display: flex; flex-direction: column; border-top: 1px solid var(--vscode-panel-border); min-height: 0; }
  #panel.collapsed { height: auto !important; }
  #panel.collapsed .pane { display: none !important; }
  #panel .bar { display: flex; align-items: center; gap: 6px; padding: 3px 8px; font-size: 11px; flex: none; }
  .tab { text-transform: uppercase; letter-spacing: .04em; font-size: 11px; color: var(--vscode-descriptionForeground); border-radius: 0; }
  .tab[aria-selected="true"] { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); }
  .pane { display: none; overflow: auto; flex: 1; min-height: 0; padding: 0 8px 6px; font-size: 12px; }
  #panel[data-tab="props"] #props, #panel[data-tab="actions"] #log, #panel[data-tab="deps"] #deps { display: block; }
  .tool { display: none; }
  #panel[data-tab="props"] .tool.props, #panel[data-tab="actions"] .tool.actions { display: inline-block; }

  table { width: 100%; border-collapse: collapse; }
  td { padding: 3px 8px 3px 0; border-bottom: 1px solid var(--vscode-panel-border); vertical-align: middle; }
  .muted { color: var(--vscode-descriptionForeground); }
  .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 0; }
  a { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .hint { color: var(--vscode-descriptionForeground); padding: 4px 0; }
  .empty { color: var(--vscode-descriptionForeground); padding: 4px 0; }
  .badge { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border-radius: 8px; padding: 0 6px; font-size: 10px; }

  table.props td.pname { white-space: nowrap; font-family: var(--vscode-editor-font-family); width: 1%; padding-left: 6px; border-left: 2px solid transparent; }
  table.props tr.changed td.pname { border-left-color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--vscode-focusBorder)); }
  table.props td.pname .req { color: var(--vscode-errorForeground); }
  table.props td.choice { width: 1%; white-space: nowrap; }
  table.props td.choice select { width: 230px; max-width: 230px; }
  table.props td.edit { width: 30%; }
  table.props td.edit input { width: 100%; }
  table.props td.ptype { font-family: var(--vscode-editor-font-family); font-size: 11px; }
  table.props tr.coderow td { border-bottom: 1px solid var(--vscode-panel-border); padding: 0 8px 6px 8px; }
  table.props textarea { width: 100%; min-height: 64px; resize: vertical; font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size, 12px); tab-size: 2; }
  .coderow .row { display: flex; gap: 8px; align-items: center; margin-top: 3px; }
  .perr { color: var(--vscode-errorForeground); white-space: pre-wrap; font-family: var(--vscode-editor-font-family); }
  .pick { font-family: var(--vscode-editor-font-family); }

  #log { list-style: none; margin: 0; font-family: var(--vscode-editor-font-family); }
  #log li { padding: 2px 0; border-bottom: 1px solid var(--vscode-panel-border); display: flex; gap: 8px; }
  #log li .t { color: var(--vscode-descriptionForeground); }
  #log li .n { color: var(--vscode-symbolIcon-functionForeground, var(--vscode-foreground)); font-weight: 600; }
  #log li .a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  table.deps td { white-space: nowrap; }
  table.deps tr.unused { opacity: .55; }
  table.deps .kind { font-size: 10px; padding: 0 4px; border-radius: 3px; border: 1px solid var(--vscode-panel-border); color: var(--vscode-descriptionForeground); }
  table.deps .changed { color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--vscode-foreground)); }
  table.deps td.muted { overflow: hidden; text-overflow: ellipsis; max-width: 260px; }
</style>
</head>
<body>
  <header>
    <span class="name">${esc(name)}</span>
    <select id="variant" title="Fixture variant"><option>loading…</option></select>
    <span class="group" id="dims" title="Viewport size in CSS pixels. Type a size, drag the handles around the preview, or leave a box empty to fill the panel.">
      <input id="w" type="number" min="1" aria-label="Viewport width" />
      <span class="x">×</span>
      <input id="h" type="number" min="1" aria-label="Viewport height" />
      <button id="rotate" title="Swap width and height">⇄</button>
      <button id="fit" title="Fill the panel">⤢</button>
    </span>
    <span class="group" id="bgs" title="Background">
      <button data-bg="light" aria-pressed="true">Light</button>
      <button data-bg="dark">Dark</button>
      <button data-bg="checker">Grid</button>
    </span>
    <span class="spacer"></span>
    <button id="reload" title="Reload preview">↻</button>
    <button id="fixture" title="Open the fixture file">Edit fixtures</button>
    <button id="regen" title="Regenerate fixtures from prop types (overwrites)">Regenerate</button>
    <button id="browser" title="Open in external browser">↗</button>
  </header>
  <div id="error"></div>
  <main id="viewport">
    <div id="wrap">
      <iframe id="frame" src="${esc(src)}" title="${esc(name)} preview"></iframe>
      <div class="handle r" data-drag="r" title="Drag to resize"></div>
      <div class="handle b" data-drag="b" title="Drag to resize"></div>
      <div class="handle rb" data-drag="rb" title="Drag to resize"></div>
    </div>
  </main>
  <div id="split" title="Drag to resize"></div>
  <section id="panel">
    <div class="bar">
      <button class="tab" data-tab="props" title="Change the props passed to the component">Props <span class="badge" id="propCount">0</span></button>
      <button class="tab" data-tab="actions" title="Callback props fired by the component">Actions <span class="badge" id="count">0</span></button>
      <button class="tab" data-tab="deps" title="Components and hooks this component uses">Dependencies <span class="badge" id="depCount">0</span></button>
      <span class="spacer"></span>
      <button class="tool props" id="resetProps" title="Use the variant's values for every prop">Reset</button>
      <button class="tool props" id="saveVariant" title="Save these props as a new variant in the fixture file">Save as variant…</button>
      <button class="tool actions" id="clear">Clear</button>
      <button id="collapse" title="Show/hide panel">▾</button>
    </div>
    <div class="pane" id="props"><div class="hint">Loading props…</div></div>
    <ol class="pane" id="log"><li class="empty">Interact with the component — callback props show up here.</li></ol>
    <div class="pane" id="deps"><div class="hint">No project components or hooks imported.</div></div>
  </section>
<script nonce="${nonce}">
(() => {
  const vscode = acquireVsCodeApi();
  const ORIGIN = ${JSON.stringify(origin)};
  const BASE = ${JSON.stringify(src)};
  const state = Object.assign(
    { variant: null, width: null, height: null, bg: 'light', tab: 'props', panelHeight: 240, props: {} },
    vscode.getState() || {},
  );
  if (typeof state.width === 'string') state.width = Number(state.width) || null; // v0.3 stored preset widths as strings
  const $ = (id) => document.getElementById(id);
  const frame = $('frame'), select = $('variant'), log = $('log'), errorBox = $('error'), wrap = $('wrap');
  let count = 0, lastError = '';

  const save = () => vscode.setState(state);
  const toFrame = (msg) => frame.contentWindow && frame.contentWindow.postMessage({ source: 'fixturist-host', ...msg }, ORIGIN);
  const frameUrl = () => BASE + '?bg=' + encodeURIComponent(state.bg) + (state.variant ? '#' + encodeURIComponent(state.variant) : '');
  // A unique query forces a real navigation; re-setting the same src (even via about:blank) can be a no-op.
  const reload = () => { hideError(); frame.src = frameUrl().replace('?', '?r=' + Date.now() + '&'); };

  function el(tag, attrs, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
    for (const c of children) if (c != null) n.append(c);
    return n;
  }
  function pressed(groupId, attr, value) {
    for (const b of $(groupId).querySelectorAll('button[data-' + attr + ']')) b.setAttribute('aria-pressed', String(b.dataset[attr] === value));
  }
  function hideError() { errorBox.style.display = 'none'; lastError = ''; }
  function showError(msg) {
    const text = msg.message + (msg.componentStack ? '\\n' + msg.componentStack.trim() : '');
    if (text === lastError) return;        // React re-reports caught render errors; show once.
    lastError = text;
    errorBox.textContent = text;
    errorBox.style.display = 'block';
  }

  // ---------------------------------------------------------------------------
  // Viewport: any width × height. Empty box = fill the panel in that direction.

  const MIN_W = 120, MIN_H = 80, MAX = 10000;
  const wIn = $('w'), hIn = $('h');
  function applySize() {
    wrap.classList.toggle('fixed-w', state.width != null);
    wrap.classList.toggle('fixed-h', state.height != null);
    wrap.style.width = state.width != null ? state.width + 'px' : '';
    wrap.style.height = state.height != null ? state.height + 'px' : '';
    showSize();
  }
  function showSize() {
    const r = wrap.getBoundingClientRect();
    for (const [input, fixed, actual] of [[wIn, state.width, r.width], [hIn, state.height, r.height]]) {
      if (document.activeElement !== input) input.value = String(Math.round(fixed != null ? fixed : actual));
      input.classList.toggle('auto', fixed == null);
      input.title = fixed == null ? 'Fills the panel — type a size to fix it' : 'Fixed — clear to fill the panel';
    }
  }
  new ResizeObserver(showSize).observe(wrap);
  function setDim(which, raw) {
    const n = Math.round(Number(raw));
    state[which] = raw === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(MAX, Math.max(which === 'width' ? MIN_W : MIN_H, n));
    save(); applySize();
  }
  for (const [input, which] of [[wIn, 'width'], [hIn, 'height']]) {
    input.addEventListener('change', () => setDim(which, input.value.trim()));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { input.blur(); return; }
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
      setDim(which, String((Number(input.value) || 0) + step));
      input.value = String(state[which]);
    });
    input.addEventListener('blur', showSize);
  }
  $('fit').addEventListener('click', () => { state.width = null; state.height = null; save(); applySize(); });
  $('rotate').addEventListener('click', () => {
    const r = wrap.getBoundingClientRect();
    const w = state.width != null ? state.width : Math.round(r.width), h = state.height != null ? state.height : Math.round(r.height);
    state.width = h; state.height = w; save(); applySize();
  });

  /** Drags a handle; calls move(dx, dy) with the distance from where the drag started. */
  function drag(handle, e, move) {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    handle.classList.add('active');
    const x0 = e.clientX, y0 = e.clientY;
    const onMove = (ev) => move(ev.clientX - x0, ev.clientY - y0);
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      document.body.classList.remove('dragging');
      handle.classList.remove('active');
      save();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp, { once: true });
    handle.addEventListener('pointercancel', onUp, { once: true });
  }
  for (const handle of document.querySelectorAll('.handle')) {
    handle.addEventListener('pointerdown', (e) => {
      const r = wrap.getBoundingClientRect();
      const mode = handle.dataset.drag;
      // The preview is centred, so the right edge moves half as far as the width changes.
      drag(handle, e, (dx, dy) => {
        if (mode.includes('r')) state.width = Math.min(MAX, Math.max(MIN_W, Math.round(r.width + dx * 2)));
        if (mode.includes('b')) state.height = Math.min(MAX, Math.max(MIN_H, Math.round(r.height + dy)));
        applySize();
      });
    });
    // Double-click a handle: back to filling the panel in that direction.
    handle.addEventListener('dblclick', () => {
      if (handle.dataset.drag.includes('r')) state.width = null;
      if (handle.dataset.drag.includes('b')) state.height = null;
      save(); applySize();
    });
  }
  const panel = $('panel');
  function applyPanelHeight() { panel.style.height = state.panelHeight + 'px'; }
  $('split').addEventListener('pointerdown', (e) => {
    const h0 = panel.getBoundingClientRect().height;
    panel.classList.remove('collapsed');
    drag($('split'), e, (_dx, dy) => {
      state.panelHeight = Math.max(80, Math.min(window.innerHeight - 120, Math.round(h0 - dy)));
      applyPanelHeight();
    });
  });

  // ---------------------------------------------------------------------------
  // Actions

  function addAction(msg) {
    if (count === 0) log.innerHTML = '';
    count++;
    $('count').textContent = String(count);
    const t = new Date(msg.time).toLocaleTimeString();
    const args = (msg.args || []).map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(', ');
    const li = el('li', { title: args }, el('span', { class: 't' }, t), el('span', { class: 'n' }, msg.name), el('span', { class: 'a' }, '(' + args + ')'));
    log.prepend(li);
  }

  // ---------------------------------------------------------------------------
  // Props: each prop is the variant's value unless changed here. Changes apply on top of
  // whichever variant is selected, and survive switching variants and reloads.

  let schema = null;          // PropSchema[] from the extension
  let fixtureValues = {};     // the selected variant's values, from the preview
  const propErrors = {};      // prop -> message (compile or runtime)
  const fixtureLabels = {};   // prop -> <option> showing the variant's value
  let compileSeq = 0;

  const KIND_CODE = {
    function: '(...args) => {\\n  console.log(...args);\\n}',
    component: '(props) => <div {...props}>Custom component</div>',
    node: '<strong>Custom content</strong>',
    element: '<strong>Custom content</strong>',
  };
  const preview = (v) => {
    if (v === undefined) return 'not set';
    if (typeof v === 'string' && /^\\[function/.test(v)) return 'ƒ';
    let s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v);
    if (s === undefined) s = String(v);
    return s.length > 34 ? s.slice(0, 33) + '…' : s;
  };
  const fixtureLabel = (p) => 'Variant value: ' + preview(fixtureValues[p.name]);

  function optionsFor(p) {
    const o = [['fixture', fixtureLabel(p)]];
    if (p.optional) o.push(['omit', 'Not passed']);
    if (p.nullable) o.push(['null', 'null']);
    switch (p.kind) {
      case 'literal': for (const v of p.options || []) o.push(['lit:' + JSON.stringify(v), typeof v === 'string' ? v : String(v)]); break;
      case 'boolean': o.push(['lit:true', 'true'], ['lit:false', 'false']); break;
      case 'string': o.push(['text', 'Text…'], ['lit:""', 'Empty string']); break;
      case 'number': o.push(['num', 'Number…'], ['lit:0', '0']); break;
      case 'function': o.push(['action', 'Log to Actions'], ['noop', 'Do nothing  () => {}']); break;
      case 'node': o.push(['text', 'Text…']); break;
    }
    if (p.kind === 'function') o.push(['import', 'Function from codebase…']);
    if (p.kind === 'component' || p.kind === 'node' || p.kind === 'element') o.push(['import', 'Component from codebase…']);
    o.push(['code', 'Code…']);
    return o;
  }

  const useAs = (p, choice) =>
    p.kind === 'function' ? 'function' : choice === 'import' && (p.kind === 'node' || p.kind === 'element') ? 'element' : 'value';

  function toOverride(p, s) {
    if (!s) return undefined;
    switch (s.choice) {
      case 'fixture': return undefined;
      case 'omit': return { kind: 'omit' };
      case 'null': return { kind: 'value', value: null };
      case 'text': return { kind: 'value', value: s.text || '' };
      case 'num': { const n = Number(s.text); return s.text !== '' && s.text != null && Number.isFinite(n) ? { kind: 'value', value: n } : undefined; }
      case 'action': case 'noop': return { kind: s.choice };
      case 'code': return s.applied != null ? { kind: 'code', code: s.applied, as: useAs(p, 'code') } : undefined;
      case 'import': return s.pick ? { kind: 'import', file: s.pick.file, exportName: s.pick.exportName, as: useAs(p, 'import') } : undefined;
    }
    if (s.choice && s.choice.startsWith('lit:')) return { kind: 'value', value: JSON.parse(s.choice.slice(4)) };
    return undefined;
  }

  function currentOverrides() {
    const out = {};
    for (const p of schema || []) {
      const o = toOverride(p, state.props[p.name]);
      if (o) out[p.name] = o;
    }
    return out;
  }

  /** Sends the props to the preview; typed code and codebase picks are compiled by the extension first. */
  function pushProps() {
    if (!schema) return;
    const overrides = currentOverrides();
    const n = Object.keys(overrides).length;
    $('propCount').textContent = String(n);
    $('saveVariant').disabled = n === 0;
    $('resetProps').disabled = Object.keys(state.props).length === 0;
    for (const p of schema) {
      const row = document.querySelector('tr[data-prop="' + CSS.escape(p.name) + '"]');
      if (row) row.classList.toggle('changed', !!overrides[p.name]);
    }
    const seq = ++compileSeq;
    if (Object.values(overrides).some((o) => o.kind === 'code' || o.kind === 'import')) {
      vscode.postMessage({ type: 'compileProps', seq, overrides });
    } else {
      for (const k of Object.keys(propErrors)) delete propErrors[k];
      showPropErrors();
      toFrame({ type: 'setProps', overrides, module: null });
    }
  }
  let pushTimer = 0;
  const pushSoon = () => { clearTimeout(pushTimer); pushTimer = setTimeout(pushProps, 200); };

  function showPropErrors() {
    for (const node of document.querySelectorAll('[data-perr]')) {
      const msg = propErrors[node.dataset.perr];
      node.textContent = msg || '';
      node.style.display = msg ? '' : 'none';
    }
  }

  function setChoice(p, choice) {
    const prev = state.props[p.name] || {};
    if (choice === 'fixture') { delete state.props[p.name]; save(); renderProps(); pushProps(); return; }
    const next = { ...prev, choice };
    const fv = fixtureValues[p.name];
    if ((choice === 'text' || choice === 'num') && next.text == null) next.text = typeof fv === 'string' && choice === 'text' ? fv : typeof fv === 'number' ? String(fv) : '';
    if (choice === 'code' && next.code == null) {
      next.code = KIND_CODE[p.kind] || (fv !== undefined && !/^\\[function/.test(String(fv)) ? JSON.stringify(fv, null, 2) : p.kind === 'string' ? '""' : '{}');
    }
    state.props[p.name] = next;
    save();
    if (choice === 'import' && !next.pick) { vscode.postMessage({ type: 'pickExport', prop: p.name, kind: p.kind }); }
    renderProps();
    const focus = document.querySelector('[data-focus="' + CSS.escape(p.name) + '"]');
    if (focus) focus.focus();
    pushProps();
  }

  function renderProps() {
    const box = $('props');
    box.innerHTML = '';
    if (!schema) { box.append(el('div', { class: 'hint' }, 'Loading props…')); return; }
    if (schema.length === 0) { box.append(el('div', { class: 'hint' }, 'This component takes no props.')); return; }
    box.append(el('div', { class: 'perr', 'data-perr': '*', style: 'display:none' }));
    const table = el('table', { class: 'props' });
    for (const p of schema) {
      const s = state.props[p.name] || { choice: 'fixture' };
      const sel = el('select', { title: 'Value passed as ' + p.name });
      for (const [value, label] of optionsFor(p)) {
        const o = el('option', { value }, label);
        if (value === s.choice) o.selected = true;
        if (value === 'fixture') fixtureLabels[p.name] = o;
        sel.append(o);
      }
      sel.addEventListener('change', () => setChoice(p, sel.value));

      let editor = null;
      if (s.choice === 'text' || s.choice === 'num') {
        editor = el('input', { type: s.choice === 'num' ? 'number' : 'text', 'data-focus': p.name, placeholder: s.choice === 'num' ? '0' : 'Text' });
        editor.value = s.text || '';
        editor.addEventListener('input', () => { state.props[p.name] = { ...state.props[p.name], text: editor.value }; save(); pushSoon(); });
      } else if (s.choice === 'import') {
        const change = el('a', { title: 'Pick another export' }, s.pick ? 'change' : 'pick…');
        change.addEventListener('click', () => vscode.postMessage({ type: 'pickExport', prop: p.name, kind: p.kind }));
        editor = el('span', {}, s.pick ? el('span', { class: 'pick', title: s.pick.file }, s.pick.name + ' ') : null, s.pick ? el('span', { class: 'muted' }, s.pick.rel + '  ') : null, change);
      }
      const name = el('td', { class: 'pname', title: p.optional ? 'Optional' : 'Required' }, p.name, p.optional ? el('span', { class: 'muted' }, '?') : el('span', { class: 'req' }, ''));
      const row = el('tr', { 'data-prop': p.name },
        name,
        el('td', { class: 'choice' }, sel),
        el('td', { class: 'edit' }, editor),
        el('td', { class: 'ptype muted ellipsis', title: p.type }, p.type));
      table.append(row);

      if (s.choice === 'code') {
        const ta = el('textarea', { spellcheck: 'false', 'data-focus': p.name, rows: String(Math.min(10, Math.max(3, (s.code || '').split('\\n').length + 1))) });
        ta.value = s.code || '';
        const apply = el('button', { class: 'primary', title: 'Apply (Ctrl/Cmd+Enter)' }, 'Apply');
        const dirty = () => apply.disabled = (state.props[p.name] || {}).applied === ta.value;
        const doApply = () => { state.props[p.name] = { ...state.props[p.name], code: ta.value, applied: ta.value }; save(); dirty(); pushProps(); };
        ta.addEventListener('input', () => { state.props[p.name] = { ...state.props[p.name], code: ta.value }; save(); dirty(); });
        ta.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doApply(); }
          if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '  '); }
        });
        apply.addEventListener('click', doApply);
        dirty();
        const help = p.kind === 'function' ? 'A function, e.g. (id) => console.log(id). Calls still show in Actions.'
          : p.kind === 'component' ? 'A component, e.g. (props) => <b>{props.label}</b>.'
          : 'Any TSX expression, e.g. <b>Hi</b>, [1, 2], { id: 1 }.';
        table.append(el('tr', { class: 'coderow', 'data-prop-code': p.name }, el('td', { colspan: '4' }, ta,
          el('div', { class: 'row' }, apply, el('span', { class: 'muted' }, help + ' import lines may go first; relative paths resolve from the component\\u2019s folder.')))));
      }
      table.append(el('tr', { class: 'errrow' }, el('td', { colspan: '4', class: 'perr', 'data-perr': p.name, style: 'display:none' })));
    }
    box.append(table);
    showPropErrors();
    const overrides = currentOverrides();
    for (const p of schema) {
      const row = table.querySelector('tr[data-prop="' + CSS.escape(p.name) + '"]');
      if (row) row.classList.toggle('changed', !!overrides[p.name]);
    }
  }

  function updateFixtureLabels() {
    for (const p of schema || []) if (fixtureLabels[p.name]) fixtureLabels[p.name].textContent = fixtureLabel(p);
  }

  $('resetProps').addEventListener('click', () => { state.props = {}; save(); renderProps(); pushProps(); });
  $('saveVariant').addEventListener('click', () => vscode.postMessage({ type: 'saveVariant', baseVariant: state.variant, overrides: currentOverrides() }));

  // ---------------------------------------------------------------------------
  // Dependencies

  const MODES = {
    component: [['fixture', 'Fixture'], ['real', 'Real'], ['stub', 'Stub']],
    hook: [['real', 'Real'], ['mock', 'Mock']],
  };
  const MODE_HELP = {
    fixture: 'Real component; required props the parent leaves undefined come from its fixtures',
    real: 'Real component/hook, untouched',
    stub: 'Placeholder box instead of the component',
    mock: 'Hook returns fixture data instead of running',
  };
  function renderDeps(deps) {
    $('depCount').textContent = String(deps.length);
    const box = $('deps');
    box.innerHTML = '';
    if (deps.length === 0) { box.append(el('div', { class: 'hint' }, 'No project components or hooks imported.')); return; }
    box.append(el('div', { class: 'hint' }, 'Choices are saved to the fixture file\\u2019s deps. Dimmed rows were not used by this variant.'));
    const order = (d) => (d.used ? 0 : 2) + (d.kind === 'hook' ? 0 : 1);
    const sorted = [...deps].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
    const table = el('table', { class: 'deps' });
    for (const d of sorted) {
      const sel = el('select', { title: MODE_HELP[d.mode] });
      for (const [value, label] of MODES[d.kind]) {
        const o = el('option', { value, title: MODE_HELP[value] }, label + (value === d.defaultMode ? ' (default)' : ''));
        if (value === d.mode) o.selected = true;
        sel.append(o);
      }
      sel.addEventListener('change', () => { sel.disabled = true; vscode.postMessage({ type: 'setDep', key: d.key, mode: sel.value }); });
      const link = el('a', { title: 'Open ' + d.file }, d.name);
      link.addEventListener('click', () => vscode.postMessage({ type: 'openDep', file: d.file }));
      const notes = [d.reason, d.kind === 'component' && d.mode === 'fixture' ? (d.fixtureFile ? 'props from ' + d.fixtureFile.split('/').pop() : 'props generated') : null].filter(Boolean).join(' \\u00b7 ');
      table.append(el('tr', { class: d.used ? '' : 'unused' },
        el('td', {}, el('span', { class: 'kind' }, d.kind === 'hook' ? 'hook' : 'comp')),
        el('td', { class: d.overridden ? 'changed' : '' }, link),
        el('td', {}, sel),
        el('td', { class: 'muted', title: notes }, notes),
        el('td', { class: 'muted', title: d.file }, d.file)));
    }
    box.append(table);
  }

  function selectTab(tab) {
    state.tab = tab; save();
    panel.dataset.tab = tab;
    for (const b of document.querySelectorAll('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  }

  // ---------------------------------------------------------------------------
  // Messages

  window.addEventListener('message', (e) => {
    const msg = e.data;
    // Messages from the extension host come from the webview's own origin, never the preview's.
    if (e.origin !== ORIGIN) {
      switch (msg && msg.type) {
        case 'reload': return reload();
        case 'schema':
          schema = msg.props || [];
          if (msg.error) propErrors['*'] = msg.error;
          renderProps();
          pushProps();
          return;
        case 'compiledProps':
          if (msg.seq !== compileSeq) return;  // superseded by a newer change
          for (const k of Object.keys(propErrors)) delete propErrors[k];
          Object.assign(propErrors, msg.errors || {});
          if (msg.error) propErrors['*'] = msg.error;
          showPropErrors();
          toFrame({ type: 'setProps', overrides: currentOverrides(), module: msg.module || null });
          return;
        case 'picked': {
          const s = state.props[msg.prop];
          if (!s) return;
          if (msg.pick) s.pick = msg.pick;
          else if (!s.pick) delete state.props[msg.prop];  // cancelled the first pick
          save(); renderProps(); pushProps();
          return;
        }
        case 'savedVariant':
          state.variant = msg.name;
          state.props = {};
          save();
          renderProps();
          return;  // the fixture file changed, so the preview reloads on its own
      }
      return;
    }
    if (!msg || msg.source !== 'fixturist') return;
    switch (msg.type) {
      case 'ready': {
        select.innerHTML = '';
        for (const v of msg.variants) select.append(el('option', { value: v }, v));
        if (state.variant && msg.variants.includes(state.variant)) { select.value = state.variant; if (msg.variant !== state.variant) toFrame({ type: 'setVariant', name: state.variant }); }
        else { state.variant = msg.variant; select.value = msg.variant; save(); }
        toFrame({ type: 'setBackground', value: state.bg });
        // Fresh page (first load, file change, reload): re-read the props and re-send the changes.
        vscode.postMessage({ type: 'getSchema' });
        break;
      }
      case 'rendered': hideError(); break;
      case 'action': addAction(msg); break;
      case 'error': showError(msg); break;
      case 'deps': renderDeps(msg.deps || []); break;
      case 'props': fixtureValues = msg.values || {}; updateFixtureLabels(); break;
      case 'propError':
        if (msg.message) propErrors[msg.prop] = msg.message; else delete propErrors[msg.prop];
        showPropErrors();
        break;
    }
  });

  select.addEventListener('change', () => { state.variant = select.value; save(); hideError(); toFrame({ type: 'setVariant', name: state.variant }); });
  $('bgs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; state.bg = b.dataset.bg; save(); pressed('bgs', 'bg', state.bg); toFrame({ type: 'setBackground', value: state.bg }); });
  $('reload').addEventListener('click', reload);
  $('fixture').addEventListener('click', () => vscode.postMessage({ type: 'openFixture' }));
  $('regen').addEventListener('click', () => vscode.postMessage({ type: 'regenerate' }));
  $('browser').addEventListener('click', () => vscode.postMessage({ type: 'openInBrowser' }));
  $('clear').addEventListener('click', () => { count = 0; $('count').textContent = '0'; log.innerHTML = '<li class="empty">Cleared.</li>'; });
  $('collapse').addEventListener('click', () => panel.classList.toggle('collapsed'));
  for (const b of document.querySelectorAll('.tab')) b.addEventListener('click', () => { panel.classList.remove('collapsed'); selectTab(b.dataset.tab); });

  selectTab(['props', 'actions', 'deps'].includes(state.tab) ? state.tab : 'props');
  applyPanelHeight();
  applySize();
  renderProps();
  pressed('bgs', 'bg', state.bg);
  if (state.variant || state.bg !== 'light') frame.src = frameUrl();
})();
</script>
</body>
</html>`;
}
