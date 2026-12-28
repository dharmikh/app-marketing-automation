import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { listApps, services, syncApp } from '../src/apps.ts';
import { isWindowsSafe, syncCheckout } from '../src/checkout.ts';
import { openDatabase } from '../src/database.ts';
import { getRepoInfo, parseRepoUrl } from '../src/github.ts';

const TOKEN = 'test-token-value';

function tempFolder(t: TestContext): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'ama-'));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

function makeRemote(folder: string) {
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=Test',
    '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  mkdirSync(folder, { recursive: true });
  git('init', '--quiet', '-b', 'main');
  return {
    git,
    commit(files: Record<string, string>): string {
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
      git('add', '-A');
      git('commit', '--quiet', '-m', 'change');
      return git('rev-parse', 'HEAD');
    },
  };
}

const fakeFetch = (reply: (url: string) => Response): typeof fetch => async (url) => reply(String(url));

test('only plain GitHub repository addresses are accepted', () => {
  for (const url of ['https://github.com/owner/my.app', 'https://github.com/owner/my.app.git', ' https://github.com/owner/my.app/ ']) {
    assert.equal(parseRepoUrl(url), 'owner/my.app');
  }
  for (const url of ['', 'http://github.com/a/b', 'https://github.com/a', 'https://github.com/a/..', 'https://github.com.evil.test/a/b',
    'https://user:pass@github.com/a/b', 'https://github.com/a/b/tree/main', 'https://github.com/a/b?x=1', '--upload-pack=x']) {
    assert.throws(() => parseRepoUrl(url), /Use a repository address/, url);
  }
});

test('repository details are read using the default branch', async () => {
  const seen: string[] = [];
  const info = await getRepoInfo('Owner/app', undefined, fakeFetch((url) => {
    seen.push(url);
    return url.includes('/commits')
      ? Response.json([{ sha: 'abc' }])
      : Response.json({ full_name: 'owner/new-name', default_branch: 'feature/x', private: true });
  }));
  assert.deepEqual(info, {
    fullName: 'owner/new-name', url: 'https://github.com/owner/new-name', branch: 'feature/x', isPrivate: true, commit: 'abc',
  });
  assert.match(seen[1]!, /sha=feature%2Fx/);
});

test('GitHub errors are clear and never contain the token', async () => {
  const cases: [Response, string | undefined, RegExp][] = [
    [new Response('', { status: 401 }), TOKEN, /wrong or expired/],
    [new Response('', { status: 404 }), TOKEN, /no access/],
    [new Response('', { status: 404 }), undefined, /add a read-only APP_REPO_TOKEN/],
    [new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), undefined, /limit reached/],
    [new Response('', { status: 409 }), undefined, /empty/],
    [new Response('{}', { headers: { 'x-oauth-scopes': 'gist, repo' } }), TOKEN, /can write/],
  ];
  for (const [response, token, expected] of cases) {
    await assert.rejects(getRepoInfo('a/b', token, fakeFetch(() => response)), (error: Error) => {
      assert.match(error.message, expected);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
  }
});

test('a copy is downloaded, updated and repaired without touching the original', async (t) => {
  const base = tempFolder(t);
  const remote = path.join(base, 'remote');
  const copy = path.join(base, 'copies', 'app');
  const origin = makeRemote(remote);
  const first = origin.commit({ 'a.txt': 'one', 'b.txt': 'same' });

  assert.deepEqual(await syncCheckout(copy, remote, 'main', TOKEN), { commit: first, changedFiles: null, skippedFiles: 0 });
  assert.equal(existsSync(`${copy}.partial`), false);
  const config = readFileSync(path.join(copy, '.git', 'config'), 'utf8');
  assert.ok(!config.includes(TOKEN) && !config.includes('Authorization'));

  assert.deepEqual(await syncCheckout(copy, remote, 'main'), { commit: first, changedFiles: 0, skippedFiles: 0 });

  const second = origin.commit({ 'a.txt': 'two', 'नया.txt': 'new' });
  writeFileSync(path.join(copy, 'b.txt'), 'damaged');
  writeFileSync(path.join(copy, 'stray.txt'), 'stray');
  assert.deepEqual(await syncCheckout(copy, remote, 'main'), { commit: second, changedFiles: 2, skippedFiles: 0 });
  assert.equal(readFileSync(path.join(copy, 'b.txt'), 'utf8'), 'same');
  assert.equal(existsSync(path.join(copy, 'stray.txt')), false);

  // Rewritten history must not break updates.
  origin.git('commit', '--quiet', '--amend', '-m', 'rewritten');
  assert.equal((await syncCheckout(copy, remote, 'main')).commit, origin.git('rev-parse', 'HEAD'));

  rmSync(path.join(copy, '.git'), { recursive: true, force: true });
  assert.equal((await syncCheckout(copy, remote, 'main')).changedFiles, null);

  await assert.rejects(syncCheckout(path.join(base, 'copies', 'bad'), remote, 'missing'), /Git fetch failed/);
  assert.equal(existsSync(path.join(base, 'copies', 'bad')), false);
  assert.equal(origin.git('status', '--porcelain'), '');
});

test('apps are recorded once and updates are detected', async (t) => {
  const root = tempFolder(t);
  const db = openDatabase(path.join(root, 'test.db'));
  let commit = 'aaaaaaa';
  const use: typeof services = {
    getRepoInfo: async () => ({ fullName: 'o/app', url: 'https://github.com/o/app', branch: 'main', isPrivate: true, commit }),
    syncCheckout: async () => ({ commit, changedFiles: 3, skippedFiles: 0 }),
  };
  try {
    const sync = async () => (await syncApp(db, root, 'https://github.com/o/app', undefined, use)).status;
    assert.equal(await sync(), 'connected');
    assert.equal(await sync(), 'unchanged');
    commit = 'bbbbbbb';
    assert.equal(await sync(), 'updated');
    assert.deepEqual(listApps(db).map((a) => [a.last_commit, a.is_private]), [['bbbbbbb', 1]]);
  } finally {
    db.close();
  }
});

test('names Windows cannot store are recognised', () => {
  for (const name of ['lib/main.dart', '.gitignore', 'a b/ऐप.png', 'console.dart']) assert.ok(isWindowsSafe(name), name);
  for (const name of ['controller /a.dart', 'dir./a', 'a:b', 'what?.png', 'aux.dart', 'x\\y']) assert.ok(!isWindowsSafe(name), name);
});

test('a repository with an unusable name still downloads', async (t) => {
  const base = tempFolder(t);
  const origin = makeRemote(path.join(base, 'remote'));
  origin.commit({ 'good.txt': 'good' });
  // Built directly in Git, because Windows could not create this folder.
  const blob = origin.git('rev-parse', 'HEAD:good.txt');
  const mktree = (line: string) => execFileSync('git', ['-C', path.join(base, 'remote'), 'mktree'], { input: `${line}\n`, encoding: 'utf8' }).trim();
  const inner = mktree(`100644 blob ${blob}\tinner.txt`);
  const tree = mktree(`100644 blob ${blob}\tgood.txt\n040000 tree ${inner}\tbad `);
  origin.git('update-ref', 'refs/heads/main', origin.git('commit-tree', tree, '-m', 'odd name'));

  const copy = path.join(base, 'copy');
  const { skippedFiles } = await syncCheckout(copy, path.join(base, 'remote'), 'main');
  assert.equal(skippedFiles, process.platform === 'win32' ? 1 : 0);
  assert.equal(readFileSync(path.join(copy, 'good.txt'), 'utf8'), 'good');
});
