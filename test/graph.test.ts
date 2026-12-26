import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGraph } from '../src/graph/graph';
import { ensureFixtures } from '../src/fixtures/fixtureFile';
import { setDepMode } from '../src/fixtures/editDeps';
import { depsModule, proxyModule } from '../src/runtime/modules';
import { emit } from '../src/generator/values';

const app = path.resolve(__dirname, '..', 'test-app');
const src = (p: string) => path.join(app, 'src', p);
const profile = src('pages/ProfilePage.tsx');
const hasApp = fs.existsSync(path.join(app, 'node_modules', 'react-router-dom'));
const created: string[] = [];

afterEach(() => {
  for (const f of created.splice(0)) fs.rmSync(f, { force: true });
});

describe.skipIf(!hasApp)('buildGraph (test-app ProfilePage)', () => {
  const byName = () => Object.fromEntries(buildGraph(profile, app).deps.map((d) => [d.name, d]));

  it('follows imports through barrels, skipping type-only imports and node_modules', () => {
    const g = buildGraph(profile, app);
    const rel = g.files.map((f) => path.relative(app, f).split(path.sep).join('/')).sort();
    expect(rel).toEqual([
      'src/components/Alert.tsx',
      'src/components/Button.tsx',
      'src/components/NavBar.tsx',
      'src/components/StatsPanel.tsx',
      'src/components/UserCard.tsx',
      'src/components/index.ts',
      'src/hooks/useCurrentUser.ts',
      'src/hooks/useToggle.ts',
    ]);
    // Barrel re-exports are wrapped once, at their source file.
    expect(g.deps.filter((d) => d.name === 'Button').map((d) => d.key)).toEqual(['src/components/Button.tsx#Button']);
  });

  it('mocks data hooks, keeps plain hooks real', () => {
    const d = byName();
    expect(d.useCurrentUser).toMatchObject({ kind: 'hook', defaultMode: 'mock', reason: 'fetches data (fetch)' });
    expect(d.useToggle).toMatchObject({ kind: 'hook', defaultMode: 'real' });
  });

  it('mock data follows the hook return type and leaves out error fields', () => {
    const mock = emit(byName().useCurrentUser.mock!);
    expect(mock).toMatch(/user: \{\n\s+id: /);
    expect(mock).toContain('loading: false');
    expect(mock).not.toContain('error');
    expect(emit(byName().useToggle.mock!)).toBe('[\n  false,\n  action("toggle1"),\n]');
  });

  it('stubs components that need a provider and fills the rest from fixtures', () => {
    const d = byName();
    expect(d.NavBar).toMatchObject({ kind: 'component', defaultMode: 'stub', reason: 'needs <Router> (useNavigate)' });
    expect(d.StatsPanel).toMatchObject({ defaultMode: 'fixture', requiredProps: ['heading', 'stats'] });
    expect(d.UserCard).toMatchObject({ exportName: 'default', defaultMode: 'fixture', requiredProps: ['user', 'status', 'onFollow'] });
    expect(emit(d.StatsPanel.props!)).toMatch(/heading: ".+",\n\s+stats: \[/);
  });

  it("uses a child's own fixture file when it has one", () => {
    const gen = ensureFixtures(src('components/StatsPanel.tsx'), 'StatsPanel');
    created.push(gen.fixtureFile);
    const stats = byName().StatsPanel;
    expect(stats.fixtureFile).toBe(gen.fixtureFile);
    expect(stats.props).toBeUndefined();
    expect(depsModule(buildGraph(profile, app))).toContain(`props: () => pick(fx0)`);
  });

  it('writes deps and mocks into the fixture file, and the file type-checks in the app', () => {
    const gen = ensureFixtures(profile, 'ProfilePage');
    created.push(gen.fixtureFile);
    const source = fs.readFileSync(gen.fixtureFile, 'utf8');
    expect(source).toContain(`"src/components/NavBar.tsx#NavBar": "stub", // needs <Router> (useNavigate)`);
    expect(source).toContain(`"src/hooks/useCurrentUser.ts#useCurrentUser": () => ({`);

    const configPath = path.join(app, 'tsconfig.app.json');
    const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, app);
    const program = ts.createProgram([gen.fixtureFile], { ...cfg.options, composite: false, noEmit: true });
    const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(diagnostics).toEqual([]);
  });
});

describe('setDepMode', () => {
  const file = `export default {
  component: "X",
  variants: { default: {} },

  deps: {
    "a.ts#A": "fixture",
    "b.ts#useB": "mock", // fetches data (fetch)
  },
};
`;

  it('changes an existing entry and keeps comments', () => {
    const out = setDepMode(file, 'a.ts#A', 'stub');
    expect(out).toContain(`"a.ts#A": "stub",`);
    expect(out).toContain(`"b.ts#useB": "mock", // fetches data (fetch)`);
  });

  it('appends a new entry after the last one', () => {
    expect(setDepMode(file, 'c.ts#C', 'real')).toContain(`// fetches data (fetch)\n    "c.ts#C": "real",\n  },`);
  });

  it('adds a deps section when the file has none (Phase 1 files)', () => {
    const old = `export default {\n  component: "X",\n  variants: { default: {} }\n};\n`;
    expect(setDepMode(old, 'c.ts#C', 'stub')).toBe(
      `export default {\n  component: "X",\n  variants: { default: {} },\n  deps: {\n    "c.ts#C": "stub",\n  },\n};\n`,
    );
  });

  it('handles single-line deps and `export default x` forms', () => {
    expect(setDepMode(`export default {\n  deps: { "a#A": "real" }\n};\n`, 'c#C', 'stub')).toContain(`deps: { "a#A": "real", "c#C": "stub", }`);
    expect(setDepMode(`const f = { deps: {} } satisfies object;\nexport default f;\n`, 'a#A', 'stub')).toContain(`"a#A": "stub"`);
  });

  it('refuses files without a default-exported object', () => {
    expect(() => setDepMode(`export const x = 1;`, 'a#A', 'stub')).toThrow(/export default/);
  });
});

describe('proxyModule', () => {
  it('re-exports the real module and wraps only components and hooks', () => {
    const code = proxyModule('/app/src/C.tsx', [
      { exportName: 'Card', key: 'src/C.tsx#Card', kind: 'component' },
      { exportName: 'useThing', key: 'src/C.tsx#useThing', kind: 'hook' },
    ], true);
    expect(code).toBe(
      [
        `import * as __real from "/@fs/app/src/C.tsx?fixturist-real";`,
        `import { __dep } from "/@fixturist/runtime.js";`,
        `export * from "/@fs/app/src/C.tsx?fixturist-real";`,
        `export const Card = __dep("src/C.tsx#Card", "component", () => __real["Card"]);`,
        `export const useThing = __dep("src/C.tsx#useThing", "hook", () => __real["useThing"]);`,
        `export { default } from "/@fs/app/src/C.tsx?fixturist-real";`,
        '',
      ].join('\n'),
    );
  });

  it('wraps a default-exported component', () => {
    const code = proxyModule('/app/src/U.tsx', [{ exportName: 'default', key: 'src/U.tsx#default', kind: 'component' }], true);
    expect(code).toContain(`export default __dep("src/U.tsx#default", "component", () => __real["default"]);`);
    expect(code).not.toContain('export { default }');
  });
});
