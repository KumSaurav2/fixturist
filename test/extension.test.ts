/**
 * End-to-end through the extension's activate(): CodeLens -> Preview command ->
 * fixture generation -> Vite preview server -> webview HTML. Uses the sample
 * Vite app in test-app/ (run `npm install` there first).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as vscode from './vscode-stub';
import { activate, deactivate } from '../src/extension';

const root = path.resolve(__dirname, '..');
const components = path.join(root, 'test-app', 'src', 'components');
const button = path.join(components, 'Button.tsx');
const fixture = path.join(components, 'Button.fixture.ts');
const profile = path.join(root, 'test-app', 'src', 'pages', 'ProfilePage.tsx');
const profileFixture = path.join(root, 'test-app', 'src', 'pages', 'ProfilePage.fixture.ts');
const hasApp = fs.existsSync(path.join(root, 'test-app', 'node_modules', 'vite'));

describe.skipIf(!hasApp)('extension (sample Vite app)', () => {
  beforeAll(() => {
    fs.rmSync(fixture, { force: true });
    vscode.recorded.config = { port: 5299 };
    activate({ extensionPath: root, subscriptions: [] } as any);
  });

  afterAll(async () => {
    await deactivate();
    fs.rmSync(fixture, { force: true });
    fs.rmSync(profileFixture, { force: true });
  });

  it('registers commands and a CodeLens per component', async () => {
    expect([...vscode.recorded.commands.keys()].sort()).toEqual([
      'fixturist.createSetupFile', 'fixturist.generateFixtures', 'fixturist.preview', 'fixturist.regenerateFixtures', 'fixturist.stopServer',
    ]);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(button));
    const lenses = vscode.recorded.lensProviders[0].provideCodeLenses(doc);
    expect(lenses.map((l: any) => l.command.title)).toEqual(['$(play) Preview', 'Generate fixtures']);
    expect(lenses[0].command.arguments[1]).toBe('Button');
  });

  it('previews a component: writes fixtures, starts Vite, opens a webview that loads the preview', async () => {
    await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(button), 'Button');
    expect(vscode.recorded.errors).toEqual([]);
    expect(fs.existsSync(fixture)).toBe(true);

    const panel = vscode.recorded.panels.at(-1)!;
    expect(panel.title).toBe('Preview: Button');
    const src = /<iframe id="frame" src="([^"]+)"/.exec(panel.webview.html)?.[1];
    expect(src).toMatch(/^http:\/\/localhost:\d+\/__fixturist\/preview\/\w+$/);

    // The preview page and its entry module are served and compile.
    const page = await (await fetch(src!)).text();
    expect(page).toContain('<div id="fixturist-root"></div>');
    expect(page).toContain('/@react-refresh'); // project's React plugin is active
    const entryPath = /src="(\/@fixturist\/entry\/[^"]+)"/.exec(page)![1];
    const origin = new URL(src!).origin;
    const entry = await fetch(origin + entryPath);
    expect(entry.status).toBe(200);
    const code = await entry.text();
    expect(code).toContain('Button.fixture.ts');
    expect(code).toContain('mount(');

    const compiledFixture = await fetch(origin + '/src/components/Button.fixture.ts');
    expect(compiledFixture.status).toBe(200);
    expect(await compiledFixture.text()).not.toContain('satisfies'); // TS stripped by Vite
  });

  it('works from the editor title bar and Explorer menus, which pass non-string extra args', async () => {
    const before = vscode.recorded.errors.length;
    const panelsBefore = vscode.recorded.panels.length;
    // Editor title bar: (uri, { groupId }). Explorer context menu: (uri, Uri[]).
    await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(button), { groupId: 1 });
    await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(button), [vscode.Uri.file(button)]);
    expect(vscode.recorded.errors.slice(before)).toEqual([]);
    // Same component, so the existing panel is reused rather than a new one opened.
    expect(vscode.recorded.panels.length).toBe(panelsBefore);
  });

  it('opens the fixture file from the panel', async () => {
    const panel = vscode.recorded.panels.at(-1)! as any;
    panel.webview.receive({ type: 'openFixture' });
    expect(vscode.recorded.shownDocuments.at(-1)).toBe(fixture);
  });

  it('keeps hand edits unless Regenerate is used', async () => {
    const edited = fs.readFileSync(fixture, 'utf8').replace('children: ', 'children: "Hand edited" || ');
    fs.writeFileSync(fixture, edited);
    await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(button), 'Button');
    expect(fs.readFileSync(fixture, 'utf8')).toContain('Hand edited');

    await vscode.recorded.commands.get('fixturist.regenerateFixtures')!(vscode.Uri.file(button), 'Button');
    expect(vscode.recorded.warnings.at(-1)).toMatch(/Overwrite Button\.fixture\.ts\?/);
    expect(fs.readFileSync(fixture, 'utf8')).not.toContain('Hand edited');
  });

  it('reports a clear error outside a Vite project', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixturist-novite-'));
    try {
      const stray = path.join(dir, 'Button.tsx');
      fs.copyFileSync(button, stray);
      await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(stray), 'Button');
      expect(vscode.recorded.errors.at(-1)).toMatch(/no Vite project found/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('previews a page with dependencies: imports go through proxies, deps are analysed', async () => {
    fs.rmSync(profileFixture, { force: true });
    const errorsBefore = vscode.recorded.errors.length;
    await vscode.recorded.commands.get('fixturist.preview')!(vscode.Uri.file(profile), 'ProfilePage');
    expect(vscode.recorded.errors.slice(errorsBefore)).toEqual([]);
    const panel = vscode.recorded.panels.at(-1)! as any;
    const src = /<iframe id="frame" src="([^"]+)"/.exec(panel.webview.html)![1];
    const origin = new URL(src).origin;

    const page = await (await fetch(src)).text(); // triggers dependency analysis
    const entryPath = /src="(\/@fixturist\/entry\/[^"]+)"/.exec(page)![1];
    const entry = await (await fetch(origin + entryPath)).text();
    expect(entry).toContain('registerDeps(deps, fixtures)');

    const depsUrl = /from "(\/@id\/__x00__\/@fixturist\/deps\/[^"]+)"/.exec(entry)![1];
    const deps = await (await fetch(origin + depsUrl)).text();
    expect(deps).toContain(`"src/components/NavBar.tsx#NavBar": { kind: "component", name: "NavBar"`);
    expect(deps).toContain(`mode: "stub", reason: "needs <Router> (useNavigate)"`);
    expect(deps).toMatch(/"src\/hooks\/useCurrentUser.ts#useCurrentUser": \{ kind: "hook".*mode: "mock".*mock: \(\) => \(/s);

    // The page's own imports are rewritten to the proxies…
    const transformed = await (await fetch(origin + '/src/pages/ProfilePage.tsx')).text();
    expect(transformed).toContain('/@id/__x00__fixturist-dep:');
    expect(transformed).not.toMatch(/from "\/src\/hooks\/useCurrentUser\.ts"/);
    // …and each proxy wraps the real module.
    const proxyUrl = /"(\/@id\/__x00__fixturist-dep:[^"]*useCurrentUser\.ts)"/.exec(transformed)![1];
    const proxy = await (await fetch(origin + proxyUrl)).text();
    expect(proxy).toContain('__dep("src/hooks/useCurrentUser.ts#useCurrentUser", "hook"');
    const real = await fetch(origin + `/src/hooks/useCurrentUser.ts?fixturist-real`);
    expect(real.status).toBe(200);
  });

  it('saves a dependency mode chosen in the panel into the fixture file', async () => {
    const panel = vscode.recorded.panels.at(-1)! as any;
    expect(fs.readFileSync(profileFixture, 'utf8')).toContain(`"src/components/NavBar.tsx#NavBar": "stub",`);
    await panel.webview.receive({ type: 'setDep', key: 'src/components/NavBar.tsx#NavBar', mode: 'real' });
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(profileFixture, 'utf8')).toContain(`"src/components/NavBar.tsx#NavBar": "real",`);
    // Unknown modes are ignored.
    await panel.webview.receive({ type: 'setDep', key: 'src/components/NavBar.tsx#NavBar', mode: 'delete-everything' });
    await new Promise((r) => setTimeout(r, 50));
    expect(fs.readFileSync(profileFixture, 'utf8')).toContain(`"src/components/NavBar.tsx#NavBar": "real",`);
  });

  it('opens a dependency file from the panel, but not paths outside the project', async () => {
    const panel = vscode.recorded.panels.at(-1)! as any;
    panel.webview.receive({ type: 'openDep', file: 'src/components/NavBar.tsx' });
    expect(vscode.recorded.shownDocuments.at(-1)).toBe(path.join(root, 'test-app', 'src', 'components', 'NavBar.tsx'));
    const before = vscode.recorded.shownDocuments.length;
    panel.webview.receive({ type: 'openDep', file: '../../../etc/passwd' });
    expect(vscode.recorded.shownDocuments.length).toBe(before);
  });
});
