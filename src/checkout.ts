import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * App repositories are untrusted input, so Git runs without hooks, symlinks, prompts or LFS downloads.
 * Saved Git logins are ignored: only the read-only token can be used, and it is never written to disk.
 */
function gitEnvironment(token?: string): NodeJS.ProcessEnv {
  const settings: [string, string][] = [
    ['core.hooksPath', '/dev/null'],
    ['core.symlinks', 'false'],
    ['core.longpaths', 'true'],
    ['core.autocrlf', 'false'],
    ['credential.helper', ''],
  ];
  if (token) {
    const login = Buffer.from(`x-access-token:${token}`).toString('base64');
    settings.push(['http.https://github.com/.extraHeader', `Authorization: Basic ${login}`]);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_CONFIG_COUNT: String(settings.length),
  };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

async function git(folder: string, args: string[], token?: string, input?: string): Promise<string> {
  // Explicit paths stop Git from ever falling back to this project's own repository.
  const location = [`--git-dir=${path.join(folder, '.git')}`, `--work-tree=${folder}`];
  try {
    const running = execFileAsync('git', [...location, ...args], {
      env: gitEnvironment(token),
      timeout: 10 * 60_000,
      maxBuffer: 64 * 1024 ** 2,
      windowsHide: true,
    });
    running.child.stdin?.on('error', () => {}); // Git's own error message is the useful one
    running.child.stdin?.end(input);
    return (await running).stdout;
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    throw new Error(`Git ${args.find((a) => !a.startsWith('-'))} failed: ${stderr?.trim().split('\n').at(-1) || 'no details'}`);
  }
}

async function download(folder: string, remote: string, branch: string, token?: string): Promise<string> {
  await git(folder, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', remote,
    `refs/heads/${branch}`], token);
  return (await git(folder, ['rev-parse', 'FETCH_HEAD'])).trim();
}

/** Windows cannot store some names that Mac and Linux allow, such as a folder ending in a space. */
export function isWindowsSafe(file: string): boolean {
  return file.split('/').every((part) =>
    !/[<>:"|?*\\\u0000-\u001f]|[ .]$/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

/** Makes the folder match the commit exactly and returns how many files had to be skipped. */
async function writeFiles(folder: string, commit: string): Promise<number> {
  const all = (await git(folder, ['ls-tree', '-r', '-z', '--name-only', commit])).split('\0').filter(Boolean);
  const usable = process.platform === 'win32' ? all.filter(isWindowsSafe) : all;
  await git(folder, ['read-tree', '--empty']);
  if (usable.length) {
    await git(folder, ['--literal-pathspecs', 'checkout', '--quiet', commit, '--pathspec-from-file=-', '--pathspec-file-nul'],
      undefined, usable.join('\0'));
  }
  await git(folder, ['clean', '-ffdxq']);
  await git(folder, ['update-ref', '--no-deref', 'HEAD', commit]);
  return all.length - usable.length;
}

async function currentCommit(folder: string): Promise<string | undefined> {
  if (!existsSync(path.join(folder, '.git'))) return undefined;
  return git(folder, ['rev-parse', '--verify', 'HEAD']).then((s) => s.trim(), () => undefined);
}

export interface SyncResult { commit: string; changedFiles: number | null; skippedFiles: number }

/** Makes `folder` an exact local copy of the branch. It never pushes. changedFiles is null for a first download. */
export async function syncCheckout(folder: string, remote: string, branch: string, token?: string): Promise<SyncResult> {
  const before = await currentCommit(folder);
  if (before) {
    const commit = await download(folder, remote, branch, token);
    const changed = await git(folder, ['diff', '--name-only', '--no-renames', '-z', before, commit]);
    const skippedFiles = await writeFiles(folder, commit);
    return { commit, changedFiles: changed.split('\0').filter(Boolean).length, skippedFiles };
  }

  // Download beside the final folder first, so an interrupted download never looks complete.
  const partial = `${folder}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  await git(partial, ['init', '--quiet']);
  const commit = await download(partial, remote, branch, token);
  const skippedFiles = await writeFiles(partial, commit);
  rmSync(folder, { recursive: true, force: true });
  renameSync(partial, folder);
  return { commit, changedFiles: null, skippedFiles };
}
