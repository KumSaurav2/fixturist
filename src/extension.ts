import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import { scanComponents } from './analyzer/scan';
import { findComponent } from './analyzer/components';
import { ensureFixtures, fixturePathFor } from './fixtures/fixtureFile';
import { setDepMode } from './fixtures/editDeps';
import { COMPONENT_MODES, HOOK_MODES } from './graph/graph';
import { hashSeed } from './generator/heuristics';
import { findProjectRoot } from './project';
import { RemotePreviewServer } from './runtime/remote';
import { SETUP_FILES } from './runtime/providers';
import { createSetupDraft } from './setup/createSetup';
import { PreviewPanel, type PanelTarget } from './webview/panel';
import { exportedNames, findCandidates } from './props/candidates';
import { moduleOverrides, type Overrides } from './props/overrides';
import { addVariant } from './props/saveVariant';
import { propSchema, type PropKind } from './props/schema';

let output: vscode.OutputChannel;
let statusItem: vscode.StatusBarItem;
let extensionRoot: string;
const servers = new Map<string, Promise<RemotePreviewServer>>();

const log = (line: string) => output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);

function config() {
  const c = vscode.workspace.getConfiguration('fixturist');
  return {
    codeLens: c.get<boolean>('codeLens', true),
    port: c.get<number>('port', 5199),
    seed: c.get<number>('seed', 1),
    globalImports: c.get<string[]>('globalImports', []),
    writeFixtureFiles: c.get<boolean>('writeFixtureFiles', true),
    fakerMap: c.get<Record<string, string>>('fakerMap', {}),
  };
}

// ---------------------------------------------------------------------------
// CodeLens: "▶ Preview · Generate fixtures" above each exported component.

class ComponentLensProvider implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  refresh() {
    this.changed.fire();
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!config().codeLens || /\.(fixture|fixturist)\.tsx?$/.test(doc.fileName)) return [];
    let comps;
    try {
      comps = scanComponents(doc.fileName, doc.getText());
    } catch {
      return [];
    }
    const lenses: vscode.CodeLens[] = [];
    for (const c of comps) {
      const range = new vscode.Range(doc.positionAt(c.start), doc.positionAt(c.start));
      const hasFixtures = fs.existsSync(fixturePathFor(doc.fileName, c.exportName));
      lenses.push(
        new vscode.CodeLens(range, {
          title: '$(play) Preview',
          tooltip: `Preview ${c.displayName} with generated fixtures`,
          command: 'fixturist.preview',
          arguments: [doc.uri, c.exportName],
        }),
        new vscode.CodeLens(range, {
          title: hasFixtures ? 'Edit fixtures' : 'Generate fixtures',
          command: 'fixturist.generateFixtures',
          arguments: [doc.uri, c.exportName],
        }),
      );
    }
    return lenses;
  }
}

// ---------------------------------------------------------------------------
// Helpers

/** Resolves (uri, exportName) from command args, the active editor, or a quick pick. */
async function pickTarget(uri?: unknown, exportNameArg?: unknown): Promise<{ file: string; exportName: string } | undefined> {
  // CodeLens passes (uri, exportName). Menus pass other things in the second slot:
  // the editor title bar passes `{ groupId }`, the Explorer passes the selected Uri[].
  const exportName = typeof exportNameArg === 'string' ? exportNameArg : undefined;
  const fileUri = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
  if (!fileUri || !/\.tsx$/.test(fileUri.fsPath)) {
    void vscode.window.showWarningMessage('Fixturist: open a .tsx component file first.');
    return undefined;
  }
  const doc = await vscode.workspace.openTextDocument(fileUri);
  if (doc.isDirty) await doc.save(); // analysis reads from disk

  if (exportName) return { file: fileUri.fsPath, exportName };

  const comps = scanComponents(doc.fileName, doc.getText());
  if (comps.length === 0) {
    void vscode.window.showWarningMessage(`Fixturist: no exported React components found in ${path.basename(fileUri.fsPath)}.`);
    return undefined;
  }
  if (comps.length === 1) return { file: fileUri.fsPath, exportName: comps[0].exportName };

  // Prefer the component under the cursor.
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.uri.toString() === fileUri.toString()) {
    const offset = doc.offsetAt(editor.selection.active);
    const above = comps.filter((c) => c.start <= offset).pop();
    if (above && !uri) return { file: fileUri.fsPath, exportName: above.exportName };
  }
  const pick = await vscode.window.showQuickPick(
    comps.map((c) => ({ label: c.displayName, description: c.exportName === 'default' ? 'default export' : undefined, exportName: c.exportName })),
    { placeHolder: 'Which component?' },
  );
  return pick && { file: fileUri.fsPath, exportName: pick.exportName };
}

