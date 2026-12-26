/**
 * Minimal stand-in for the `vscode` module, enough to run activate() and the
 * commands in Node. Records what the extension does so tests can assert on it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const recorded = {
  commands: new Map<string, (...args: any[]) => any>(),
  lensProviders: [] as any[],
  panels: [] as Array<{ title: string; webview: any; disposed: boolean }>,
  shownDocuments: [] as string[],
  errors: [] as string[],
  warnings: [] as string[],
  config: {} as Record<string, unknown>,
};

export class EventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];
  event = (fn: (e: T) => void) => {
    this.listeners.push(fn);
    return { dispose() {} };
  };
  fire(e: T) {
    this.listeners.forEach((l) => l(e));
  }
}

export class Uri {
  private constructor(readonly scheme: string, readonly fsPath: string, private readonly raw: string) {}
  static file(p: string) {
    return new Uri('file', path.resolve(p), pathToFileURL(path.resolve(p)).href);
  }
  static parse(s: string) {
    return new Uri(new URL(s).protocol.replace(':', ''), '', s);
  }
  toString() {
    return this.raw;
  }
}

export class Position {
  constructor(readonly line: number, readonly character: number) {}
}
export class Range {
  constructor(readonly start: Position, readonly end: Position) {}
}
export class CodeLens {
  constructor(readonly range: Range, readonly command?: { title: string; command: string; arguments?: unknown[] }) {}
}
export class ThemeIcon {
  constructor(readonly id: string) {}
}

export const ViewColumn = { One: 1, Beside: -2 };
export const ProgressLocation = { Window: 10 };
export const StatusBarAlignment = { Left: 1, Right: 2 };

function textDocument(fileName: string) {
  const text = fs.readFileSync(fileName, 'utf8');
  return {
    fileName,
    uri: Uri.file(fileName),
    isDirty: false,
    save: async () => true,
    getText: () => text,
    positionAt: (offset: number) => {
      const before = text.slice(0, offset).split('\n');
      return new Position(before.length - 1, before[before.length - 1].length);
    },
    offsetAt: () => 0,
  };
}

const disposable = { dispose() {} };

export class WorkspaceEdit {}

export const workspace = {
  textDocuments: [] as unknown[],
  getConfiguration: () => ({ get: (key: string, def: unknown) => (key in recorded.config ? recorded.config[key] : def) }),
  openTextDocument: async (uri: Uri) => textDocument(uri.fsPath),
  getWorkspaceFolder: () => undefined,
  onDidChangeConfiguration: () => disposable,
  onDidCreateFiles: () => disposable,
  onDidDeleteFiles: () => disposable,
};

export const window = {
  activeTextEditor: undefined as any,
  createOutputChannel: () => ({ appendLine: (l: string) => process.env.FIXTURIST_DEBUG && console.log(l), show() {}, dispose() {} }),
  createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {}, text: '', tooltip: '', command: '' }),
  withProgress: (_opts: unknown, task: () => Promise<unknown>) => task(),
  showQuickPick: async (items: any[]) => items[0],
  showTextDocument: async (uri: Uri) => {
    recorded.shownDocuments.push(uri.fsPath);
  },
  showErrorMessage: async (m: string) => {
    recorded.errors.push(m);
    return undefined;
  },
  showWarningMessage: async (m: string) => {
    recorded.warnings.push(m);
    return 'Overwrite';
  },
  createWebviewPanel: (_type: string, title: string) => {
    const onMessage = new EventEmitter<any>();
    const onDispose = new EventEmitter<void>();
    const panel = {
      title,
      disposed: false,
      iconPath: undefined,
      webview: {
        html: '',
        cspSource: 'vscode-resource:',
        posted: [] as unknown[],
        postMessage: async (m: unknown) => panel.webview.posted.push(m),
        onDidReceiveMessage: onMessage.event,
        /** Test helper: simulate a message from the webview. */
        receive: (m: unknown) => onMessage.fire(m),
      },
      reveal() {},
      onDidDispose: onDispose.event,
      dispose() {
        panel.disposed = true;
        onDispose.fire();
      },
    };
    recorded.panels.push(panel as any);
    return panel;
  },
};

export const languages = {
  registerCodeLensProvider: (_sel: unknown, provider: unknown) => {
    recorded.lensProviders.push(provider);
    return disposable;
  },
};

export const commands = {
  registerCommand: (id: string, fn: (...args: any[]) => any) => {
    recorded.commands.set(id, fn);
    return disposable;
  },
};

export const env = {
  asExternalUri: async (uri: Uri) => uri,
  openExternal: async () => true,
};
