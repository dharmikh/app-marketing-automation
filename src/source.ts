import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const SKIPPED_FOLDERS = new Set(['.git', '.dart_tool', '.gradle', '.idea', 'build', 'node_modules', 'Pods']);
const MAX_TEXT_BYTES = 2 * 1024 ** 2;

export interface Evidence { file: string; line: number }

/** Lists files as repository-style paths (forward slashes), in a stable order. */
export function listFiles(root: string, folder = ''): string[] {
  const entries = readdirSync(path.join(root, folder), { withFileTypes: true });
  return entries.flatMap((entry) => {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : listFiles(root, name);
    return entry.isFile() ? [name] : [];
  }).sort();
}

/** Reads a text file from inside the app copy. Anything outside it is refused. */
export function readSource(root: string, file: string): string | undefined {
  const full = path.resolve(root, file);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`Outside the app folder: ${file}`);
  if (!existsSync(full) || !statSync(full).isFile() || statSync(full).size > MAX_TEXT_BYTES) return undefined;
  return readFileSync(full, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
}

/** Blanks out comments but keeps every line in place, so switched-off code is not mistaken for a feature. */
export function withoutComments(text: string): string {
  return text
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

export const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;
