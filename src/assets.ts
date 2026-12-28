import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { androidColors, type BrandColor, flutterColors, type ThemeColor } from './colors.ts';
import { imageSize } from './images.ts';
import { listFiles, readSource, withoutComments } from './source.ts';

/** Icons every new Flutter project starts with. They are never the app's own logo. */
export const STOCK_ICONS = new Set([
  '7770183009e914112de7d8ef1d235a6a30c5834424858e0d2f8253f6b8d31926', // iOS, 1024 px
  '3c34e1f298d0c9ea3455d46db6b7759c8211a49e9ec6e44b635fc5c87dfb4180', // Android, 192 px
]);
/** Below this, a logo can look soft in a Full HD video. */
const GOOD_LOGO_PX = 512;
const FULL_HD_PX = 1080;

export interface Asset {
  kind: 'logo' | 'icon' | 'image' | 'animation' | 'sound' | 'font';
  /** Where the copy is, inside the app's asset folder. */
  file: string;
  /** Where it came from in the repository, or "supplied by you". */
  source: string;
  bytes: number;
  width?: number;
  height?: number;
}

export interface BrandGuidelines {
  commit: string;
  logo: Asset | null;
  theme: ThemeColor[];
  palette: BrandColor[];
  fonts: string[];
  assets: Asset[];
  warnings: string[];
}

type Size = { width: number; height: number };
interface Candidate { source: string; data: Buffer; size?: Size }

function kindOf(file: string, data: Buffer): Asset['kind'] | undefined {
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(file)) return 'image';
  if (/\.(mp3|wav|ogg|m4a|aac)$/i.test(file)) return 'sound';
  if (/\.(ttf|otf)$/i.test(file)) return 'font';
  // Only real Lottie animations. Other JSON files may hold settings or keys.
  if (/\.json$/i.test(file)) {
    try {
      const json = JSON.parse(data.toString('utf8')) as Record<string, unknown> | null;
      return Array.isArray(json?.layers) && typeof json.v === 'string' && typeof json.fr === 'number' ? 'animation' : undefined;
    } catch { return undefined; }
  }
  return undefined;
}