function getServer(projectRoot: string): Promise<RemotePreviewServer> {
  const existing = servers.get(projectRoot);
  if (existing) return existing;
  const cfg = config();
  const server = Promise.resolve(
    vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Fixturist: starting preview server…' },
      () =>
        RemotePreviewServer.start({
          workerFile: path.join(extensionRoot, 'dist', 'worker.js'),
          projectRoot,
          runtimeFile: path.join(extensionRoot, 'media', 'client.js'),
          port: cfg.port,
          globalImports: cfg.globalImports,
          graph: { seed: cfg.seed, fakerMap: cfg.fakerMap },
          log,
          // Crashed or killed: forget it so the next preview starts a fresh one.
          onExit: () => {
            servers.delete(projectRoot);
            void updateStatus();
          },
        }),
    ),
  );
  servers.set(projectRoot, server);
  server.then(updateStatus, () => servers.delete(projectRoot));
  return server;
}

async function updateStatus() {
  const live = await Promise.all([...servers.values()].map((p) => p.catch(() => undefined)));
  const running = live.filter((s): s is RemotePreviewServer => !!s);
  if (running.length === 0) {
    statusItem.hide();
    return;
  }
  statusItem.text = `$(broadcast) Fixturist ${running.map((s) => new URL(s.origin).port).join(', ')}`;
  statusItem.tooltip = `Preview server${running.length > 1 ? 's' : ''} running:\n${running.map((s) => `${s.origin} — ${s.projectRoot}`).join('\n')}\nClick to stop.`;
  statusItem.show();
}

async function stopServers() {
  PreviewPanel.disposeAll();
  const all = [...servers.values()];
  servers.clear();
  await Promise.all(all.map((p) => p.then((s) => s.close()).catch(() => undefined)));
  await updateStatus();
}

function openFile(file: string) {
  void vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: vscode.ViewColumn.One, preview: false });
}

function reportError(action: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  log(`${action} failed: ${err instanceof Error && err.stack ? err.stack : message}`);
  void vscode.window.showErrorMessage(`Fixturist: ${action} failed — ${message}`, 'Show log').then((choice) => {
    if (choice) output.show(true);
  });
}

// ---------------------------------------------------------------------------
// Commands

