/**
 * Runs the preview server in this process, whose cwd is the extension repo,
 * not test-app. test-app's vite.config names a Babel plugin that only exists
 * in test-app/node_modules, so Babel must resolve it from the project root.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PreviewServer, previewKey } from '../src/runtime/server';

const root = path.resolve(__dirname, '..');
const app = path.join(root, 'test-app');
const button = path.join(app, 'src', 'components', 'Button.tsx');
const viteConfig = fs.existsSync(path.join(app, 'vite.config.ts')) ? fs.readFileSync(path.join(app, 'vite.config.ts'), 'utf8') : '';
const usesBabelPlugin = viteConfig.includes('@babel/plugin-proposal-decorators');

describe.skipIf(!usesBabelPlugin)('preview server outside the project folder', () => {
  let server: PreviewServer;

  beforeAll(async () => {
    expect(process.cwd()).not.toBe(app);
    expect(fs.existsSync(path.join(root, 'node_modules', '@babel', 'plugin-proposal-decorators'))).toBe(false);
    server = await PreviewServer.start({
      projectRoot: app,
      runtimeFile: path.join(root, 'media', 'client.js'),
      port: 5499,
    });
  });

  afterAll(async () => {
    await server?.close();
  });

  it("resolves Babel plugins from vite.config relative to the project, not process.cwd()", async () => {
    const url = server.register({ componentFile: button, exportName: 'Button', displayName: 'Button', fixtureFile: button.replace('.tsx', '.fixture.ts') });
    expect(url).toContain(previewKey(button, 'Button'));
    expect((await fetch(url)).status).toBe(200);

    const res = await fetch(`${server.origin}/src/components/Button.tsx`);
    const body = await res.text();
    expect(body).not.toContain('Cannot find package');
    expect(res.status).toBe(200);
    expect(body).toContain('RefreshRuntime'); // went through plugin-react's Babel transform
  });
});
