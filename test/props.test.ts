import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { findComponent } from '../src/analyzer/components';
import { ensureFixtures } from '../src/fixtures/fixtureFile';
import { exportedNames, findCandidates } from '../src/props/candidates';
import { compileProps, moduleOverrides, parseCode } from '../src/props/overrides';
import { addVariant } from '../src/props/saveVariant';
import { propSchema } from '../src/props/schema';

const dir = path.join(__dirname, 'components');
const file = (name: string) => path.join(dir, name);

describe('propSchema', () => {
  it('describes each prop with the choices the Props tab offers', () => {
    const props = propSchema(findComponent(file('Button.tsx'), 'Button'));
    const byName = Object.fromEntries(props.map((p) => [p.name, p]));
    expect(props.map((p) => p.name)).toEqual(['variant', 'size', 'loading', 'icon', 'children', 'onClick']);
    expect(byName.variant).toMatchObject({ kind: 'literal', optional: true, options: ['primary', 'secondary', 'danger'] });
    expect(byName.size).toMatchObject({ kind: 'literal', optional: false });
    expect(byName.loading).toMatchObject({ kind: 'boolean', optional: true });
    expect(byName.icon.kind).toBe('node');
    expect(byName.children).toMatchObject({ kind: 'node', optional: false });
    expect(byName.onClick.kind).toBe('function');
  });

  it('handles loose function types, component types and discriminated unions', () => {
    const status = Object.fromEntries(propSchema(findComponent(file('ActionStatus.tsx'), 'default')).map((p) => [p.name, p]));
    expect(status.onButtonClick.kind).toBe('function');
    expect(status.onRetry).toMatchObject({ kind: 'function', optional: false });
    expect(status.title.kind).toBe('string');
    expect(status.meta.kind).toBe('other');

    const alert = Object.fromEntries(propSchema(findComponent(file('Alert.tsx'), 'Alert')).map((p) => [p.name, p]));
    expect(alert.kind).toMatchObject({ kind: 'literal', optional: false });
    expect(alert.kind.options).toEqual(expect.arrayContaining(['info', 'error']));

    const store = Object.fromEntries(propSchema(findComponent(file('RealWorld.tsx'), 'StoreCard')).map((p) => [p.name, p]));
    expect(store.icon.kind).toBe('component');
    expect(store.shouldShowFooter.kind).toBe('boolean');
  });
});

describe('typed prop code', () => {
  it('splits import lines from the expression and reports syntax errors', () => {
    const ok = parseCode(`import { b } from './x';\nimport C from "c";\n<C>{b}</C>`);
    expect('error' in ok).toBe(false);
    if (!('error' in ok)) {
      expect(ok.imports).toHaveLength(2);
      expect(ok.expression).toBe('<C>{b}</C>');
    }
    expect(parseCode('(a) => {')).toMatchObject({ error: expect.any(String) });
    expect(parseCode('import x from "y";')).toMatchObject({ error: expect.stringMatching(/expression/) });
  });

  it('compiles code and codebase picks to a module with one async getter per prop', () => {
    const { source, errors } = compileProps(
      {
        onSave: { kind: 'code', code: '(v: string) => console.log(v)', as: 'function' },
        icon: { kind: 'code', code: `import { Star } from './icons';\n<Star size={12} />` },
        footer: { kind: 'import', file: '/app/src/Footer.tsx', exportName: 'Footer', as: 'element' },
        broken: { kind: 'code', code: '<div>' },
      },
      '/app/src/components',
    );
    expect(errors).toEqual({ broken: expect.any(String) });
    expect(source).toContain('return __logged("onSave", ((v) => console.log(v)));'); // types stripped
    expect(source).toContain(`const __m0 = await import("/@fs/app/src/components/icons");`);
    expect(source).toContain(`const Star = __m0["Star"];`);
    expect(source).toContain('__fx.createElement(Star, { size: 12 })');
    expect(source).toContain(`await import("/@fs/app/src/Footer.tsx")`);
    expect(source).toContain('return __fx.createElement(__v)');
    expect(source).not.toContain('"broken"');
  });

  it('only sends code and codebase overrides to the server', () => {
    expect(Object.keys(moduleOverrides({ a: { kind: 'omit' }, b: { kind: 'code', code: '1' }, c: { kind: 'value', value: 2 } }))).toEqual(['b']);
  });
});

describe('save as variant', () => {
  it('adds a variant over the base one that still type-checks', () => {
    const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
    try {
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
      fs.writeFileSync(path.join(tmp, 'Icon.tsx'), 'export function Icon() { return <i>*</i>; }\n');
      const { fixtureFile } = ensureFixtures(path.join(tmp, 'Button.tsx'), 'Button');
      const next = addVariant({
        source: fs.readFileSync(fixtureFile, 'utf8'),
        fixtureFile,
        baseDir: tmp,
        name: 'custom',
        baseVariant: 'size=lg',
        overrides: {
          variant: { kind: 'omit' },
          children: { kind: 'code', code: '<><b>Bold</b> text</>' },
          loading: { kind: 'value', value: true },
          onClick: { kind: 'action' },
          icon: { kind: 'import', file: path.join(tmp, 'Icon.tsx'), exportName: 'Icon', as: 'element' },
        },
      });
      expect(next).toContain(`import { Icon } from './Icon';`);
      expect(next).toMatch(/import \{ createElement, Fragment \} from 'react';|import \{ Fragment \} from 'react';/);
      expect(next).toMatch(/custom: \{ \.\.\.base, size: "lg", variant: undefined, children: createElement\(Fragment, null,/);
    expect(next).toContain('onClick: (...args: unknown[]): any => (globalThis as any).__fixturist?.action("onClick", args)');
      expect(next).toContain('icon: createElement(Icon)');
      expect(() => addVariant({ source: next, fixtureFile, baseDir: tmp, name: 'custom', baseVariant: 'default', overrides: {} })).toThrow(/already exists/);

      fs.writeFileSync(fixtureFile, next);
      const program = ts.createProgram([fixtureFile], {
        strict: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022, skipLibCheck: true, noEmit: true,
      });
      expect(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('codebase candidates', () => {
  it('reads export names without type-checking', () => {
    expect([...exportedNames(file('RealWorld.tsx')).entries()]).toEqual(expect.arrayContaining([['StoreCard', 'StoreCard'], ['withTracking', 'withTracking']]));
    expect(exportedNames(file('UserCard.tsx')).get('UserCard')).toBe('default');
  });

  it('lists components for component props, fitting ones first', () => {
    const list = findCandidates(findComponent(file('RealWorld.tsx'), 'StoreCard'), 'icon', 'component', dir);
    const names = list.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['StoreCard', 'Forwarded', 'Wrapped']));
    expect(names).not.toContain('withTracking');
    expect(names).not.toContain('UserStore');
    expect(list.findIndex((c) => !c.matches)).toBeGreaterThan(list.findIndex((c) => c.matches));
  });

  it('lists plain functions for callback props', () => {
    const names = findCandidates(findComponent(file('RealWorld.tsx'), 'StoreCard'), 'onClick', 'function', dir).map((c) => c.name);
    expect(names).toContain('withTracking');
    expect(names).not.toContain('StoreCard');
  });
});
