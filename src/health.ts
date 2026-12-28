import { accessSync, constants, existsSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.ts';
import { openDatabase, SCHEMA_VERSION } from './database.ts';
import { FOLDERS } from './folders.ts';

export interface Check { name: string; status: 'ok' | 'warn' | 'fail'; detail: string }

const MIN_FREE_GB = 15;

/** Tools that later stages need. Missing ones are warnings for now. */
const TOOLS = [
  { name: 'git', stage: 2, sdk: '' },
  { name: 'flutter', stage: 5, sdk: '' },
  { name: 'java', stage: 5, sdk: '' },
  { name: 'adb', stage: 5, sdk: 'platform-tools' },
  { name: 'ffmpeg', stage: 11, sdk: '' },
];

function findTool(name: string, sdkFolder: string): boolean {
  const folders = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (sdkFolder) {
    const { ANDROID_HOME, LOCALAPPDATA } = process.env;
    if (ANDROID_HOME) folders.push(path.join(ANDROID_HOME, sdkFolder));
    if (LOCALAPPDATA) folders.push(path.join(LOCALAPPDATA, 'Android', 'Sdk', sdkFolder));
  }
  const endings = process.platform === 'win32' ? ['.exe', '.bat', '.cmd'] : [''];
  return folders.some((folder) => endings.some((ending) => existsSync(path.join(folder, name + ending))));
}

export function runHealthChecks(root: string): Check[] {
  const checks: Check[] = [];
  const attempt = (name: string, run: () => string) => {
    try {
      checks.push({ name, status: 'ok', detail: run() });
    } catch (error) {
      checks.push({ name, status: 'fail', detail: (error as Error).message });
    }
  };

  attempt('Node.js', () => {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Version 24 or newer is required');
    return process.version;
  });
  attempt('Configuration', () => {
    const c = loadConfig(root);
    return `free only: ${c.cost.freeOnly ? 'on' : 'off'}, auto-publish: ${c.instagram.autoPublish ? 'on' : 'off'}`;
  });
  attempt('Folders', () => {
    for (const folder of FOLDERS) {
      try {
        accessSync(path.join(root, folder), constants.W_OK);
      } catch {
        throw new Error(`${folder} is missing or not writable. Run: npm run setup`);
      }
    }
    return `${FOLDERS.length} ready`;
  });
  attempt('Database', () => {
    const file = path.join(root, 'content-history', 'automation.db');
    if (!existsSync(file)) throw new Error('Not created yet. Run: npm run setup');
    const db = openDatabase(file);
    try {
      const row = db.prepare('PRAGMA quick_check').get() as { quick_check: string };
      if (row.quick_check !== 'ok') throw new Error(row.quick_check);
    } finally {
      db.close();
    }
    return `schema version ${SCHEMA_VERSION}`;
  });

  const disk = statfsSync(root);
  const freeGb = (disk.bavail * disk.bsize) / 1024 ** 3;
  checks.push({
    name: 'Disk space',
    status: freeGb >= MIN_FREE_GB ? 'ok' : 'warn',
    detail: `${freeGb.toFixed(1)} GB free${freeGb >= MIN_FREE_GB ? '' : `; ${MIN_FREE_GB} GB recommended before Stage 5`}`,
  });
  for (const tool of TOOLS) {
    const found = findTool(tool.name, tool.sdk);
    checks.push({
      name: tool.name,
      status: found ? 'ok' : 'warn',
      detail: found ? 'found' : `not found; needed from Stage ${tool.stage}`,
    });
  }
  return checks;
}
