import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatDate, projectDateFormat } from '../src/project';
import { detectProviders, providersModule, scanSource } from '../src/runtime/providers';
import { createSetupDraft, findGlobalStyles } from '../src/setup/createSetup';

const app = path.resolve(__dirname, '..', 'test-app');
const hasApp = fs.existsSync(path.join(app, 'node_modules', 'react-router-dom'));

describe.skipIf(!hasApp)('preview providers (test-app)', () => {
  it('detects installed libraries', () => {
    const p = detectProviders(app);
    expect(p.router).toBe('react-router-dom');
    expect(p.mobx).toBe(false);
    expect(p.styledComponents).toBe(false);
    expect(p.setupFile).toBeUndefined();
  });

  it('wraps previews in a MemoryRouter and the setup file, setup file loaded first', () => {
    const code = providersModule({ ...detectProviders(app), setupFile: '/app/fixturist.preview.tsx' }, '/@fixturist/runtime.js');
    expect(code).toContain(`import { MemoryRouter } from "react-router-dom";`);
    expect(code.indexOf('fixturist.preview.tsx')).toBeLessThan(code.indexOf(`from 'react'`));
    expect(code).toContain('if (typeof setup.default === \'function\') el = createElement(setup.default, null, el);');
  });

  it('adds MobX, theme, React Query and i18n when present', () => {
    const code = providersModule(
      { router: 'react-router-dom', mobx: true, styledComponents: true, reactQuery: '@tanstack/react-query', i18nInit: '/app/src/i18n.ts', themeKeys: ['colors', 'text'] },
      '/@fixturist/runtime.js',
    );
    expect(code).toContain('MobXProviderContext.Provider');
    expect(code).toContain('const theme = autoTheme(["colors","text"]);');
    expect(code).toContain('QueryClientProvider');
    expect(code).toContain('import "/@fs/app/src/i18n.ts";');
  });

  it('builds a setup draft with the app’s global styles', () => {
    expect(findGlobalStyles(app).styles).toEqual([path.join(app, 'src', 'index.css')]);
    const draft = createSetupDraft(app);
    expect(draft.source).toContain(`import './src/index.css';`);
    expect(draft.source).toContain('export default function FixturistPreview');
    expect(draft.theme).toBeUndefined();
  });
});

describe('source scanning', () => {
  it('finds i18n setup and theme keys', () => {
    const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
    try {
      fs.mkdirSync(path.join(dir, 'src', 'i18n'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src', 'i18n', 'index.ts'), `i18n.use(initReactI18next).init({})`);
      fs.writeFileSync(path.join(dir, 'src', 'a.ts'), "const A = styled.div`color: ${(p) => p.theme.colors.blue}; background: ${(p) => p.theme.background.main}; x: ${(p) => p.theme.colors.red}`; const f = 'yyyy-MM-dd HH:mm:ss';");
      const scan = scanSource(dir);
      expect(scan.i18nInit).toBe(path.join(dir, 'src', 'i18n', 'index.ts'));
      expect(scan.themeKeys.slice(0, 2)).toEqual(['colors', 'background']);
      expect(projectDateFormat(dir)).toBe('yyyy-MM-dd HH:mm:ss');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('formats dates in a project format', () => {
    const d = new Date(Date.UTC(2025, 0, 8, 9, 5, 3));
    expect(formatDate(d, 'yyyy-MM-dd HH:mm:ss')).toBe('2025-01-08 09:05:03');
    expect(formatDate(d, "yyyy-MM-dd'T'HH:mm")).toBe('2025-01-08T09:05');
    expect(formatDate(d, 'YYYY-MM-DD HH:mm')).toBe('2025-01-08 09:05');
  });
});
