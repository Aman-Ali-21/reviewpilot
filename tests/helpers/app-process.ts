import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

// Windows cannot deliver SIGTERM to another process, so the test asks the app to raise it.
const RAISE_SIGNAL_ON_MESSAGE =
  'data:text/javascript,process.on("message",(s)=>process.emit(s,s));process.channel.unref()';

const children: ChildProcess[] = [];

/** Runs an app's entry file as a real process, with only the given environment. */
export function startApp(main: URL, env: Record<string, string>) {
  const child = spawn(
    process.execPath,
    ['--conditions=development', `--import=${RAISE_SIGNAL_ON_MESSAGE}`, fileURLToPath(main)],
    {
      env: { SystemRoot: process.env['SystemRoot'], ...env },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  children.push(child);
  const output: string[] = [];
  child.stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  return {
    output: () => output.join(''),
    /** Resolves to [exit code, signal]. */
    exited: once(child, 'exit'),
    sendSignal: (signal: 'SIGTERM' | 'SIGINT') => child.send(signal),
  };
}

export function killStartedApps(): void {
  for (const child of children.splice(0)) child.kill('SIGKILL');
}

export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP port');
  server.close();
  await once(server, 'close');
  return address.port;
}
