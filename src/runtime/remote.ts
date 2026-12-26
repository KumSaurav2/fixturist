import { fork, type ChildProcess } from 'node:child_process';
import type { Overrides } from '../props/overrides';
import type { PreviewTarget, PropsModule, ServerOptions } from './server';

export interface RemoteOptions extends Omit<ServerOptions, 'log'> {
  /** Path to the bundled worker (dist/worker.js). */
  workerFile: string;
  log: (line: string) => void;
  /** Called if the server process exits on its own (crash, killed). */
  onExit?: (code: number | null) => void;
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Handle to a preview server running in its own Node process, started in the
 * project folder. Same surface as PreviewServer, but async.
 */
export class RemotePreviewServer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closing = false;

  /** Preview server URL, e.g. http://localhost:5199 (set once started). */
  origin = '';

  private constructor(
    private readonly child: ChildProcess,
    readonly projectRoot: string,
  ) {}

  static async start(opts: RemoteOptions): Promise<RemotePreviewServer> {
    const { workerFile, log, onExit, ...options } = opts;
    const child = fork(workerFile, [], {
      cwd: options.projectRoot,
      // VS Code's own runtime doubles as Node when this is set.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      execArgv: [],
    });
    const forward = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) log(`[vite] ${line}`);
    };
    child.stdout?.on('data', forward);
    child.stderr?.on('data', forward);

    const server = new RemotePreviewServer(child, options.projectRoot);
    child.on('message', (msg: any) => server.onMessage(msg, log));
    child.on('exit', (code) => {
      server.failAll(new Error(`Preview server process exited (code ${code}). See the Fixturist output for details.`));
      if (!server.closing) {
        log(`Preview server for ${options.projectRoot} stopped (code ${code}).`);
        onExit?.(code);
      }
    });

    try {
      ({ origin: server.origin } = await server.request<{ origin: string }>({ type: 'start', options }, 120_000));
    } catch (err) {
      server.closing = true;
      child.kill();
      throw err;
    }
    return server;
  }

  /** Registers a component and returns its preview URL. */
  register(target: PreviewTarget): Promise<string> {
    return this.request<string>({ type: 'register', target }, 30_000);
  }

  /** Compiles typed-code / codebase prop values; see PreviewServer.setProps. */
  setProps(componentFile: string, exportName: string, overrides: Overrides): Promise<PropsModule> {
    return this.request<PropsModule>({ type: 'setProps', componentFile, exportName, overrides }, 30_000);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    if (this.child.exitCode !== null) return;
    try {
      await this.request({ type: 'close' }, 5_000);
    } catch {
      /* exiting anyway */
    }
    if (this.child.exitCode === null) this.child.kill();
  }

  private request<T>(msg: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Preview server did not answer "${msg.type}" within ${timeoutMs / 1000}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.send({ ...msg, id }, (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      });
    });
  }

  private onMessage(msg: any, log: (line: string) => void) {
    if (msg?.type === 'log') {
      log(String(msg.line));
      return;
    }
    const p = this.pending.get(msg?.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else {
      const err = new Error(msg.error);
      if (msg.stack) err.stack = msg.stack;
      p.reject(err);
    }
  }

  private failAll(err: Error) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}
