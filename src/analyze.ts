import { type Evidence, lineAt, listFiles, readSource, withoutComments } from './source.ts';

interface Fact extends Evidence { value: string }
interface Screen extends Evidence { name: string; route?: string }

export interface AppInformation {
  repoUrl: string;
  commit: string;
  framework: 'flutter' | 'react-native' | 'android' | 'unknown';
  /** "full" reads screens and routes; "basic" reads only the Android project details. */
  depth: 'full' | 'basic';
  name: Fact | null;
  packageName: Fact | null;
  version: Fact | null;
  permissions: Fact[];
  externalApps: Fact[];
  integrations: Fact[];
  languages: Fact[];
  screens: Screen[];
  /** Widgets no other file mentions. Features built only on these are probably not reachable. */
  unusedWidgets: Screen[];
  codeFiles: number;
}

/** What a dependency tells us about the app. */
const INTEGRATIONS: Record<string, string> = {
  audioplayers: 'Audio playback', camera: 'Camera', cloud_firestore: 'Firebase Firestore (online data)',
  firebase_auth: 'Firebase sign-in', firebase_messaging: 'Push notifications', flame: 'Flame game engine',
  geolocator: 'Location', google_mobile_ads: 'Google AdMob ads', google_sign_in: 'Google sign-in',
  image_picker: 'Photo and video picker', in_app_purchase: 'In-app purchases', just_audio: 'Audio playback',
  purchases_flutter: 'In-app purchases (RevenueCat)', sqflite: 'On-device database',
  supabase_flutter: 'Supabase (online data)', video_player: 'Video playback',
};

function findAll(root: string, files: string[], pattern: RegExp): (Evidence & { match: RegExpExecArray })[] {
  return files.flatMap((file) => {
    const text = withoutComments(readSource(root, file) ?? '');
    return [...text.matchAll(pattern)].map((match) => ({ file, line: lineAt(text, match.index), match }));
  });
}

function firstFact(root: string, files: string[], pattern: RegExp): Fact | null {
  const found = findAll(root, files, pattern)[0];
  return found ? { value: found.match[1]!, file: found.file, line: found.line } : null;
}

const unique = (facts: Fact[]) => facts.filter((f, i) => facts.findIndex((g) => g.value === f.value) === i);

function androidDetails(root: string, prefix: string) {
  const manifest = [`${prefix}app/src/main/AndroidManifest.xml`];
  const gradle = [`${prefix}app/build.gradle.kts`, `${prefix}app/build.gradle`];
  // XML comments are removed the same way: blanked, with lines kept.
  const xml = (readSource(root, manifest[0]!) ?? '').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
  const scan = (pattern: RegExp): Fact[] =>
    unique([...xml.matchAll(pattern)].map((m) => ({ value: m[1]!, file: manifest[0]!, line: lineAt(xml, m.index) })));

  let name = scan(/<application\b[^>]*?android:label="([^"]+)"/g)[0] ?? null;
  const resource = name && /^@string\/(\w+)$/.exec(name.value);
  if (resource) {
    name = firstFact(root, [`${prefix}app/src/main/res/values/strings.xml`],
      new RegExp(`<string name="${resource[1]}"[^>]*>([^<]+)</string>`, 'g'));
  }
  const queries = /<queries>[\s\S]*?<\/queries>/.exec(xml);
  const externalApps = scan(/<data\b[^>]*android:scheme="([^"]+)"/g)
    .filter((f) => !['http', 'https', 'mailto', 'tel', 'sms'].includes(f.value))
    .filter((f) => queries && f.line >= lineAt(xml, queries.index) && f.line <= lineAt(xml, queries.index + queries[0].length));
  return {
    name,
    packageName: firstFact(root, gradle, /\bapplicationId\s*=?\s*["']([^"']+)["']/g),
    permissions: scan(/<uses-permission\b[^>]*android:name="([^"]+)"/g),
    externalApps,
  };
}

