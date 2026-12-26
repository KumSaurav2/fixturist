/**
 * Preview server process. The extension forks this with `cwd` set to the
 * project root, so Vite and its plugins (Babel plugins, Tailwind, PostCSS,
 * .env loading) resolve paths exactly as they do under `npm run dev`.
 *
 * Protocol (IPC): { id, type: 'start' | 'register' | 'setProps' | 'close', ... } -> { id, ok, result | error }.
 * Log lines are sent as { type: 'log', line }.
 */
import type { Overrides } from '../props/overrides';
import { PreviewServer, type PreviewTarget, type ServerOptions } from './server';

type Request =
  | { id: number; type: 'start'; options: Omit<ServerOptions, 'log'> }
  | { id: number; type: 'register'; target: PreviewTarget }
  | { id: number; type: 'setProps'; componentFile: string; exportName: string; overrides: Overrides }
  | { id: number; type: 'close' };

let server: PreviewServer | undefined;

const send = (msg: unknown) => {
  if (process.connected) process.send?.(msg);
};

process.on('message', async (msg: Request) => {
  try {
    switch (msg.type) {
      case 'start':
        // fork() already sets cwd; be explicit in case a launcher didn't.
        if (process.cwd() !== msg.options.projectRoot) process.chdir(msg.options.projectRoot);
        send({ type: 'log', line: `Preview server process ${process.pid} (Node ${process.versions.node}) in ${process.cwd()}` });
        server = await PreviewServer.start({ ...msg.options, log: (line) => send({ type: 'log', line }) });
        send({ id: msg.id, ok: true, result: { origin: server.origin } });
        break;
      case 'register':
        if (!server) throw new Error('Preview server is not started.');
        send({ id: msg.id, ok: true, result: server.register(msg.target) });
        break;
      case 'setProps':
        if (!server) throw new Error('Preview server is not started.');
        send({ id: msg.id, ok: true, result: server.setProps(msg.componentFile, msg.exportName, msg.overrides) });
        break;
      case 'close':
        await server?.close();
        send({ id: msg.id, ok: true });
        process.exit(0);
    }
  } catch (err) {
    send({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
});

// The extension host went away: don't linger.
process.on('disconnect', () => {
  void Promise.resolve(server?.close()).finally(() => process.exit(0));
});
