import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { analyzeApp } from '../src/analyze.ts';
import { checkReview, type FeatureReview, reviewToMarkdown } from '../src/features.ts';
import { readSource } from '../src/source.ts';

function makeApp(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'ama-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

const flutterApp = {
  'pubspec.yaml': 'name: demo_app\nversion: 2.3.0+7\ndependencies:\n  flutter:\n    sdk: flutter\n  sqflite: ^2.0.0\n  # camera: ^1.0.0\n',
  'android/app/build.gradle.kts': '// applicationId = "wrong.id"\napplicationId = "com.demo.app"\n',
  'android/app/src/main/AndroidManifest.xml':
    '<manifest>\n<!-- <uses-permission android:name="android.permission.CAMERA"/> -->\n<uses-permission android:name="android.permission.INTERNET"/>\n' +
    '<application\n android:label="@string/app_name">\n<data android:scheme="mylink"/>\n</application>\n<queries>\n<data android:scheme="otherapp"/>\n</queries>\n</manifest>',
  'android/app/src/main/res/values/strings.xml': '<resources><string name="app_name">Demo ऐप</string></resources>',
  'lib/routes.dart': "class R { static const String home = '/home'; }\r\nfinal r = GoRouter(routes: [\r\n  GoRoute(path: R.home, builder: (c, s) => Wrap(child: const HomeScreen())),\r\n" +
    "  // GoRoute(path: '/old', builder: (c, s) => const OldScreen()),\r\n]);",
  'lib/home.dart': 'class HomeScreen extends StatelessWidget {\n  const HomeScreen({super.key});\n  build() => const Inner();\n}\nclass Inner extends StatelessWidget {\n  const Inner({super.key});\n}\n',
  'lib/unused.dart': '// line one\nclass GhostCard extends StatelessWidget {\n  const GhostCard({super.key});\n}\n',
  'lib/main.dart': "// GhostCard()\nfinal app = MaterialApp(supportedLocales: const [Locale('en'), Locale('hi')]);\n",
};

test('a Flutter app is read correctly, ignoring commented-out code', (t) => {
  const info = analyzeApp(makeApp(t, flutterApp), 'https://github.com/o/demo', 'c1');
  assert.equal(info.framework, 'flutter');
  assert.deepEqual([info.name?.value, info.packageName?.value, info.packageName?.line, info.version?.value],
    ['Demo ऐप', 'com.demo.app', 2, '2.3.0+7']);
  assert.deepEqual(info.permissions.map((p) => p.value), ['android.permission.INTERNET']);
  assert.deepEqual(info.externalApps.map((a) => a.value), ['otherapp']);
  assert.deepEqual(info.integrations.map((i) => i.value), ['On-device database']);
  assert.deepEqual(info.languages.map((l) => l.value), ['en', 'hi']);
  assert.deepEqual(info.screens, [{ name: 'HomeScreen', route: '/home', file: 'lib/home.dart', line: 1 }]);
  assert.deepEqual(info.unusedWidgets, [{ name: 'GhostCard', file: 'lib/unused.dart', line: 2 }]);
});

test('other app types get a basic analysis, clearly marked', (t) => {
  const native = analyzeApp(makeApp(t, {
    'app/src/main/AndroidManifest.xml': '<manifest><application android:label="Native"/></manifest>',
    'app/build.gradle': "applicationId 'com.demo.nativeapp'",
  }), 'u', 'c');
  assert.deepEqual([native.framework, native.depth, native.name?.value, native.packageName?.value],
    ['android', 'basic', 'Native', 'com.demo.nativeapp']);
  const empty = analyzeApp(makeApp(t, { 'readme.txt': 'x' }), 'u', 'c');
  assert.deepEqual([empty.framework, empty.name], ['unknown', null]);
});

test('features need real, active code as proof', (t) => {
  const root = makeApp(t, flutterApp);
  const item = (file: string, text: string) => ({ name: 'Home', details: 'Shows home.', evidence: [{ file, text }] });
  const review = (evidence: ReturnType<typeof item>, commit = 'c1'): FeatureReview => ({
    commit, category: 'Demo', type: 'App', summary: 'A demo.', audience: 'Testers',
    features: [{ ...evidence, strength: 'strong' }], doNotClaim: [], warnings: [],
  });
  const good = review(item('lib/unused.dart', 'class GhostCard'));
  assert.deepEqual(checkReview(root, good, 'c1'), []);
  assert.match(reviewToMarkdown(root, analyzeApp(root, 'u', 'c1'), good), /lib\/unused\.dart:2/);

  assert.match(checkReview(root, good, 'c2').join(), /review is for c1/);
  assert.match(checkReview(root, review(item('lib/home.dart', 'exportVideo()')), 'c1').join(), /quote not found/);
  assert.match(checkReview(root, review(item('lib/main.dart', 'GhostCard()')), 'c1').join(), /quote not found/);
  assert.match(checkReview(root, review(item('lib/none.dart', 'x')), 'c1').join(), /does not exist/);
  assert.match(checkReview(root, review({ ...item('', ''), evidence: [] }), 'c1').join(), /no evidence/);
  assert.throws(() => readSource(root, '../secret.txt'), /Outside the app folder/);
});
