/**
 * Runs Fixturist's preview pipeline outside VS Code:
 *   npm run smoke -- <component files...> [--no-write] [--setup path/to/preview.tsx]
 * Generates fixtures (overwriting), starts the preview server for the
 * components' Vite project and prints a preview URL per component.
 */
import path from 'node:path';
import { analyzeFile } from '../src/analyzer/components';
import { ensureFixtures, fixturePathFor } from '../src/fixtures/fixtureFile';
import { findProjectRoot, PreviewServer } from '../src/runtime/server';

async function main() {
  const argv = process.argv.slice(2);
  const noWrite = argv.includes('--no-write');
  const setupIdx = argv.indexOf('--setup');
  const setupFile = setupIdx === -1 ? undefined : path.resolve(argv[setupIdx + 1]);
  const files = argv.filter((a, i) => !a.startsWith('--') && (setupIdx === -1 || i !== setupIdx + 1)).map((f) => path.resolve(f));
  if (files.length === 0) throw new Error('Pass one or more .tsx component files.');

  const projectRoot = findProjectRoot(files[0]);
  if (!projectRoot) throw new Error(`No Vite project found above ${files[0]}`);

  const server = await PreviewServer.start({
    projectRoot,
    runtimeFile: path.resolve(__dirname, '..', 'media', 'client.js'),
    setupFile,
    log: console.log,
  });

  for (const file of files) {
    for (const c of analyzeFile(file)) {
      // --no-write: fixtures are generated in memory by the server; nothing is written next to the component.
      const gen = noWrite
        ? { fixtureFile: fixturePathFor(file, c.exportName), variants: ['(in memory)'] }
        : ensureFixtures(file, c.exportName, { overwrite: true });
      const url = server.register({
        componentFile: file,
        exportName: c.exportName,
        displayName: c.displayName,
        fixtureFile: gen.fixtureFile,
      });
      console.log(`${c.displayName.padEnd(12)} ${url}   [${gen.variants.join(', ')}]`);
    }
  }
  console.log('Ready. Ctrl+C to stop.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