async function preview(uri?: vscode.Uri, exportName?: string) {
  const target = await pickTarget(uri, exportName);
  if (!target) return;
  try {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(target.file));
    const projectRoot = findProjectRoot(target.file, folder?.uri.fsPath);
    if (!projectRoot) {
      throw new Error('no Vite project found above this file. Fixturist v0.1 supports Vite projects (CRA support is planned).');
    }
    const cfg = config();
    const component = findComponent(target.file, target.exportName);
    // With writeFixtureFiles off, the server generates fixtures in memory when no file exists.
    const gen = cfg.writeFixtureFiles
      ? ensureFixtures(target.file, target.exportName, { seed: cfg.seed, fakerMap: cfg.fakerMap })
      : { fixtureFile: fixturePathFor(target.file, target.exportName), written: false, variants: [] as string[] };
    if (gen.written) log(`Generated ${path.relative(projectRoot, gen.fixtureFile)} (${gen.variants.join(', ')})`);
    lensProvider.refresh();

    const server = await getServer(projectRoot);
    const url = await server.register({
      componentFile: target.file,
      exportName: target.exportName,
      displayName: component.displayName,
      fixtureFile: gen.fixtureFile,
    });
    const panelTarget: PanelTarget = {
      key: hashSeed(target.file, target.exportName).toString(36),
      displayName: component.displayName,
      componentFile: target.file,
      exportName: target.exportName,
      fixtureFile: gen.fixtureFile,
      projectRoot,
      url,
    };
    const ensureFixtureFile = () => {
      if (fs.existsSync(gen.fixtureFile)) return;
      ensureFixtures(target.file, target.exportName, { seed: cfg.seed, fakerMap: cfg.fakerMap });
      lensProvider.refresh();
    };
    await PreviewPanel.show(panelTarget, {
      openFile: (file) => {
        // "Edit fixtures" with writeFixtureFiles off: create the file on first use.
        if (file === gen.fixtureFile && !fs.existsSync(file)) {
          try {
            ensureFixtures(target.file, target.exportName, { seed: cfg.seed, fakerMap: cfg.fakerMap });
            lensProvider.refresh();
          } catch (err) {
            reportError('Generating fixtures', err);
            return;
          }
        }
        openFile(file);
      },
      regenerate: async (t) => {
        await regenerate(vscode.Uri.file(t.componentFile), target.exportName, false);
        PreviewPanel.reloadAll();
      },
      setDep: (t, key, mode) => setDep(t.fixtureFile, key, mode),
      schema: (t) => propSchema(findComponent(t.componentFile, t.exportName)),
      compileProps: async (t, overrides) => {
        const code = moduleOverrides(overrides);
        if (Object.keys(code).length === 0) return { errors: {} };
        return (await getServer(t.projectRoot)).setProps(t.componentFile, t.exportName, code);
      },
      pickExport: (t, prop, kind) => pickExport(t, prop, kind),
      saveVariant: async (t, baseVariant, overrides) => {
        try {
          ensureFixtureFile();
        } catch (err) {
          reportError('Generating fixtures', err);
          return undefined;
        }
        return saveVariant(t, baseVariant, overrides);
      },
    });
  } catch (err) {
    reportError('Preview', err);
  }
}

/** Rewrites a file through its open document if there is one, so unsaved edits aren't clobbered. */
async function rewriteFile(file: string, change: (source: string) => string) {
  const uri = vscode.Uri.file(file);
  const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === file);
  if (open) {
    const next = change(open.getText());
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(open.positionAt(0), open.positionAt(open.getText().length)), next);
    await vscode.workspace.applyEdit(edit);
    await open.save();
  } else {
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')), 'utf8');
  }
}

/** Writes `deps[key] = mode` into a fixture file; Vite reloads the preview when it changes. */
async function setDep(fixtureFile: string, key: string, mode: string) {
  if (![...COMPONENT_MODES, ...HOOK_MODES].includes(mode as never)) return;
  try {
    await rewriteFile(fixtureFile, (source) => setDepMode(source, key, mode));
    log(`${path.basename(fixtureFile)}: ${key} -> ${mode}`);
  } catch (err) {
    reportError('Updating dependency', err);
  }
}

/**
 * Quick pick of project exports for a prop: functions for callbacks, components otherwise.
 * It opens with exports from the component's own imports (type-checked, so the ones that fit
 * come first); typing searches the whole project through the editor's workspace symbols.
 */
