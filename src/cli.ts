import path from 'node:path';
import { loadConfig } from './config.ts';
import { openDatabase } from './database.ts';
import { createFolders } from './folders.ts';
import { runHealthChecks } from './health.ts';

const root = path.resolve(import.meta.dirname, '..');

function setup(): void {
  loadConfig(root);
  createFolders(root);
  openDatabase(path.join(root, 'content-history', 'automation.db')).close();
  console.log('Setup complete. Next: npm run health');
}

function health(): void {
  const checks = runHealthChecks(root);
  for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(5)} ${c.name.padEnd(14)} ${c.detail}`);
  const count = (status: string) => checks.filter((c) => c.status === status).length;
  console.log(`\n${count('ok')} ok, ${count('warn')} warnings, ${count('fail')} failed`);
  if (count('fail')) process.exitCode = 1;
}

const commands: Record<string, () => void> = { setup, health };
const run = commands[process.argv[2] ?? ''];
if (!run) {
  console.error(`Usage: node src/cli.ts <${Object.keys(commands).join('|')}>`);
  process.exitCode = 2;
} else {
  try {
    run();
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
