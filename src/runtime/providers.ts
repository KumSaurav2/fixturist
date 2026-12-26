import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fsUrl } from './modules';

/**
 * What a preview gets wrapped in. Detected once per project from what is
 * installed, plus the project's optional fixturist.preview.tsx setup file.
 */
export interface ProviderSetup {
  /** 'react-router-dom' | 'react-router' when installed (both export MemoryRouter). */
  router?: string;
  mobx: boolean;
  styledComponents: boolean;
  reactQuery?: string;
  /** Project file that initialises i18next with react-i18next (imported for its side effect). */
  i18nInit?: string;
  /** fixturist.preview.(tsx|ts|jsx|js) in the project root. */
  setupFile?: string;
  /** Top-level theme keys the code reads (`theme.colors…`), for the stand-in theme. */
  themeKeys: string[];
}

/** Keys most themes have, used in addition to the ones found in the code. */
const COMMON_THEME_KEYS = ['colors', 'palette', 'fonts', 'fontSizes', 'fontWeights', 'lineHeights', 'space', 'spacing', 'sizes', 'radii', 'borders', 'shadows', 'breakpoints', 'zIndices', 'typography', 'mixins', 'transitions', 'mode'];

export const SETUP_FILES = ['fixturist.preview.tsx', 'fixturist.preview.ts', 'fixturist.preview.jsx', 'fixturist.preview.js'];

function installed(projectRoot: string, pkg: string): boolean {
  try {
    createRequire(path.join(projectRoot, 'package.json')).resolve(`${pkg}/package.json`);
    return true;
  } catch {
    // Packages without an exported package.json: try the main entry.
    try {
      createRequire(path.join(projectRoot, 'package.json')).resolve(pkg);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * One pass over the project's source: finds the file that calls `.use(initReactI18next)`
 * and counts which top-level theme keys the code reads.
 */
export function scanSource(projectRoot: string, maxFiles = 20000): { i18nInit?: string; themeKeys: string[] } {
  const src = fs.existsSync(path.join(projectRoot, 'src')) ? path.join(projectRoot, 'src') : projectRoot;
  let seen = 0;
  const candidates: string[] = [];
  const themeCounts = new Map<string, number>();
  const walk = (dir: string) => {
    if (seen > maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === '__mocks__' || e.name === '__tests__') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.(test|spec|stories|fixture)\./.test(e.name)) {
        seen++;
        const text = fs.readFileSync(p, 'utf8');
        if (/\.use\(\s*initReactI18next\s*\)/.test(text)) candidates.push(p);
        if (text.includes('theme')) {
          for (const m of text.matchAll(/\btheme\??\.([A-Za-z_$][\w$]*)/g)) themeCounts.set(m[1], (themeCounts.get(m[1]) ?? 0) + 1);
        }
      }
    }
  };
  walk(src);
  // Prefer an i18n/index file over feature-specific setups.
  const i18nInit = candidates.sort((a, b) => Number(!/i18n/i.test(a)) - Number(!/i18n/i.test(b)) || a.length - b.length)[0];
  const used = [...themeCounts].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k]) => k);
  return { i18nInit, themeKeys: [...new Set([...used, ...COMMON_THEME_KEYS])] };
}

export function detectProviders(projectRoot: string): ProviderSetup {
  const router = ['react-router-dom', 'react-router'].find((p) => installed(projectRoot, p));
  const reactQuery = ['@tanstack/react-query', 'react-query'].find((p) => installed(projectRoot, p));
  const setupFile = SETUP_FILES.map((f) => path.join(projectRoot, f)).find((f) => fs.existsSync(f));
  const styledComponents = installed(projectRoot, 'styled-components');
  const i18n = installed(projectRoot, 'react-i18next');
  const scan = i18n || styledComponents ? scanSource(projectRoot) : { themeKeys: [] };
  return {
    router,
    mobx: installed(projectRoot, 'mobx-react'),
    styledComponents,
    reactQuery,
    i18nInit: i18n ? scan.i18nInit : undefined,
    setupFile,
    themeKeys: scan.themeKeys,
  };
}

/**
 * Module exporting the <Providers> wrapper for previews. Outermost to innermost:
 * Router › MobX stores › styled-components theme › React Query › project setup wrapper.
 * The setup wrapper sits innermost so its real providers (e.g. a real theme) win.
 */
export function providersModule(setup: ProviderSetup, runtimeId: string): string {
  const lines: string[] = [];
  const wraps: string[] = [];
  // The setup file is evaluated first: it can import startup modules in the app's own order
  // (some apps have import cycles that only work when entered from one side).
  if (setup.setupFile) {
    lines.push(`import * as setup from ${JSON.stringify(fsUrl(setup.setupFile))};`);
  } else {
    lines.push(`const setup = {};`);
  }
  if (setup.i18nInit) lines.push(`import ${JSON.stringify(fsUrl(setup.i18nInit))};`);
  lines.push(`import { createElement } from 'react';`, `import { autoStores, autoTheme } from ${JSON.stringify(runtimeId)};`);
  lines.push(`const auto = setup.autoProviders !== false;`);
  if (setup.reactQuery) {
    lines.push(`import { QueryClient, QueryClientProvider } from ${JSON.stringify(setup.reactQuery)};`);
    lines.push(`const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });`);
    wraps.push(`if (auto) el = createElement(QueryClientProvider, { client: queryClient }, el);`);
  }
  if (setup.styledComponents) {
    lines.push(`import { ThemeProvider } from 'styled-components';`);
    lines.push(`const theme = autoTheme(${JSON.stringify(setup.themeKeys)});`);
    wraps.push(`if (auto) el = createElement(ThemeProvider, { theme }, el);`);
  }
  if (setup.mobx) {
    lines.push(`import { MobXProviderContext } from 'mobx-react';`);
    wraps.push(`if (auto) el = createElement(MobXProviderContext.Provider, { value: autoStores() }, el);`);
  }
  if (setup.router) {
    lines.push(`import { MemoryRouter } from ${JSON.stringify(setup.router)};`);
    wraps.push(`if (auto) el = createElement(MemoryRouter, null, el);`);
  }
  lines.push(
    `export const setupFile = ${JSON.stringify(setup.setupFile ?? null)};`,
    `export default function FixturistProviders({ children }) {`,
    `  let el = children;`,
    `  if (typeof setup.default === 'function') el = createElement(setup.default, null, el);`,
    ...wraps.map((w) => `  ${w}`),
    `  return el;`,
    `}`,
  );
  return lines.join('\n') + '\n';
}
