import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LoadOrder } from '../src/runtime/loadOrder';

/** Writes a small project: { 'src/a.ts': '...' }. */
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<script type="module" src="/src/main.tsx"></script>');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'react-jsx', moduleResolution: 'bundler', module: 'esnext' }, include: ['src'] }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

describe('LoadOrder', () => {
  it('imports each cycle from the module the app enters it at', () => {
    // The app enters the cycle at loader (main -> loader -> lazy -> loader); the component enters
    // it at lazy (Widget -> lazy), which would evaluate lazy last and break its users.
    const dir = project({
      'src/main.tsx': `import './loader';\nimport { Widget } from './Widget';\nimport type { T } from './types';`,
      'src/loader.ts': `import { lazyThing } from './lazy';\nexport function load() { return lazyThing; }`,
      'src/lazy.ts': `import { load } from './loader';\nexport const lazyThing = () => load;`,
      'src/Widget.tsx': `import { lazyThing } from './lazy';\nexport const Widget = () => null;\nconst later = () => import('./Page');`,
      'src/Page.tsx': `export default function Page() { return null }`,
      'src/types.ts': `import type { Widget } from './Widget';\nexport type T = typeof Widget;`,
    });
    try {
      const order = new LoadOrder(dir);
      expect(order.preloadsFor(path.join(dir, 'src/Widget.tsx'))).toEqual([path.join(dir, 'src/loader.ts')]);
      // No cycle reachable: nothing to preload. Type-only imports don't make cycles.
      expect(order.preloadsFor(path.join(dir, 'src/Page.tsx'))).toEqual([]);
      expect(order.preloadsFor(path.join(dir, 'src/types.ts'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers cycles reached from files the preview imports before the component', () => {
    // A decorator factory in a cycle with a store (the `@captureError` case): the setup file
    // reaches it, the component doesn't.
    const dir = project({
      'src/main.tsx': `import './utils';\nimport './setup';\nimport { Widget } from './Widget';`,
      'src/utils.ts': `import { Store } from './store';\nexport const captureError = () => () => {};\nexport const s = Store;`,
      'src/store.ts': `import { captureError } from './utils';\n@captureError()\nexport class Store {}`,
      'src/setup.ts': `import { Store } from './store';\nexport default Store;`,
      'src/Widget.tsx': `export const Widget = () => null;`,
    });
    try {
      const order = new LoadOrder(dir);
      const widget = path.join(dir, 'src/Widget.tsx');
      expect(order.preloadsFor(widget)).toEqual([]);
      expect(order.preloadsFor([path.join(dir, 'src/setup.ts'), widget])).toEqual([path.join(dir, 'src/utils.ts')]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('picks up changed imports after invalidate', () => {
    const dir = project({
      'src/main.tsx': `import { a } from './a';`,
      'src/a.ts': `export const a = 1;`,
      'src/b.ts': `import { a } from './a';\nexport const b = a;`,
    });
    try {
      const order = new LoadOrder(dir);
      expect(order.preloadsFor(path.join(dir, 'src/b.ts'))).toEqual([]);
      const a = path.join(dir, 'src/a.ts');
      fs.writeFileSync(a, `import { b } from './b';\nexport const a = 1;\nexport const c = b;`);
      fs.utimesSync(a, new Date(), new Date(Date.now() + 5000));
      order.invalidate(a);
      expect(order.preloadsFor(path.join(dir, 'src/b.ts'))).toEqual([a]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
