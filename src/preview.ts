import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BrandGuidelines } from './assets.ts';

const MAX_EMBED_BYTES = 3 * 1024 ** 2;
const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
};

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A single page for checking the extracted brand by eye. Media is embedded, so the page works wherever it is opened. */
export function brandPreview(name: string, brand: BrandGuidelines, assetFolder: string): string {
  const embed = (a: BrandGuidelines['assets'][number]) =>
    `data:${TYPES[path.extname(a.file).toLowerCase()]};base64,${readFileSync(path.join(assetFolder, a.file)).toString('base64')}`;
  const picture = (a: BrandGuidelines['assets'][number]) =>
    `<figure>${a.bytes > MAX_EMBED_BYTES ? '<p>Too large to preview</p>' : `<img src="${embed(a)}" alt="">`}<figcaption>${escape(a.file)}<br>${a.width ?? '?'} × ${a.height ?? '?'} px</figcaption></figure>`;
  const swatch = (hex: string, label: string) =>
    `<div class="swatch"><i style="background:${escape(hex)}"></i><b>${escape(hex)}</b><br>${escape(label)}</div>`;
  const sounds = brand.assets.filter((a) => a.kind === 'sound');
  return `<!DOCTYPE html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(name)}: brand</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:960px;margin:32px auto;padding:0 16px;color:#1b1b1b;background:#fff}
section>div{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;font-size:13px;overflow-wrap:anywhere;width:180px}
img{display:block;width:180px;height:220px;object-fit:contain;background:#ddd;border-radius:8px}
.swatch{width:140px;font-size:13px}.swatch i{display:block;height:64px;border-radius:8px;border:1px solid #bbb}
</style>
<h1>${escape(name)}: brand</h1>
${brand.warnings.length ? `<section><h2>Warnings</h2><ul>${brand.warnings.map((w) => `<li>${escape(w)}</li>`).join('')}</ul></section>` : ''}
<section><h2>Logo</h2><div>${brand.logo ? picture(brand.logo) : 'Not found'}</div></section>
<section><h2>Main colors</h2><div>${brand.theme.map((c) => swatch(c.hex, c.role)).join('')}</div></section>
<section><h2>Most used colors</h2><div>${brand.palette.filter((c) => c.uses > 0).slice(0, 12).map((c) => swatch(c.hex, `${c.uses} uses`)).join('')}</div></section>
<section><h2>Fonts</h2><p>${brand.fonts.map(escape).join(', ') || 'None found'}</p></section>
<section><h2>Icons and images</h2><div>${brand.assets.filter((a) => a.kind === 'icon' || a.kind === 'image').map(picture).join('')}</div></section>
${sounds.length ? `<section><h2>Sounds</h2>${sounds.map((a) => `<p>${escape(a.file)}<br>${a.bytes > MAX_EMBED_BYTES ? 'Too large to preview' : `<audio controls src="${embed(a)}"></audio>`}</p>`).join('')}</section>` : ''}
</html>
`;
}
