import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { openDatabase, SCHEMA_VERSION } from '../src/database.ts';
import { createFolders } from '../src/folders.ts';
import { runHealthChecks } from '../src/health.ts';

const project = path.resolve(import.meta.dirname, '..');

function tempRoot(t: TestContext, local?: unknown): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ama-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(path.join(project, 'configuration', 'default.json'), path.join(root, 'configuration', 'default.json'));
  if (local) writeFileSync(path.join(root, 'configuration', 'local.json'), JSON.stringify(local));
  return root;
}

test('defaults are free, Hindi, and never auto-publish', (t) => {
  const c = loadConfig(tempRoot(t));
  assert.equal(c.cost.freeOnly, true);
  assert.equal(c.cost.monthlyBudgetUsd, 0);
  assert.equal(c.market.language, 'hi-IN');
  assert.equal(c.instagram.autoPublish, false);
});

test('a local override keeps the other defaults', (t) => {
  const c = loadConfig(tempRoot(t, { instagram: { publishTime: '20:15' } }));
  assert.equal(c.instagram.publishTime, '20:15');
  assert.equal(c.instagram.autoPublish, false);
});

test('paid providers are blocked while free-only is on', (t) => {
  assert.throws(() => loadConfig(tempRoot(t, { providers: { voice: 'elevenlabs' } })), /can cost money/);
  assert.doesNotThrow(() =>
    loadConfig(tempRoot(t, { cost: { freeOnly: false }, providers: { voice: 'elevenlabs' } })));
});

test('bad settings are rejected', (t) => {
  assert.throws(() => loadConfig(tempRoot(t, { instagram: { publishTime: '25:00' } })), /publishTime/);
  assert.throws(() => loadConfig(tempRoot(t, { market: { timezone: 'Mars/Base' } })), /timezone/);
  assert.throws(() => loadConfig(tempRoot(t, { providers: { text: 'constructor' } })), /providers.text/);
  assert.throws(() => loadConfig(tempRoot(t, { instagram: { autoPublsh: true } })), /Unknown setting: instagram.autoPublsh/);
  assert.throws(() => loadConfig(tempRoot(t, { market: null })), /Invalid configuration/);
});

test('data survives reopening and duplicate content is refused', (t) => {
  const file = path.join(tempRoot(t), 'test.db');
  let db = openDatabase(file);
  db.exec("INSERT INTO apps (repo_url) VALUES ('https://example.test/app')");
  db.close();

  db = openDatabase(file);
  try {
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    const add = db.prepare("INSERT INTO content_items (app_id, kind, fingerprint) VALUES (?, 'reel', 'abc')");
    add.run(1);
    assert.throws(() => add.run(1), /UNIQUE/);
    assert.throws(() => add.run(99), /FOREIGN KEY/);
  } finally {
    db.close();
  }
});

test('health fails before setup and passes after it', (t) => {
  const root = tempRoot(t);
  const failed = () => runHealthChecks(root).filter((c) => c.status === 'fail').map((c) => c.name);
  assert.deepEqual(failed(), ['Folders', 'Database']);
  createFolders(root);
  openDatabase(path.join(root, 'content-history', 'automation.db')).close();
  assert.deepEqual(failed(), []);
});