function flutterScreens(root: string, code: string[]): Screen[] {
  const constants = new Map(findAll(root, code, /\bstatic\s+const\s+(?:String\s+)?(\w+)\s*=\s*['"](\/[^'"]*)['"]/g)
    .map(({ match }) => [match[1]!, match[2]!]));
  const routes = new Map<string, string>();
  for (const file of code) {
    const text = withoutComments(readSource(root, file) ?? '');
    for (const block of text.split(/\b(?=GoRoute\(|GetPage\()/).slice(1)) {
      const route = /\b(?:path|name):\s*(?:['"](\/[^'"]*)['"]|\w+\.(\w+))/.exec(block);
      const url = route?.[1] ?? constants.get(route?.[2] ?? '');
      const screen = [...block.matchAll(/\b(\w+(?:Screen|Page|View))\(/g)].at(-1)?.[1];
      if (url && screen && !routes.has(screen)) routes.set(screen, url);
    }
  }
  return findAll(root, code, /\bclass\s+([A-Z]\w*(?:Screen|Page))\s+extends\s+(?:Stateless|Stateful|Consumer|ConsumerStateful|Hook|Get)\w*/g)
    .map(({ match, file, line }) => {
      const route = routes.get(match[1]!);
      return { name: match[1]!, ...(route ? { route } : {}), file, line };
    });
}

function unusedWidgets(root: string, code: string[]): Screen[] {
  const texts = new Map(code.map((file) => [file, withoutComments(readSource(root, file) ?? '')]));
  return findAll(root, code, /\bclass\s+([A-Z]\w*)\s+extends\s+(?:Stateless|Stateful)Widget\b/g)
    .filter(({ match, file }) => {
      const word = new RegExp(`\\b${match[1]}\\b`);
      const usedElsewhere = [...texts].some(([other, text]) => other !== file && word.test(text));
      // "Name({" is the constructor itself; any other "Name(" or "Name." is a use.
      const usedHere = new RegExp(`\\b${match[1]}(?:\\((?!\\{)|\\.)`).test(texts.get(file)!);
      return !usedElsewhere && !usedHere;
    })
    .map(({ match, file, line }) => ({ name: match[1]!, file, line }));
}

export function analyzeApp(root: string, repoUrl: string, commit: string): AppInformation {
  const files = listFiles(root);
  const base = { repoUrl, commit, languages: [], screens: [], unusedWidgets: [], integrations: [], version: null };

  if (/^\s+flutter:\s*$/m.test(readSource(root, 'pubspec.yaml') ?? '')) {
    const code = files.filter((f) => f.startsWith('lib/') && f.endsWith('.dart'));
    const pubspec = ['pubspec.yaml'];
    const android = androidDetails(root, 'android/');
    const integrations = findAll(root, pubspec, /^ {2}(\w+):/gm)
      .filter(({ match }) => Object.hasOwn(INTEGRATIONS, match[1]!))
      .map(({ match, file, line }) => ({ value: INTEGRATIONS[match[1]!]!, file, line }));
    const languages = findAll(root, code, /supportedLocales:\s*(?:const\s*)?(?:<Locale>)?\[([\s\S]*?)\]/g)
      .flatMap(({ match, file, line }) =>
        [...match[1]!.matchAll(/Locale\(\s*['"](\w+)['"]/g)].map((m) => ({ value: m[1]!, file, line })));
    return {
      ...base, ...android, framework: 'flutter', depth: 'full',
      name: android.name ?? firstFact(root, pubspec, /^name:\s*(\S+)/gm),
      version: firstFact(root, pubspec, /^version:\s*["']?([\w.+-]+)/gm),
      integrations: unique(integrations),
      languages: unique(languages),
      screens: flutterScreens(root, code),
      unusedWidgets: unusedWidgets(root, code),
      codeFiles: code.length,
    };
  }

  const hasAndroidFolder = files.some((f) => f === 'android/app/src/main/AndroidManifest.xml');
  const reactNative = /"react-native"\s*:/.test(readSource(root, 'package.json') ?? '');
  const native = files.some((f) => f === 'app/src/main/AndroidManifest.xml');
  return {
    ...base,
    ...androidDetails(root, hasAndroidFolder ? 'android/' : ''),
    framework: reactNative ? 'react-native' : native ? 'android' : 'unknown',
    depth: 'basic',
    codeFiles: files.filter((f) => /\.(kt|java|js|jsx|ts|tsx|cs|dart|go|swift)$/.test(f)).length,
  };
}
