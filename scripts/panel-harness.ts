/**
 * Runs the real preview panel in a normal browser, with this script standing in for the
 * extension (prop schema, compiling typed props, the codebase picker):
 *   tsx scripts/panel-harness.ts <component.tsx> [exportName] [--port 5299]
 * Open http://localhost:5299/. Fixtures are generated in memory; nothing is written.
 * "From codebase…" picks the first nearby candidate; "Save as variant" prints the result.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { findComponent } from '../src/analyzer/components';
import { fixturePathFor } from '../src/fixtures/fixtureFile';
import { fixtureSourceFor } from '../src/fixtures/fixtureFile';
import { findCandidates } from '../src/props/candidates';
import { moduleOverrides } from '../src/props/overrides';
import { addVariant } from '../src/props/saveVariant';
import { propSchema } from '../src/props/schema';
import { findProjectRoot, PreviewServer } from '../src/runtime/server';
import { panelHtml } from '../src/webview/html';

async function main() {
  const argv = process.argv.slice(2);
  const portIdx = argv.indexOf('--port');
  const port = portIdx === -1 ? 5299 : Number(argv[portIdx + 1]);
  const [fileArg, exportArg] = argv.filter((a, i) => !a.startsWith('--') && (portIdx === -1 || i !== portIdx + 1));
  const file = path.resolve(fileArg);
  const projectRoot = findProjectRoot(file);
  if (!projectRoot) throw new Error(`No Vite project found above ${file}`);
  const component = findComponent(file, exportArg ?? 'default');
  const exportName = component.exportName;

  const server = await PreviewServer.start({ projectRoot, runtimeFile: path.resolve(__dirname, '..', 'media', 'client.js'), log: console.log });
  const url = server.register({ componentFile: file, exportName, displayName: component.displayName, fixtureFile: fixturePathFor(file, exportName) });
  const origin = new URL(url).origin;

  // The extension side of the webview protocol, answered over fetch.
  const shim = `<script>
  window.__posted = [];
  const reply = (m) => window.postMessage(m, '*');
  const api = (p, body) => fetch(p, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  window.acquireVsCodeApi = () => ({
    postMessage: async (m) => {
      window.__posted.push(m);
      if (m.type === 'getSchema') reply({ type: 'schema', ...(await api('/api/schema', {})) });
      if (m.type === 'compileProps') reply({ type: 'compiledProps', seq: m.seq, ...(await api('/api/compile', m)) });
      if (m.type === 'pickExport') reply({ type: 'picked', prop: m.prop, pick: (await api('/api/pick', m)).pick });
      if (m.type === 'saveVariant') { window.__saved = await api('/api/save', m); }
    },
    getState: () => JSON.parse(sessionStorage.getItem('s') || 'null'),
    setState: (s) => sessionStorage.setItem('s', JSON.stringify(s)),
  });
</script>`;
  const html = panelHtml('http://localhost', component.displayName, url, origin).replace('<head>', '<head>' + shim)
    // The harness answers over fetch, which the real webview never does.
    .replace("default-src 'none';", "default-src 'none'; connect-src 'self';");

  http.createServer(async (req, res) => {
    const body = await new Promise<string>((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
    const json = (v: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(v)); };
    try {
      const msg = body ? JSON.parse(body) : {};
      switch (req.url) {
        case '/api/schema': return json({ props: propSchema(findComponent(file, exportName)) });
        case '/api/compile': return json(server.setProps(file, exportName, moduleOverrides(msg.overrides ?? {})));
        case '/api/pick': {
          const list = findCandidates(findComponent(file, exportName), msg.prop, msg.kind, projectRoot);
          const c = list.find((x) => x.matches) ?? list[0];
          return json({ pick: c ? { ...c, rel: path.relative(projectRoot, c.file) } : null });
        }
        case '/api/save': {
          const fixtureFile = fixturePathFor(file, exportName);
          const source = fs.existsSync(fixtureFile) ? fs.readFileSync(fixtureFile, 'utf8') : fixtureSourceFor(component, file).source;
          const next = addVariant({ source, fixtureFile, baseDir: path.dirname(file), name: 'saved', baseVariant: msg.baseVariant, overrides: msg.overrides });
          console.log(next);
          return json({ source: next });
        }
      }
      res.setHeader('Content-Type', 'text/html');
      res.end(html);
    } catch (err) {
      res.statusCode = 500;
      json({ error: String(err) });
    }
  }).listen(port, () => console.log(`Panel: http://localhost:${port}/  (preview ${url})`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
