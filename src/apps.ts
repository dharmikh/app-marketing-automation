import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { syncCheckout, type SyncResult } from './checkout.ts';
import { getRepoInfo, parseRepoUrl } from './github.ts';

export interface App {
  id: number;
  repo_url: string;
  name: string | null;
  branch: string;
  is_private: number;
  last_commit: string;
  checked_at: string;
}

export interface SyncOutcome extends SyncResult { app: App; status: 'connected' | 'updated' | 'unchanged' }

/** Replaceable in tests, so they need no network. */
export const services = { getRepoInfo, syncCheckout };

export function listApps(db: DatabaseSync): App[] {
  return db.prepare('SELECT * FROM apps ORDER BY id').all() as unknown as App[];
}

export function checkoutFolder(root: string, repoUrl: string): string {
  return path.join(root, 'workspace', 'repos', parseRepoUrl(repoUrl).toLowerCase().replace('/', '__'));
}

/** Connects a repository, or refreshes it if it is already connected. */
export async function syncApp(
  db: DatabaseSync, root: string, repoUrl: string, token?: string, use = services,
): Promise<SyncOutcome> {
  const info = await use.getRepoInfo(parseRepoUrl(repoUrl), token);
  const find = db.prepare('SELECT * FROM apps WHERE repo_url = ?');
  const known = find.get(info.url) as unknown as App | undefined;
  const local = await use.syncCheckout(checkoutFolder(root, info.url), `${info.url}.git`, info.branch, token);

  db.prepare(`
    INSERT INTO apps (repo_url, branch, is_private, last_commit, checked_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT (repo_url) DO UPDATE SET branch = excluded.branch, is_private = excluded.is_private,
      last_commit = excluded.last_commit, checked_at = excluded.checked_at
  `).run(info.url, info.branch, info.isPrivate ? 1 : 0, local.commit);

  const status = !known ? 'connected' : known.last_commit === local.commit ? 'unchanged' : 'updated';
  return { app: find.get(info.url) as unknown as App, status, ...local };
}
