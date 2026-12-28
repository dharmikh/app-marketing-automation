import { type Evidence, lineAt, readSource, withoutComments } from './source.ts';

export interface BrandColor extends Evidence { hex: string; names: string[]; uses: number }
export interface ThemeColor extends Evidence { role: string; hex: string }

const HEX = /\bColor\(\s*0x([0-9a-f]{8})\s*\)/gi;
const toHex = (argb: string) => `#${argb.slice(2).toUpperCase()}${argb.slice(0, 2).toUpperCase() === 'FF' ? '' : argb.slice(0, 2).toUpperCase()}`;

/** Finds Flutter color constants, follows aliases, and counts how often each color is used. */
export function flutterColors(root: string, code: string[]): { palette: BrandColor[]; theme: ThemeColor[] } {
  const texts = code.map((file) => ({ file, text: withoutComments(readSource(root, file) ?? '') }));
  const definitions = new Map<string, { value: string; file: string; line: number }>();
  for (const { file, text } of texts) {
    const classes = [...text.matchAll(/^(?:abstract |final )*class\s+(\w+)/gm)];
    for (const m of text.matchAll(/\bstatic\s+(?:const|final)\s+(?:Color\s+)?(\w+)\s*=\s*((?:const\s+)?Color\(\s*0x[0-9a-f]{8}\s*\)|\w+\.\w+)\s*;/gi)) {
      const owner = classes.filter((c) => c.index < m.index).at(-1)?.[1];
      if (owner) definitions.set(`${owner}.${m[1]}`, { value: m[2]!, file, line: lineAt(text, m.index) });
    }
  }
  const resolve = (value: string, depth = 0): string | undefined => {
    const direct = new RegExp(HEX.source, 'i').exec(value);
    if (direct) return toHex(direct[1]!);
    if (value === 'Colors.white') return '#FFFFFF';
    if (value === 'Colors.black') return '#000000';
    const next = definitions.get(value);
    return next && depth < 10 ? resolve(next.value, depth + 1) : undefined;
  };

  const colors = new Map<string, BrandColor>();
  for (const [name, { file, line }] of definitions) {
    const hex = resolve(name);
    if (!hex) continue;
    const color = colors.get(hex) ?? { hex, names: [], uses: 0, file, line };
    color.names.push(name);
    colors.set(hex, color);
  }
  const definitionLines = new Set([...definitions.values()].map((d) => `${d.file}:${d.line}`));
  for (const { file, text } of texts) {
    for (const m of text.matchAll(/\b[A-Z]\w*\.\w+\b|\bColor\(\s*0x[0-9a-f]{8}\s*\)/gi)) {
      const line = lineAt(text, m.index);
      if (definitionLines.has(`${file}:${line}`)) continue;
      const hex = m[0].startsWith('Color(') || definitions.has(m[0]) ? resolve(m[0]) : undefined;
      if (!hex) continue;
      const color = colors.get(hex) ?? { hex, names: [], uses: 0, file, line };
      color.uses += 1;
      colors.set(hex, color);
    }
  }

  const theme: ThemeColor[] = [];
  for (const { file, text } of texts) {
    for (const block of text.matchAll(/\b(?:ThemeData|ColorScheme(?:\.\w+)?)\(/g)) {
      const part = text.slice(block.index, block.index + 1500);
      for (const m of part.matchAll(/\b(primary|secondary|surface|seedColor|scaffoldBackgroundColor):\s*((?:const\s+)?Color\([^)]*\)|\w+\.\w+)/g)) {
        const hex = resolve(m[2]!);
        if (hex && !theme.some((c) => c.role === m[1])) theme.push({ role: m[1]!, hex, file, line: lineAt(text, block.index + m.index) });
      }
    }
  }
  return { palette: [...colors.values()].sort((a, b) => b.uses - a.uses || a.hex.localeCompare(b.hex)), theme };
}

/** Reads <color> values from Android resource files. */
export function androidColors(root: string, files: string[]): BrandColor[] {
  return files.filter((f) => /(?:^|\/)app\/src\/main\/res\/values\/[^/]+\.xml$/.test(f)).flatMap((file) => {
    const text = (readSource(root, file) ?? '').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
    return [...text.matchAll(/<color name="(\w+)">\s*#([0-9a-f]{6}|[0-9a-f]{8})\s*<\/color>/gi)].map((m) => ({
      hex: toHex(m[2]!.length === 6 ? `FF${m[2]}` : m[2]!), names: [m[1]!], uses: 0, file, line: lineAt(text, m.index),
    }));
  });
}
