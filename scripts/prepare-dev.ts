// First half of `pnpm dev`: makes sure .env exists and that Postgres and Redis are healthy.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureEnvFile } from './ensure-env-file.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (ensureEnvFile(root) === 'created') console.log('Created .env from .env.example');

const engine = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
  stdio: 'ignore',
});
if (engine.error) fail('Docker was not found. Install Docker Desktop, then run pnpm dev again.');
if (engine.status !== 0) fail('Docker is not running. Start it, then run pnpm dev again.');

const services = spawnSync('docker', ['compose', 'up', '--detach', '--wait'], {
  cwd: root,
  stdio: 'inherit',
});
if (services.status !== 0) fail('Postgres or Redis did not start. See the messages above.');