async function pickExport(t: PanelTarget, prop: string, kind: PropKind) {
  const wantComponent = kind !== 'function';
  type Item = vscode.QuickPickItem & { file?: string; exportName?: string; name?: string };
  const icon = wantComponent ? '$(symbol-class)' : '$(symbol-function)';
  const toItem = (c: { file: string; exportName: string; name: string }): Item => ({
    label: `${icon} ${c.name}`,
    description: path.relative(t.projectRoot, c.file) + (c.exportName === 'default' ? ' (default export)' : ''),
    file: c.file,
    exportName: c.exportName,
    name: c.name,
  });
  const qp = vscode.window.createQuickPick<Item>();
  qp.title = `${t.displayName} › ${prop}: pick a ${wantComponent ? 'component' : 'function'}`;
  qp.placeholder = 'Type a name to search the whole project';
  qp.matchOnDescription = true;
  qp.busy = true;
  qp.show();
  // Let the quick pick paint before the (synchronous) type analysis starts.
  await new Promise((r) => setTimeout(r, 30));

  let nearby: Item[] = [];
  try {
    const candidates = findCandidates(findComponent(t.componentFile, t.exportName), prop, kind, t.projectRoot);
    const fits = candidates.filter((c) => c.matches);
    const others = candidates.filter((c) => !c.matches);
    if (fits.length) nearby.push({ label: kind === 'node' || kind === 'element' ? 'Nearby · renders without required props' : `Nearby · fits the type of ${prop}`, kind: vscode.QuickPickItemKind.Separator }, ...fits.map(toItem));
    if (others.length) nearby.push({ label: 'Nearby · other', kind: vscode.QuickPickItemKind.Separator }, ...others.map(toItem));
  } catch (err) {
    log(`Listing exports failed: ${err instanceof Error ? err.stack : err}`);
    nearby = [];
  }
  const seen = new Set(nearby.filter((i) => i.file).map((i) => `${i.file}#${i.exportName}`));
  qp.items = nearby;
  qp.busy = false;

  // Project-wide search by name, through the TypeScript server's symbol index.
  const kinds = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Variable, vscode.SymbolKind.Constant, vscode.SymbolKind.Class]);
  let searchSeq = 0;
  let timer: NodeJS.Timeout | undefined;
  qp.onDidChangeValue((value) => {
    clearTimeout(timer);
    const query = value.trim();
    if (query.length < 2) {
      qp.items = nearby;
      return;
    }
    timer = setTimeout(async () => {
      const seq = ++searchSeq;
      qp.busy = true;
      let found: Item[] = [];
      try {
        const symbols = (await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', query)) ?? [];
        const keys = new Set<string>();
        for (const sym of symbols) {
          const file = sym.location.uri.fsPath;
          if (!kinds.has(sym.kind) || !/\.[jt]sx?$/.test(file) || file.endsWith('.d.ts')) continue;
          if (/[\\/]node_modules[\\/]/.test(file) || path.relative(t.projectRoot, file).startsWith('..')) continue;
          if (wantComponent ? !/^[A-Z]/.test(sym.name) : !/^[a-z_$]/.test(sym.name) || /^use[A-Z0-9]/.test(sym.name)) continue;
          if (wantComponent && !/\.[jt]sx$/.test(file)) continue;
          const exportName = exportedNames(file).get(sym.name);
          if (!exportName) continue;
          const key = `${file}#${exportName}`;
          if (seen.has(key) || keys.has(key)) continue;
          keys.add(key);
          found.push(toItem({ file, exportName, name: sym.name }));
          if (found.length >= 200) break;
        }
      } catch (err) {
        log(`Workspace symbol search failed: ${err instanceof Error ? err.message : err}`);
        found = [];
      }
      if (seq !== searchSeq) return;
      qp.items = [...nearby, ...(found.length ? [{ label: 'Project', kind: vscode.QuickPickItemKind.Separator } as Item, ...found] : [])];
      qp.busy = false;
    }, 150);
  });

  const picked = await new Promise<Item | undefined>((resolve) => {
    qp.onDidAccept(() => resolve(qp.selectedItems[0]));
    qp.onDidHide(() => resolve(undefined));
  });
  clearTimeout(timer);
  qp.dispose();
  if (!picked?.file || !picked.exportName) return undefined;
  return { file: picked.file, exportName: picked.exportName, name: picked.name ?? picked.exportName, rel: path.relative(t.projectRoot, picked.file) };
}

/** Asks for a name and adds the Props tab's values as a variant in the fixture file. */
async function saveVariant(t: PanelTarget, baseVariant: string, overrides: Overrides): Promise<string | undefined> {
  const name = await vscode.window.showInputBox({
    title: `Save ${t.displayName}'s props as a variant`,
    prompt: `Based on "${baseVariant}", with ${Object.keys(overrides).join(', ')} changed. Saved in ${path.basename(t.fixtureFile)}.`,
    placeHolder: 'Variant name, e.g. with long title',
    validateInput: (v) => (v.trim() ? undefined : 'Enter a name'),
  });
  if (!name?.trim()) return undefined;
  try {
    await rewriteFile(t.fixtureFile, (source) =>
      addVariant({ source, fixtureFile: t.fixtureFile, baseDir: path.dirname(t.componentFile), name: name.trim(), baseVariant, overrides }),
    );
    log(`${path.basename(t.fixtureFile)}: added variant "${name.trim()}"`);
    return name.trim();
  } catch (err) {
    reportError('Saving the variant', err);
    return undefined;
  }
}

