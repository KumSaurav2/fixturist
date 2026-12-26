import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

const ctx = await esbuild.context({
  // extension: runs in the VS Code extension host.
  // worker: the preview server, forked into its own process in the project folder.
  entryPoints: { extension: 'src/extension.ts', worker: 'src/runtime/worker.ts' },
  bundle: true,
  outdir: 'dist',
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  sourcemap: true,
  // vscode is provided by the host. typescript ships in node_modules: it locates its
  // lib.*.d.ts files relative to its own path, so it can't be bundled.
  external: ['vscode', 'typescript'],
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
