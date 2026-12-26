/**
 * Runs Fixturist's generator over every component in a project without writing
 * anything into it: fixtures are generated in memory and type-checked against
 * the project's own types through an in-memory overlay.
 *
 *   tsx scripts/audit.ts <projectRoot> [--dir src/Events] [--limit 200] [--out report.json]
 *
 * Prints a summary (crashes, type errors grouped by kind, slowest, largest).
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { analyzeFile } from '../src/analyzer/components';
import { analysisOptions, pinProgram } from '../src/analyzer/program';
import { fixtureSourceFor } from '../src/fixtures/fixtureFile';
import { findProjectRoot } from '../src/project';

interface Row {
  file: string;
  exportName: string;
  ms: number;
  bytes: number;
  variants: number;
  deps: number;
  error?: string;
  diagnostics?: string[];
}

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const projectRoot = path.resolve(args[0]);
const dir = path.resolve(projectRoot, flag('--dir') ?? 'src');
const limit = Number(flag('--limit') ?? Infinity);
const out = flag('--out');
const skip = /(\.test|\.spec|\.stories|\.fixture|\.d)\.tsx?$|[\\/](__mocks__|__tests__|cypress|e2e|node_modules)[\\/]/;

function listTsx(root: string): string[] {
  const res: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
      } else if (p.endsWith('.tsx') && !skip.test(p)) res.push(p);
    }
  };
  walk(root);
  return res.sort();
}

/** Turns a diagnostic into a category: identifiers and literals blanked out. */
function category(msg: string): string {
  return msg
    .split('\n')[0]
    .replace(/'[^']*'/g, "'…'")
    .replace(/"[^"]*"/g, '"…"')
    .slice(0, 160);
}

