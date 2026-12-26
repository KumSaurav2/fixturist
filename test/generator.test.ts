import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { analyzeFile, findComponent } from '../src/analyzer/components';
import { scanComponents } from '../src/analyzer/scan';
import { ensureFixtures, fixturePathFor, fixtureSourceFor } from '../src/fixtures/fixtureFile';
import { buildVariants } from '../src/generator/variants';
import { emit } from '../src/generator/values';

const dir = path.join(__dirname, 'components');
const file = (name: string) => path.join(dir, name);
const read = (name: string) => fs.readFileSync(file(name), 'utf8');

const variantNames = (f: string, exp: string) => buildVariants(findComponent(file(f), exp)).map((v) => v.name);
const defaultProps = (f: string, exp: string) => emit(buildVariants(findComponent(file(f), exp))[0].props);

describe('scanComponents (CodeLens)', () => {
  it('finds named, default, memo, forwardRef and re-exported components', () => {
    expect(scanComponents(file('Alert.tsx'), read('Alert.tsx')).map((c) => [c.exportName, c.displayName])).toEqual([
      ['Alert', 'Alert'],
      ['Spinner', 'Spinner'],
      ['Hidden', 'Internal'],
    ]);
    expect(scanComponents(file('UserCard.tsx'), read('UserCard.tsx')).map((c) => c.exportName)).toEqual(['default']);
  });

  it('ignores non-component exports', () => {
    const names = scanComponents('x.tsx', `export const helper = () => 1; export function useThing() { return 1 }`);
    expect(names).toEqual([]);
  });
});

describe('analyzeFile', () => {
  it('reads props through memo, forwardRef and default exports', () => {
    expect(analyzeFile(file('Alert.tsx')).map((c) => c.exportName)).toEqual(['Alert', 'Spinner', 'Hidden']);
    const card = findComponent(file('UserCard.tsx'), 'default');
    expect(card.displayName).toBe('UserCard');
    expect(card.propsType).not.toBeNull();
  });

  it('reports prop-less components as null props', () => {
    expect(findComponent(file('Alert.tsx'), 'Spinner').propsType).toBeNull();
  });
});

