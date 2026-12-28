import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeApp } from './analyze.ts';
import { extractAssets } from './assets.ts';
import { type App, checkoutFolder, listApps, syncApp, type SyncOutcome } from './apps.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './database.ts';
import { checkReview, type FeatureReview, reviewToMarkdown } from './features.ts';
import { type CapturePlan, checkPlan, runCapture } from './capture.ts';
import { createFolders } from './folders.ts';
import { runHealthChecks } from './health.ts';
import { brandPreview } from './preview.ts';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const openProjectDatabase = () => openDatabase(path.join(root, 'content-history', 'automation.db'));
const repoToken = () => process.env.APP_REPO_TOKEN?.trim() || undefined;

/** Cloud logs of this public project are public, so private repositories are not named there. */
function displayName(app: App): string {
  return process.env.GITHUB_ACTIONS && app.is_private ? `private app ${app.id}` : app.repo_url;
}

function setup(): void {
  loadConfig(root);
  createFolders(root);
  openProjectDatabase().close();
  console.log('Setup complete. Next: npm run health');
}

function health(): void {
  const checks = runHealthChecks(root);
  for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(5)} ${c.name.padEnd(14)} ${c.detail}`);
  const count = (status: string) => checks.filter((c) => c.status === status).length;
  console.log(`\n${count('ok')} ok, ${count('warn')} warnings, ${count('fail')} failed`);
  if (count('fail')) process.exitCode = 1;
}

function report({ app, status, changedFiles, skippedFiles }: SyncOutcome): void {
  const files = status === 'updated' && changedFiles !== null ? `, ${changedFiles} files changed` : '';
  console.log(`${status.toUpperCase().padEnd(10)} ${displayName(app)} (${app.branch} @ ${app.last_commit.slice(0, 7)}${files})`);
  if (skippedFiles) console.log(`WARNING    ${skippedFiles} files skipped: Windows cannot store their names`);
}

async function connect(url?: string): Promise<void> {
  if (!url) throw new Error('Usage: npm run connect -- https://github.com/owner/repo');
  createFolders(root);
  const db = openProjectDatabase();
  try {
    const outcome = await syncApp(db, root, url, repoToken());
    report(outcome);
    if (!process.env.GITHUB_ACTIONS) console.log(`Local copy: ${checkoutFolder(root, outcome.app.repo_url)}`);
  } finally {
    db.close();
  }
}

async function update(): Promise<void> {
  createFolders(root);
  const db = openProjectDatabase();
  try {
    const apps = listApps(db);
    if (!apps.length) console.log('No apps connected yet.');
    for (const app of apps) {
      try {
        report(await syncApp(db, root, app.repo_url, repoToken()));
      } catch (error) {
        console.error(`FAILED     ${displayName(app)}: ${(error as Error).message}`);
        process.exitCode = 1;
      }
    }
  } finally {
    db.close();
  }
}

function apps(): void {
  createFolders(root);
  const db = openProjectDatabase();
  try {
    const all = listApps(db);
    if (!all.length) console.log('No apps connected yet.');
    for (const app of all) {
      console.log(`${displayName(app)} | ${app.is_private ? 'private' : 'public'} | ${app.branch} @ ${app.last_commit.slice(0, 7)} | checked ${app.checked_at} UTC`);
    }
  } finally {
    db.close();
  }
}

function analyze(): void {
  createFolders(root);
  const db = openProjectDatabase();
  try {
    const all = listApps(db);
    if (!all.length) console.log('No apps connected yet.');
    for (const app of all) {
      const source = checkoutFolder(root, app.repo_url);
      if (!existsSync(source)) throw new Error(`${displayName(app)} has no local copy. Run: npm run update`);
      const folder = path.join(root, 'app-analysis', path.basename(source));
      mkdirSync(folder, { recursive: true });
      const info = analyzeApp(source, app.repo_url, app.last_commit);
      writeFileSync(path.join(folder, 'app-information.json'), `${JSON.stringify(info, null, 2)}\n`);
      db.prepare('UPDATE apps SET name = ? WHERE id = ?').run(info.name?.value ?? null, app.id);
      console.log(`ANALYZED   ${displayName(app)}: ${info.framework} (${info.depth}), ${info.screens.length} screens`);

      const reviewFile = path.join(folder, 'features.json');
      if (!existsSync(reviewFile)) {
        console.log('           Feature review needed: features.json does not exist yet');
        continue;
      }
      const review = JSON.parse(readFileSync(reviewFile, 'utf8')) as FeatureReview;
      const problems = checkReview(source, review, app.last_commit);
      if (problems.length) {
        console.error(`REJECTED   Feature review:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
        process.exitCode = 1;
        continue;
      }
      writeFileSync(path.join(folder, 'app-features.md'), reviewToMarkdown(source, info, review));
      console.log(`VERIFIED   ${review.features.length} features, every quote found in the source`);
    }
  } finally {
    db.close();
  }
}