const t0 = Date.now();
const files = listTsx(dir).slice(0, limit);
const { options } = analysisOptions(files[0]);
console.log(`Building program for ${files.length} files…`);
const program = ts.createProgram({ rootNames: files, options });
pinProgram(program);
console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)}s, ${program.getSourceFiles().length} source files`);

const rows: Row[] = [];
const virtual = new Map<string, string>();
const rowByFixture = new Map<string, Row>();
const appRoot = findProjectRoot(files[0]) ?? projectRoot;

let done = 0;
for (const file of files) {
  let comps: ReturnType<typeof analyzeFile> = [];
  try {
    comps = analyzeFile(file);
  } catch (err) {
    rows.push({ file, exportName: '*', ms: 0, bytes: 0, variants: 0, deps: 0, error: `analyze: ${(err as Error).message}` });
  }
  for (const c of comps) {
    const start = Date.now();
    const row: Row = { file, exportName: c.exportName, ms: 0, bytes: 0, variants: 0, deps: 0 };
    try {
      const { fixtureFile, source, variants, graph } = fixtureSourceFor(c, file);
      row.bytes = source.length;
      row.variants = variants.length;
      row.deps = graph?.deps.length ?? 0;
      // Two components may map to the same path only if names collide; keep the first.
      if (!virtual.has(fixtureFile)) {
        virtual.set(fixtureFile, source);
        rowByFixture.set(fixtureFile, row);
      }
    } catch (err) {
      row.error = `${(err as Error).message}\n${((err as Error).stack ?? '').split('\n').slice(1, 4).join('\n')}`;
    }
    row.ms = Date.now() - start;
    rows.push(row);
  }
  if (++done % 250 === 0) console.log(`  generated ${done}/${files.length} files (${rows.length} components)`);
}
const genSeconds = (Date.now() - t0) / 1000;

// Type-check generated fixtures against the real code, via an in-memory overlay.
console.log(`Type-checking ${virtual.size} fixture files…`);
const host = ts.createCompilerHost(options, true);
const readFile = host.readFile.bind(host);
const fileExists = host.fileExists.bind(host);
const getSourceFile = host.getSourceFile.bind(host);
const reuse = new Map(program.getSourceFiles().map((sf) => [sf.fileName, sf]));
host.readFile = (f) => virtual.get(path.resolve(f)) ?? readFile(f);
host.fileExists = (f) => virtual.has(path.resolve(f)) || fileExists(f);
host.getSourceFile = (f, lang, onError, create) => {
  const v = virtual.get(path.resolve(f));
  if (v !== undefined) return ts.createSourceFile(f, v, lang, true, ts.ScriptKind.TS);
  return reuse.get(f) ?? getSourceFile(f, lang, onError, create);
};
const check = ts.createProgram({ rootNames: [...virtual.keys()], options, host, oldProgram: program });
const categories = new Map<string, { count: number; examples: string[] }>();
for (const [fixtureFile, row] of rowByFixture) {
  const sf = check.getSourceFile(fixtureFile);
  if (!sf) continue;
  const diags = [...check.getSyntacticDiagnostics(sf), ...check.getSemanticDiagnostics(sf)];
  if (diags.length === 0) continue;
  row.diagnostics = diags.map((d) => {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    const line = d.start !== undefined ? sf.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
    const cat = category(msg);
    const entry = categories.get(cat) ?? { count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 3) entry.examples.push(`${path.relative(appRoot, fixtureFile)}:${line}  ${msg.split('\n').slice(0, 3).join(' | ').slice(0, 300)}`);
    categories.set(cat, entry);
    return `${line}: ${msg}`;
  });
}
const total = (Date.now() - t0) / 1000;

const comps = rows.filter((r) => r.exportName !== '*');
const crashed = rows.filter((r) => r.error);
const withDiag = comps.filter((r) => r.diagnostics?.length);
console.log('\n================ Fixturist audit ================');
console.log(`files ${files.length} · components ${comps.length} · generate ${genSeconds.toFixed(1)}s · total ${total.toFixed(1)}s`);
console.log(`crashed ${crashed.length} · fixtures with type errors ${withDiag.length} (${((withDiag.length / Math.max(1, comps.length)) * 100).toFixed(1)}%)`);

const crashCats = new Map<string, Row[]>();
for (const r of crashed) {
  const k = category(r.error!.split('\n')[0]);
  crashCats.set(k, [...(crashCats.get(k) ?? []), r]);
}
if (crashCats.size) console.log('\n-- crashes --');
for (const [k, rs] of [...crashCats].sort((a, b) => b[1].length - a[1].length).slice(0, 15)) {
  console.log(`${String(rs.length).padStart(5)}  ${k}`);
  console.log(`       e.g. ${path.relative(appRoot, rs[0].file)}#${rs[0].exportName}\n       ${rs[0].error!.split('\n').slice(1, 3).join('\n       ')}`);
}
console.log('\n-- type errors in generated fixtures --');
for (const [k, v] of [...categories].sort((a, b) => b[1].count - a[1].count).slice(0, 25)) {
  console.log(`${String(v.count).padStart(5)}  ${k}`);
  for (const e of v.examples.slice(0, 2)) console.log(`       ${e}`);
}
const pct = (arr: number[], p: number) => arr.sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))] ?? 0;
const times = comps.map((r) => r.ms);
const sizes = comps.map((r) => r.bytes);
console.log(`\n-- time per component: p50 ${pct([...times], 0.5)}ms p95 ${pct([...times], 0.95)}ms max ${Math.max(0, ...times)}ms`);
console.log(`-- fixture size: p50 ${pct([...sizes], 0.5)}B p95 ${pct([...sizes], 0.95)}B max ${Math.max(0, ...sizes)}B`);
for (const r of [...comps].sort((a, b) => b.bytes - a.bytes).slice(0, 5)) {
  console.log(`   ${String(r.bytes).padStart(8)}B ${String(r.ms).padStart(6)}ms deps ${String(r.deps).padStart(3)}  ${path.relative(appRoot, r.file)}#${r.exportName}`);
}
if (out) {
  fs.writeFileSync(out, JSON.stringify({ rows, categories: Object.fromEntries(categories) }, null, 2));
  console.log(`\nFull report: ${out}`);
}
