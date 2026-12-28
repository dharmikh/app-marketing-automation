import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { extractAssets, STOCK_ICONS } from '../src/assets.ts';
import { imageSize } from '../src/images.ts';
import { brandPreview } from '../src/preview.ts';

function png(width: number, height: number, extra = ''): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(0x89504e47, 0);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(extra)]);
}

function write(root: string, files: Record<string, string | Buffer>): void {
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), data);
  }
}

function setup(t: TestContext, files: Record<string, string | Buffer>) {
  const base = mkdtempSync(path.join(tmpdir(), 'ama-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  write(path.join(base, 'app'), files);
  return { app: path.join(base, 'app'), out: path.join(base, 'out') };
}

const RES = 'android/app/src/main/res';
const lottie = JSON.stringify({ v: '5.5', fr: 30, layers: [] });
const appFiles = {
  'pubspec.yaml': 'name: demo\nflutter:\n  assets:\n    - assets/images/\n    - assets/anim/\n    # - assets/old/\n  fonts:\n    - family: Brand Sans\n      fonts:\n        - asset: fonts/brand.ttf\n',
  'android/app/src/main/AndroidManifest.xml': '<application android:icon="@mipmap/app_icon"/>',
  [`${RES}/mipmap-hdpi/app_icon.png`]: png(72, 72),
  [`${RES}/mipmap-xxxhdpi/app_icon.png`]: png(192, 192),
  [`${RES}/values/colors.xml`]: '<resources>\n<color name="bg">#003246</color>\n<!-- <color name="old">#111111</color> -->\n</resources>',
  'android/app/google-services.json': '{"api_key":"private"}',
  'assets/images/photo.png': png(1200, 1500),
  'assets/images/deep/hidden.png': png(5, 5),
  'assets/anim/coins.json': lottie,
  'assets/anim/config.json': '{"api_key":"private"}',
  'assets/old/unused.png': png(9, 9),
  'fonts/brand.ttf': 'font',
  'lib/colors.dart': 'class Base {\n  static const Color accent = Color(0xFFD99B7F);\n}\nclass Brand {\n  static const Color main = Base.accent;\n  // static const Color old = Color(0xFF123456);\n}\n',
  'lib/main.dart': "final t = ThemeData(scaffoldBackgroundColor: Brand.main);\nfinal b = [Brand.main, Base.accent, const Color(0x80FF0000)];\nfinal f = GoogleFonts.outfit(fontSize: 3);\n",
};

test('image sizes are read from every supported format', () => {
  assert.deepEqual(imageSize(png(1200, 628)), { width: 1200, height: 628 });
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x40, 1, 0xc8, 0])]);
  assert.deepEqual(imageSize(gif), { width: 320, height: 200 });
  // An APP0 block and a C4 table come before the real size marker.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc4, 0, 4, 9, 9, 0xff, 0xc2, 0, 11, 8, 4, 0, 2, 0x40, 3, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { width: 576, height: 1024 });
  const webp = (kind: string, fill: (b: Buffer) => void) => {
    const b = Buffer.alloc(30);
    b.write('RIFF', 0); b.write('WEBP', 8); b.write(kind, 12);
    fill(b);
    return b;
  };
  assert.deepEqual(imageSize(webp('VP8X', (b) => { b.writeUIntLE(1079, 24, 3); b.writeUIntLE(1919, 27, 3); })), { width: 1080, height: 1920 });
  assert.deepEqual(imageSize(webp('VP8 ', (b) => { b.writeUInt16LE(640, 26); b.writeUInt16LE(480, 28); })), { width: 640, height: 480 });
  assert.deepEqual(imageSize(webp('VP8L', (b) => b.writeUInt32LE((511 | (255 << 14)) >>> 0, 21))), { width: 512, height: 256 });
  assert.equal(imageSize(Buffer.from('not an image')), undefined);
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), undefined);
});

test('only shipped media is copied, never settings or keys', (t) => {
  const { app, out } = setup(t, appFiles);
  const brand = extractAssets(app, out, 'c1');
  assert.deepEqual(brand.assets.map((a) => a.file).sort(), [
    'branding/animations/coins.json', 'branding/fonts/brand.ttf', 'branding/images/photo.png', 'icons/app_icon.png', 'logo/logo.png',
  ]);
  for (const a of brand.assets) assert.deepEqual(readFileSync(path.join(out, a.file)), readFileSync(path.join(app, a.source)));
  assert.equal(brand.logo?.width, 192);
  assert.match(brand.warnings.join(), /only 192 px wide/);
  assert.deepEqual(brand.fonts, ['Brand Sans', 'outfit (Google Fonts)']);
});

test('colors follow aliases and are counted', (t) => {
  const { app, out } = setup(t, appFiles);
  const { palette, theme } = extractAssets(app, out, 'c1');
  assert.deepEqual(palette.map((c) => [c.hex, c.uses, c.names]), [
    ['#D99B7F', 3, ['Base.accent', 'Brand.main']], ['#FF000080', 1, []], ['#003246', 0, ['bg']],
  ]);
  assert.deepEqual(theme.map((c) => [c.role, c.hex, c.line]), [['scaffoldBackgroundColor', '#D99B7F', 1]]);
});

test('a stock icon never becomes the logo', (t) => {
  const stock = png(1024, 1024, 'stock');
  const hash = createHash('sha256').update(stock).digest('hex');
  STOCK_ICONS.add(hash);
  t.after(() => STOCK_ICONS.delete(hash));
  const ios = 'ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-1024x1024@1x.png';
  const first = setup(t, { ...appFiles, [ios]: stock });
  const brand = extractAssets(first.app, first.out, 'c1');
  assert.equal(brand.logo?.width, 192);
  assert.match(brand.warnings.join(), /stock Flutter icon was ignored/);
  const second = setup(t, { [ios]: stock });
  assert.equal(extractAssets(second.app, second.out, 'c1').logo, null);
});

test('running again keeps your logo and screenshots, and clears old copies', (t) => {
  const { app, out } = setup(t, appFiles);
  extractAssets(app, out, 'c1');
  write(out, { 'logo/custom-logo.png': png(1024, 1024), 'screenshots/one.png': 'mine' });
  rmSync(path.join(app, 'assets/images/photo.png'));
  const brand = extractAssets(app, out, 'c2');
  assert.deepEqual([brand.logo?.file, brand.logo?.source], ['logo/custom-logo.png', 'supplied by you']);
  assert.ok(existsSync(path.join(out, 'screenshots/one.png')));
  assert.ok(!existsSync(path.join(out, 'branding/images/photo.png')));
  assert.doesNotMatch(brand.warnings.join(), /logo/i);
});

test('the preview page escapes text from the app', (t) => {
  const { app, out } = setup(t, appFiles);
  const page = brandPreview('<script>x</script>', extractAssets(app, out, 'c1'), out);
  assert.ok(!page.includes('<script>'));
  assert.ok(page.includes(`src="data:image/png;base64,${png(1200, 1500).toString('base64')}"`));
});