/** Creates (or opens) fixturist.preview.tsx in the project root, pre-filled from the project. */
async function createSetupFile(uri?: unknown) {
  const from =
    (uri instanceof vscode.Uri ? uri.fsPath : undefined) ??
    vscode.window.activeTextEditor?.document.uri.fsPath ??
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!from) {
    void vscode.window.showWarningMessage('Fixturist: open a file in your project first.');
    return;
  }
  const projectRoot = findProjectRoot(fs.existsSync(from) && fs.statSync(from).isDirectory() ? path.join(from, 'x') : from);
  if (!projectRoot) {
    void vscode.window.showWarningMessage('Fixturist: no Vite project found for this file.');
    return;
  }
  const existing = SETUP_FILES.map((f) => path.join(projectRoot, f)).find((f) => fs.existsSync(f));
  if (existing) {
    openFile(existing);
    return;
  }
  try {
    const draft = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Fixturist: looking for global styles and theme…' },
      async () => createSetupDraft(projectRoot),
    );
    const file = path.join(projectRoot, 'fixturist.preview.tsx');
    fs.writeFileSync(file, draft.source, 'utf8');
    log(`Created ${file}: ${draft.notes.join('; ')}`);
    openFile(file);
    PreviewPanel.reloadAll();
    void vscode.window.showInformationMessage(`Fixturist: created fixturist.preview.tsx — ${draft.notes.join('; ')}. Review it, then previews pick it up on reload.`);
  } catch (err) {
    reportError('Creating the preview setup file', err);
  }
}

async function generateFixtures(uri?: vscode.Uri, exportName?: string) {
  const target = await pickTarget(uri, exportName);
  if (!target) return;
  try {
    const cfg = config();
    const gen = ensureFixtures(target.file, target.exportName, { seed: cfg.seed, fakerMap: cfg.fakerMap });
    if (gen.written) log(`Generated ${gen.fixtureFile} (${gen.variants.join(', ')})`);
    lensProvider.refresh();
    openFile(gen.fixtureFile);
  } catch (err) {
    reportError('Generating fixtures', err);
  }
}

async function regenerate(uri?: vscode.Uri, exportName?: string, open = true) {
  const target = await pickTarget(uri, exportName);
  if (!target) return;
  const fixtureFile = fixturePathFor(target.file, target.exportName);
  if (fs.existsSync(fixtureFile)) {
    const ok = await vscode.window.showWarningMessage(
      `Overwrite ${path.basename(fixtureFile)}? Hand edits in it will be lost.`,
      { modal: true },
      'Overwrite',
    );
    if (ok !== 'Overwrite') return;
  }
  try {
    const cfg = config();
    const gen = ensureFixtures(target.file, target.exportName, { seed: cfg.seed, fakerMap: cfg.fakerMap, overwrite: true });
    log(`Regenerated ${gen.fixtureFile} (${gen.variants.join(', ')})`);
    lensProvider.refresh();
    if (open) openFile(gen.fixtureFile);
  } catch (err) {
    reportError('Regenerating fixtures', err);
  }
}

// ---------------------------------------------------------------------------

const lensProvider = new ComponentLensProvider();

export function activate(context: vscode.ExtensionContext) {
  extensionRoot = context.extensionPath;
  output = vscode.window.createOutputChannel('Fixturist');
  log(`Fixturist ${context.extension?.packageJSON?.version ?? ''} activated`);
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = 'fixturist.stopServer';

  context.subscriptions.push(
    output,
    statusItem,
    vscode.languages.registerCodeLensProvider({ language: 'typescriptreact', scheme: 'file' }, lensProvider),
    vscode.commands.registerCommand('fixturist.preview', preview),
    vscode.commands.registerCommand('fixturist.generateFixtures', generateFixtures),
    vscode.commands.registerCommand('fixturist.regenerateFixtures', (uri?: vscode.Uri, name?: string) => regenerate(uri, name)),
    vscode.commands.registerCommand('fixturist.stopServer', stopServers),
    vscode.commands.registerCommand('fixturist.createSetupFile', createSetupFile),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('fixturist')) lensProvider.refresh();
    }),
    // Fixture files appearing/disappearing changes the lens title.
    vscode.workspace.onDidCreateFiles(() => lensProvider.refresh()),
    vscode.workspace.onDidDeleteFiles(() => lensProvider.refresh()),
  );
}

export async function deactivate() {
  await stopServers();
}