function assets(): void {
  createFolders(root);
  const db = openProjectDatabase();
  try {
    const all = listApps(db);
    if (!all.length) console.log('No apps connected yet.');
    for (const app of all) {
      const source = checkoutFolder(root, app.repo_url);
      if (!existsSync(source)) throw new Error(`${displayName(app)} has no local copy. Run: npm run update`);
      const slug = path.basename(source);
      const brand = extractAssets(source, path.join(root, 'app-assets', slug), app.last_commit);
      mkdirSync(path.join(root, 'app-analysis', slug), { recursive: true });
      writeFileSync(path.join(root, 'app-analysis', slug, 'brand-guidelines.json'), `${JSON.stringify(brand, null, 2)}\n`);
      writeFileSync(path.join(root, 'app-analysis', slug, 'brand-preview.html'),
        brandPreview(app.name ?? slug, brand, path.join(root, 'app-assets', slug)));
      const count = (kind: string) => brand.assets.filter((a) => a.kind === kind).length;
      console.log(`EXTRACTED  ${displayName(app)}`);
      console.log(`           logo ${brand.logo ? `${brand.logo.width ?? '?'} x ${brand.logo.height ?? '?'} px` : 'not found'}, ` +
        `${count('icon')} icons, ${count('image')} images, ${count('animation')} animations, ${count('sound')} sounds, ` +
        `${count('font')} font files, ${brand.palette.length} colors`);
      for (const warning of brand.warnings) console.log(`WARNING    ${warning}`);
    }
  } finally {
    db.close();
  }
}

async function capture(): Promise<void> {
  const db = openProjectDatabase();
  try {
    const ready = listApps(db).map((app) => ({ app, slug: path.basename(checkoutFolder(root, app.repo_url)) }))
      .filter(({ slug }) => existsSync(path.join(root, 'app-analysis', slug, 'capture-plan.json')));
    if (!ready.length) console.log('No app has a capture-plan.json yet.');
    for (const { app, slug } of ready) {
      const analysis = path.join(root, 'app-analysis', slug);
      const plan = JSON.parse(readFileSync(path.join(analysis, 'capture-plan.json'), 'utf8')) as CapturePlan;
      const problems = checkPlan(plan);
      if (problems.length) throw new Error(`Capture plan rejected:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
      const info = JSON.parse(readFileSync(path.join(analysis, 'app-information.json'), 'utf8')) as ReturnType<typeof analyzeApp>;
      if (!info.packageName) throw new Error('The package name is unknown. Run: npm run analyze');
      console.log(`CAPTURING  ${displayName(app)}`);
      const captures = await runCapture(plan, plan.testApp ?? info.packageName.value, path.join(root, 'app-assets', slug), console.log);
      writeFileSync(path.join(analysis, 'captures.json'), `${JSON.stringify({ commit: app.last_commit, captures }, null, 2)}\n`);
      console.log(`DONE       ${captures.length} files captured and checked`);
    }
  } finally {
    db.close();
  }
}

const commands: Record<string, (argument?: string) => void | Promise<void>> = { setup, health, connect, update, apps, analyze, assets, capture };
const run = commands[process.argv[2] ?? ''];
if (!run) {
  console.error(`Usage: node src/cli.ts <${Object.keys(commands).join('|')}>`);
  process.exitCode = 2;
} else {
  try {
    await run(process.argv[3]);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