describe('buildVariants', () => {
  it('creates a variant per literal-union value and boolean flag', () => {
    expect(variantNames('Button.tsx', 'Button')).toEqual([
      'default', 'variant=secondary', 'variant=danger', 'size=md', 'size=lg', 'loading', 'empty', 'long text',
    ]);
  });

  it('creates a variant per discriminated-union member', () => {
    expect(variantNames('Alert.tsx', 'Alert')).toEqual(['default', 'kind=error', 'empty', 'long text']);
  });

  it('handles enums, dates, nested objects, arrays and callbacks', () => {
    const code = defaultProps('UserCard.tsx', 'default');
    expect(code).toMatch(/email: "[^"]+@[^"]+"/);
    expect(code).toMatch(/avatarUrl: "https:\/\/i\.pravatar\.cc/);
    expect(code).toContain(`createdAt: new Date('2025-01-15T10:30:00.000Z')`);
    expect(code).toMatch(/tags: \[\n(\s+"[^"]+",\n){3}/);
    expect(code).toContain('onFollow: action("onFollow")');
    expect(code).toContain('status: ("online" as any)');
    expect(code).toContain('isOpen: true'); // "open"-style flags default to visible
  });

  it('treats loosely typed Function props as callbacks and skips symbol-keyed members', () => {
    expect(defaultProps('ActionStatus.tsx', 'default')).toBe(
      [
        '{',
        '  title: "Aeger Paulatim Abduco",',
        '  onButtonClick: action("onButtonClick"),',
        '  onRetry: action("onRetry"),',
        '  factory: class {},',
        '  meta: {',
        '    label: "Digestive",',
        '  },',
        '}',
      ].join('\n'),
    );
  });

  it('writes class instances as instance(...) with public data fields only', () => {
    const code = defaultProps('RealWorld.tsx', 'StoreCard');
    expect(code).toMatch(/store: instance\("UserStore", \{\n\s+name: ".+",\n\s+isLoggedIn: (true|false),\n\s+profile: instance\("ProfileModel", \{/);
    expect(code).toContain('displayName:'); // getters are data
    expect(code).not.toMatch(/secret|fetchUser|logout|save/); // private members and methods come from the runtime proxy
    expect(code).toContain('avatar: auto("avatar")'); // a third level of instances is left lazy
  });

  it('keeps recursive lists, required-undefined props and loose object types valid', () => {
    const code = defaultProps('RealWorld.tsx', 'StoreCard');
    expect(code).toMatch(/conditions: \[\n\s+\{\n\s+label: ".+",\n\s+and: \[\],/);
    expect(code).toMatch(/timer: \{\n\s+startTime: ".+",\n\s+durationInSec: undefined,/);
    expect(code).toContain('options: {}');
    expect(code).toContain(`icon: (forwardRef(() => createElement('span', null, "Icon")) as any)`);
  });

  it('turns show-style booleans on for top-level props only', () => {
    expect(defaultProps('RealWorld.tsx', 'StoreCard')).toContain('shouldShowFooter: true');
  });

  it('finds components behind ComponentType-returning HOCs, but not HOCs themselves', () => {
    const names = analyzeFile(file('RealWorld.tsx')).map((c) => c.exportName);
    expect(names).toEqual(expect.arrayContaining(['StoreCard', 'Wrapped', 'Forwarded']));
    expect(names).not.toContain('withTracking');
    expect(defaultProps('RealWorld.tsx', 'Wrapped')).toMatch(/title: ".+"/);
  });

  it('stops on recursive types instead of looping', () => {
    expect(defaultProps('UserCard.tsx', 'default')).not.toContain('manager');
  });

  it('skips inherited HTML attributes except a small allowlist', () => {
    const code = defaultProps('Button.tsx', 'Button');
    expect(code).toContain('onClick: action("onClick")');
    expect(code).not.toMatch(/onMouseEnter|aria-|formAction|className/);
  });

  it('is deterministic for the same seed and changes with the seed', () => {
    const c = findComponent(file('UserCard.tsx'), 'default');
    const a = emit(buildVariants(c, { seed: 1 })[0].props);
    expect(emit(buildVariants(c, { seed: 1 })[0].props)).toBe(a);
    expect(emit(buildVariants(c, { seed: 2 })[0].props)).not.toBe(a);
  });

  it('empty variant keeps only required props with empty values', () => {
    const v = buildVariants(findComponent(file('Button.tsx'), 'Button')).find((x) => x.name === 'empty')!;
    expect(emit(v.props)).toBe('{\n  size: "sm",\n  children: "",\n}');
  });
});

describe('fixture files', () => {
  it('names fixture files after the component', () => {
    expect(fixturePathFor('/a/Button.tsx', 'Button')).toBe(path.normalize('/a/Button.fixture.ts'));
    expect(fixturePathFor('/a/Button.tsx', 'default')).toBe(path.normalize('/a/Button.fixture.ts'));
    expect(fixturePathFor('/a/Alert.tsx', 'Spinner')).toBe(path.normalize('/a/Alert.Spinner.fixture.ts'));
  });

  it('writes patches over a shared base', () => {
    const { source } = fixtureSourceFor(findComponent(file('Button.tsx'), 'Button'), file('Button.tsx'));
    expect(source).toContain('const base = {');
    expect(source).toContain('"variant=secondary": { ...base, variant: "secondary" },');
    expect(source).toContain('} satisfies Record<string, Props>,');
  });

  it('generates fixture files that type-check against the components', () => {
    const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
    try {
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
      const roots: string[] = [];
      for (const f of ['Button.tsx', 'UserCard.tsx', 'Alert.tsx', 'ActionStatus.tsx', 'RealWorld.tsx']) {
        for (const c of analyzeFile(path.join(tmp, f))) {
          roots.push(ensureFixtures(path.join(tmp, f), c.exportName).fixtureFile);
        }
      }
      const program = ts.createProgram(roots, {
        strict: true,
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
        skipLibCheck: true,
        noEmit: true,
      });
      const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      expect(roots).toHaveLength(9);
      expect(diagnostics).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('keeps an existing fixture file unless asked to overwrite', () => {
    const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
    try {
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
      const target = path.join(tmp, 'Button.tsx');
      const first = ensureFixtures(target, 'Button');
      const edited = '// hand edited\nexport default { variants: { default: { size: "lg" } } };';
      fs.writeFileSync(first.fixtureFile, edited);
      expect(ensureFixtures(target, 'Button').written).toBe(false);
      expect(fs.readFileSync(first.fixtureFile, 'utf8')).toBe(edited);
      expect(ensureFixtures(target, 'Button', { overwrite: true }).written).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('fixture file naming', () => {
  it("never adopts a project's own *.fixture.ts (e.g. API fixtures)", () => {
    const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
    try {
      const comp = path.join(dir, 'index.tsx');
      fs.writeFileSync(comp, 'export default function X() { return null }');
      expect(fixturePathFor(comp, 'default')).toBe(path.join(dir, 'index.fixture.ts'));
      fs.writeFileSync(path.join(dir, 'index.fixture.ts'), 'export const userResponse = { id: 1 };');
      expect(fixturePathFor(comp, 'default')).toBe(path.join(dir, 'index.fixturist.ts'));
      fs.writeFileSync(path.join(dir, 'index.fixture.ts'), '// @fixturist-generated\nexport default { variants: {} };');
      expect(fixturePathFor(comp, 'default')).toBe(path.join(dir, 'index.fixture.ts'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
