import * as vscode from 'vscode';
import path from 'node:path';
import { panelHtml } from './html';
import type { Overrides } from '../props/overrides';
import type { PropKind, PropSchema } from '../props/schema';

export interface PanelTarget {
  key: string;
  displayName: string;
  componentFile: string;
  exportName: string;
  fixtureFile: string;
  /** Root of the Vite project; dependency paths are relative to it. */
  projectRoot: string;
  /** Preview URL on the local Vite server. */
  url: string;
}

export interface PanelHandlers {
  openFile(file: string): void;
  regenerate(target: PanelTarget): Promise<void>;
  /** Saves a dependency mode into the fixture file (the preview then reloads). */
  setDep(target: PanelTarget, key: string, mode: string): Promise<void>;
  /** The component's props, for the Props tab. */
  schema(target: PanelTarget): PropSchema[];
  /** Compiles typed-code and codebase prop values; returns the module the preview imports. */
  compileProps(target: PanelTarget, overrides: Overrides): Promise<{ module?: string; errors: Record<string, string> }>;
  /** Lets the user pick a project export for a prop. */
  pickExport(target: PanelTarget, prop: string, kind: PropKind): Promise<{ file: string; exportName: string; name: string; rel: string } | undefined>;
  /** Saves the props as a new variant in the fixture file; returns its name. */
  saveVariant(target: PanelTarget, baseVariant: string, overrides: Overrides): Promise<string | undefined>;
}

/** One webview panel per previewed component. */
export class PreviewPanel {
  private static readonly panels = new Map<string, PreviewPanel>();

  static async show(target: PanelTarget, handlers: PanelHandlers): Promise<void> {
    const existing = PreviewPanel.panels.get(target.key);
    if (existing) {
      existing.target = target;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      void existing.panel.webview.postMessage({ type: 'reload' });
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'fixturist.preview',
      `Preview: ${target.displayName}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const instance = new PreviewPanel(panel, target, handlers);
    PreviewPanel.panels.set(target.key, instance);
    await instance.render();
  }

  static reloadAll(): void {
    for (const p of PreviewPanel.panels.values()) void p.panel.webview.postMessage({ type: 'reload' });
  }

  static disposeAll(): void {
    for (const p of [...PreviewPanel.panels.values()]) p.panel.dispose();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private target: PanelTarget,
    private readonly handlers: PanelHandlers,
  ) {
    panel.iconPath = new vscode.ThemeIcon('preview');
    panel.onDidDispose(() => PreviewPanel.panels.delete(target.key));
    panel.webview.onDidReceiveMessage(async (msg) => {
      switch (msg?.type) {
        case 'openFixture':
          handlers.openFile(this.target.fixtureFile);
          break;
        case 'openComponent':
          handlers.openFile(this.target.componentFile);
          break;
        case 'openInBrowser':
          void vscode.env.openExternal(vscode.Uri.parse(this.target.url));
          break;
        case 'regenerate':
          await handlers.regenerate(this.target);
          break;
        case 'setDep':
          if (typeof msg.key === 'string' && typeof msg.mode === 'string') {
            await handlers.setDep(this.target, msg.key, msg.mode);
          }
          break;
        case 'getSchema': {
          let props: PropSchema[] = [];
          let error: string | undefined;
          try {
            props = handlers.schema(this.target);
          } catch (err) {
            error = `Could not read the props: ${err instanceof Error ? err.message : err}`;
          }
          void this.post({ type: 'schema', props, error });
          break;
        }
        case 'compileProps':
          try {
            const result = await handlers.compileProps(this.target, msg.overrides ?? {});
            void this.post({ type: 'compiledProps', seq: msg.seq, ...result });
          } catch (err) {
            void this.post({ type: 'compiledProps', seq: msg.seq, errors: {}, error: err instanceof Error ? err.message : String(err) });
          }
          break;
        case 'pickExport':
          if (typeof msg.prop === 'string') {
            const pick = await handlers.pickExport(this.target, msg.prop, msg.kind);
            void this.post({ type: 'picked', prop: msg.prop, pick: pick ?? null });
          }
          break;
        case 'saveVariant':
          if (msg.overrides && typeof msg.overrides === 'object') {
            const name = await handlers.saveVariant(this.target, String(msg.baseVariant ?? 'default'), msg.overrides);
            if (name) void this.post({ type: 'savedVariant', name });
          }
          break;
        case 'openDep':
          if (typeof msg.file === 'string' && !msg.file.split(/[\\/]/).includes('..')) {
            handlers.openFile(path.join(this.target.projectRoot, msg.file));
          }
          break;
      }
    });
  }

  private post(msg: unknown) {
    return this.panel.webview.postMessage(msg);
  }

  private async render(): Promise<void> {
    // Maps localhost to a reachable address in remote / Codespaces setups.
    const external = await vscode.env.asExternalUri(vscode.Uri.parse(this.target.url));
    const src = external.toString(true);
    const origin = new URL(src).origin;
    this.panel.webview.html = panelHtml(this.panel.webview.cspSource, this.target.displayName, src, origin);
  }
}