/** Files the app ships: Flutter's declared asset folders, or Android drawables. */
function shippedFiles(root: string, files: string[]): string[] {
  const pubspec = withoutComments(readSource(root, 'pubspec.yaml') ?? '').replace(/^\s*#.*$/gm, '');
  const declared = [...pubspec.matchAll(/^\s+-\s+(?:asset:\s*)?["']?([^"'\n:]+?)["']?\s*$/gm)].map((m) => m[1]!);
  const flutter = files.filter((f) => declared.some((d) => (d.endsWith('/') ? path.posix.dirname(f) === d.slice(0, -1) : f === d)));
  return flutter.length ? flutter : files.filter((f) => /^(android\/)?app\/src\/main\/res\/(drawable|raw|font)[^/]*\//.test(f));
}

export function extractAssets(root: string, output: string, commit: string): BrandGuidelines {
  const files = listFiles(root);
  const warnings: string[] = [];
  const assets: Asset[] = [];
  const read = (source: string): Candidate => {
    const data = readFileSync(path.join(root, source));
    return { source, data, size: imageSize(data) };
  };

  // Only these folders are rebuilt. Screenshots, recordings and your custom logo are left alone.
  for (const folder of ['icons', 'branding']) rmSync(path.join(output, folder), { recursive: true, force: true });
  for (const folder of ['logo', 'icons', 'branding', 'screenshots', 'screen-recordings']) mkdirSync(path.join(output, folder), { recursive: true });
  for (const name of readdirSync(path.join(output, 'logo'))) if (name.startsWith('logo.')) rmSync(path.join(output, 'logo', name));

  const save = (kind: Asset['kind'], item: Candidate, file: string): Asset => {
    const taken = new Set(assets.map((a) => a.file.toLowerCase()));
    const { dir, name, ext } = path.posix.parse(file);
    let target = file;
    for (let n = 2; taken.has(target.toLowerCase()); n++) target = `${dir}/${name}-${n}${ext}`;
    mkdirSync(path.join(output, dir), { recursive: true });
    copyFileSync(path.join(root, item.source), path.join(output, target));
    const asset: Asset = { kind, file: target, source: item.source, bytes: item.data.length, ...item.size };
    assets.push(asset);
    return asset;
  };

  // Icons: keep the largest version of each name, and drop Flutter's stock ones.
  const manifest = readSource(root, files.find((f) => /^(android\/)?app\/src\/main\/AndroidManifest\.xml$/.test(f)) ?? '-') ?? '';
  const iconName = /<application\b[^>]*?android:icon="@(?:mipmap|drawable)\/(\w+)"/.exec(manifest)?.[1] ?? 'ic_launcher';
  const largest = new Map<string, Candidate>();
  let stockFound = false;
  for (const file of files) {
    const name = path.posix.parse(file).name;
    const android = /^(android\/)?app\/src\/main\/res\/(mipmap|drawable)[^/]*\/[^/]+\.(png|webp|jpe?g)$/.test(file)
      && [iconName, `${iconName}_round`, `${iconName}_foreground`].includes(name);
    const ios = /^ios\/Runner\/Assets\.xcassets\/AppIcon\.appiconset\/.*1024x1024.*\.png$/.test(file);
    if (!android && !ios) continue;
    const item = read(file);
    if (STOCK_ICONS.has(createHash('sha256').update(item.data).digest('hex'))) { stockFound = true; continue; }
    const key = ios ? 'ios-icon' : name;
    if (item.size && item.size.width > (largest.get(key)?.size?.width ?? 0)) largest.set(key, item);
  }
  for (const [name, item] of largest) save('icon', item, `icons/${name}${path.posix.extname(item.source)}`);
  if (stockFound) warnings.push("A stock Flutter icon was ignored. That platform's icon has not been replaced with the app's own.");

  // Logo: your own file wins, then the largest icon.
  let logo: Asset | null = null;
  const custom = readdirSync(path.join(output, 'logo')).find((f) => /^custom-logo\.(png|jpe?g|webp)$/i.test(f));
  if (custom) {
    const data = readFileSync(path.join(output, 'logo', custom));
    logo = { kind: 'logo', file: `logo/${custom}`, source: 'supplied by you', bytes: data.length, ...imageSize(data) };
    assets.push(logo);
  } else {
    const best = [...largest.values()].sort((a, b) => b.size!.width - a.size!.width)[0];
    if (best) logo = save('logo', best, `logo/logo${path.posix.extname(best.source)}`);
  }
  if (!logo) warnings.push('No logo found. Save one as logo/custom-logo.png in the asset folder.');
  else if ((logo.width ?? 0) < GOOD_LOGO_PX) {
    warnings.push(`The logo is only ${logo.width ?? '?'} px wide. Save a ${GOOD_LOGO_PX} px or larger one as logo/custom-logo.png.`);
  }

  const folders = { image: 'images', animation: 'animations', sound: 'sounds', font: 'fonts' } as const;
  for (const file of shippedFiles(root, files)) {
    const item = read(file);
    const kind = kindOf(file, item.data);
    if (!kind || kind === 'logo' || kind === 'icon' || path.posix.parse(file).name.startsWith(iconName)) continue;
    save(kind, item, `branding/${folders[kind]}/${path.posix.basename(file)}`);
  }
  const small = assets.filter((a) => a.kind === 'image' && a.width && a.width < FULL_HD_PX);
  if (small.length) warnings.push(`${small.length} images are narrower than ${FULL_HD_PX} px, so they should not fill a whole Full HD frame.`);

  const code = files.filter((f) => f.startsWith('lib/') && f.endsWith('.dart'));
  const { palette, theme } = flutterColors(root, code);
  const googleFonts = code.flatMap((f) =>
    [...withoutComments(readSource(root, f) ?? '').matchAll(/\bGoogleFonts\.([a-z]\w*)\(/g)].map((m) => m[1]!));
  const families = [...withoutComments(readSource(root, 'pubspec.yaml') ?? '').matchAll(/^\s+-\s+family:\s*["']?([^"'\n#]+)/gm)].map((m) => m[1]!.trim());
  return {
    commit, logo, theme,
    palette: [...palette, ...androidColors(root, files)],
    fonts: [...new Set([...families, ...googleFonts.map((f) => `${f} (Google Fonts)`)])],
    assets, warnings,
  };
}
