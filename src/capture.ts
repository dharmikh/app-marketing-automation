import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { imageSize } from './images.ts';
import { mp4Info, type VideoInfo, webmInfo } from './video.ts';

/** Positions are fractions of the screen (0 to 1), so a plan works on any screen size. */
type Point = [number, number];
type Action =
  | { do: 'start'; fresh?: boolean }
  | { do: 'tap' | 'doubleTap'; at: Point }
  | { do: 'hold'; at: Point; seconds: number }
  | { do: 'swipe'; from: Point; to: Point; ms?: number }
  | { do: 'wait'; seconds: number }
  | { do: 'back' }
  | { do: 'screenshot'; name: string; note?: string };
/** `note` is kept with the result, for example to flag content that needs permission before use in ads. */
export type Step = Action | { do: 'record'; name: string; note?: string; steps: Action[] };
/**
 * `testApp` is the package name of a separate copy built only for capturing. It must end in ".capture",
 * so it can sit next to the real app without touching the owner's data.
 */
export interface CapturePlan { testApp?: string; steps: Step[] }
export interface Capture { file: string; width: number; height: number; seconds?: number; fps?: number; bytes: number; note?: string }

const MAX_RECORD_SECONDS = 170; // Android stops a recording at 180.
const TEST_APP = /^\w+(\.\w+)*\.capture$/;
const RECORD_WIDTH = 720;
const MIN_FPS = 12; // Below this, movement in a finished ad looks broken.
const BLANK_PNG_BYTES = 20_000; // A one-color Full HD screen compresses to less than this.

/** Lists everything wrong with a plan before the phone is touched. */
export function checkPlan(plan: CapturePlan): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  const inside = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && n >= 0 && n <= 1);
  const time = (n: unknown, max: number) => typeof n === 'number' && n > 0 && n <= max;
  const check = (step: Step, where: string, recording: boolean): void => {
    const bad = (text: string) => problems.push(`${where}: ${text}`);
    if (step.do === 'screenshot' || step.do === 'record') {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(step.name ?? '')) bad('name must use only a-z, 0-9 and -');
      const key = `${step.do}/${step.name}`;
      if (names.has(key)) bad(`"${step.name}" is used twice`);
      names.add(key);
    }
    switch (step.do) {
      case 'start': case 'back': case 'screenshot': break;
      case 'tap': case 'doubleTap': if (!inside(step.at)) bad('"at" must be two numbers from 0 to 1'); break;
      case 'hold': if (!inside(step.at) || !time(step.seconds, 10)) bad('needs "at" and up to 10 "seconds"'); break;
      case 'swipe': if (!inside(step.from) || !inside(step.to)) bad('needs "from" and "to"'); break;
      case 'wait': if (!time(step.seconds, 60)) bad('"seconds" must be from 0 to 60'); break;
      case 'record':
        if (recording) bad('a recording cannot contain another one');
        else if (!step.steps?.length) bad('has no steps');
        else step.steps.forEach((s, i) => check(s, `${where}.${i + 1}`, true));
        break;
      default: bad(`unknown action "${(step as { do: string }).do}"`);
    }
  };
  if (plan.testApp !== undefined && !TEST_APP.test(plan.testApp)) problems.push('testApp must be a package name ending in ".capture"');
  if (!plan.steps?.length) problems.push('The plan has no steps');
  plan.steps?.forEach((step, i) => check(step, `Step ${i + 1}`, false));
  return problems;
}

export function findAdb(): string {
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')];
  for (const sdk of sdks) {
    const adb = sdk && path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
    if (adb && existsSync(adb)) return adb;
  }
  throw new Error('adb was not found. Install Android SDK Platform-Tools or set ANDROID_HOME.');
}

/** Picks the connected device from the output of "adb devices". */
export function pickDevice(output: string, wanted = process.env.CAPTURE_DEVICE): string {
  const ready = output.split(/\r?\n/).map((l) => /^(\S+)\s+device\b/.exec(l)?.[1]).filter((d): d is string => Boolean(d));
  if (wanted) {
    if (!ready.includes(wanted)) throw new Error(`Device ${wanted} is not connected`);
    return wanted;
  }
  if (!ready.length) throw new Error('No phone or emulator is connected');
  if (ready.length > 1) throw new Error(`Several devices are connected. Set CAPTURE_DEVICE to one of: ${ready.join(', ')}`);
  return ready[0]!;
}

/** Checks which window is in front. System dialogs count as a problem even when the app is behind them. */
export function focusProblem(dumpsys: string, packageName: string): string | undefined {
  const windows = [...dumpsys.matchAll(/mCurrentFocus=(.*)/g)].map((m) => m[1]!.trim()).filter((w) => w !== 'null');
  if (windows.length && windows.every((w) => w.includes(` ${packageName}/`))) return undefined;
  return `The app is not in front. On screen: ${windows.join(', ') || 'nothing'}`;
}

/** A playable file can still be cut short or jerky, so its length and frames are checked too. */
export function recordingProblem({ seconds, fps }: VideoInfo, performed: number): string | undefined {
  if (seconds < performed * 0.8 - 1) return `is cut short: ${seconds.toFixed(1)} s of ${performed.toFixed(1)} s`;
  if (fps < MIN_FPS) return `is jerky: ${fps.toFixed(1)} frames per second, at least ${MIN_FPS} needed`;
  return undefined;
}

export async function runCapture(plan: CapturePlan, packageName: string, output: string, log: (line: string) => void): Promise<Capture[]> {
  if (!/^[\w.]+$/.test(packageName)) throw new Error('Invalid package name');
  const adb = findAdb();
  const run = (args: string[], timeout = 30_000): Buffer => {
    const result = spawnSync(adb, args, { timeout, maxBuffer: 64 * 1024 ** 2, windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`adb ${args.slice(0, 5).join(' ')} failed: ${result.stderr.toString().trim()}`);
    return result.stdout;
  };
  const device = pickDevice(run(['devices']).toString());
  const shell = (...args: string[]) => run(['-s', device, 'shell', ...args]).toString();
  const isEmulator = shell('getprop', 'ro.kernel.qemu').trim() === '1' || shell('getprop', 'ro.boot.qemu').trim() === '1';
  if (!shell('pm', 'list', 'packages', packageName).split(/\s+/).includes(`package:${packageName}`)) {
    throw new Error(`${packageName} is not installed on ${device}`);
  }
  const screen = /(\d+)x(\d+)/.exec(shell('wm', 'size').trim().split('\n').at(-1)!)!;
  const px = ([x, y]: Point) => [Math.round(x * Number(screen[1])), Math.round(y * Number(screen[2]))].map(String);

  // Never tap or capture anything except the app itself.
  const requireApp = () => {
    const problem = focusProblem(shell('dumpsys', 'window'), packageName);
    if (problem) throw new Error(problem);
  };
  const demo = (...extra: string[]) => shell('am', 'broadcast', '-a', 'com.android.systemui.demo', '-e', 'command', ...extra);

  const captures: Capture[] = [];
  const act = async (step: Action): Promise<void> => {
    if (!['start', 'wait'].includes(step.do)) requireApp();
    switch (step.do) {
      case 'start':
        shell('am', 'force-stop', packageName);
        if (step.fresh) {
          if (!isEmulator && !TEST_APP.test(packageName)) {
            throw new Error('"fresh" erases the app\'s data. On a phone it is only allowed for a separate test app');
          }
          shell('pm', 'clear', packageName);
        }
        shell('monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1');
        break;
      case 'tap': shell('input', 'tap', ...px(step.at)); break;
      case 'doubleTap': shell(`input tap ${px(step.at).join(' ')} & sleep 0.12; input tap ${px(step.at).join(' ')}; wait`); break;
      case 'hold': shell('input', 'swipe', ...px(step.at), ...px(step.at), String(step.seconds * 1000)); break;
      case 'swipe': shell('input', 'swipe', ...px(step.from), ...px(step.to), String(step.ms ?? 300)); break;
      case 'wait': await sleep(step.seconds * 1000); break;
      case 'back': shell('input', 'keyevent', 'KEYCODE_BACK'); break;
      case 'screenshot': {
        const png = run(['-s', device, 'exec-out', 'screencap', '-p']);
        requireApp();
        const size = imageSize(png);
        if (!size) throw new Error(`Screenshot "${step.name}" is not a valid image`);
        if (png.length < BLANK_PNG_BYTES) throw new Error(`Screenshot "${step.name}" is blank`);
        save(`screenshots/${step.name}.png`, png, size, step.note);
      }
    }
  };
  const save = (file: string, data: Buffer, details: { width: number; height: number; seconds?: number; fps?: number }, note?: string) => {
    const target = path.join(output, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(`${target}.part`, data);
    renameSync(`${target}.part`, target);
    captures.push({ file, ...details, bytes: data.length, ...(note ? { note } : {}) });
    log(`SAVED      ${file} (${details.width} x ${details.height}${details.seconds ? `, ${details.seconds.toFixed(1)} s, ${details.fps} fps` : ''})`);
  };
  const perform = async (steps: Action[]): Promise<void> => {
    await sleep(1000);
    for (const step of steps) await act(step);
    requireApp();
  };
  const keep = (name: string, extension: string, data: Buffer, info: VideoInfo | undefined, performed: number, note?: string): void => {
    if (!info) throw new Error(`Recording "${name}" is not a playable video`);
    const problem = recordingProblem(info, performed);
    if (problem) throw new Error(`Recording "${name}" ${problem}`);
    const { width, height, seconds, fps } = info;
    save(`screen-recordings/${name}.${extension}`, data, { width, height, seconds, fps: Math.round(fps) }, note);
  };

  /** An emulator records on this computer, which is much smoother than encoding inside the virtual phone. */
  const recordOnComputer = async (name: string, steps: Action[], note?: string): Promise<void> => {
    const pulled = path.resolve(output, `${name}-unfinished.webm`);
    const emu = (...args: string[]) => {
      const reply = run(['-s', device, 'emu', 'screenrecord', ...args]).toString();
      if (!/^OK/m.test(reply)) throw new Error(`The emulator could not record: ${reply.trim()}`);
    };
    rmSync(pulled, { force: true });
    requireApp();
    const height = Math.round((RECORD_WIDTH * Number(screen[2])) / Number(screen[1]) / 2) * 2;
    emu('start', '--size', `${RECORD_WIDTH}x${height}`, '--fps', '30', '--bit-rate', '12M', '--time-limit', String(MAX_RECORD_SECONDS), pulled);
    const startedAt = Date.now();
    let performed = 0;
    try {
      try {
        await perform(steps);
      } finally {
        performed = (Date.now() - startedAt) / 1000;
        emu('stop');
      }
      let info: VideoInfo | undefined;
      for (let i = 0; i < 20 && !info; i++) { // The file is finished shortly after the stop command.
        await sleep(500);
        if (existsSync(pulled)) info = webmInfo(readFileSync(pulled));
      }
      keep(name, 'webm', existsSync(pulled) ? readFileSync(pulled) : Buffer.alloc(0), info, performed, note);
    } finally {
      rmSync(pulled, { force: true });
    }
  };

  const recordOnPhone = async (name: string, steps: Action[], note?: string): Promise<void> => {
    const remote = `/sdcard/${name}-capture.mp4`;
    const local = path.join(output, `${name}.pulled`);
    requireApp();
    const recorder = spawn(adb, ['-s', device, 'shell', 'screenrecord', '--bit-rate', '16000000', '--time-limit', String(MAX_RECORD_SECONDS), remote],
      { windowsHide: true, stdio: 'ignore' });
    const finished = new Promise<void>((resolve) => { recorder.on('close', () => resolve()); recorder.on('error', () => resolve()); });
    const startedAt = Date.now();
    let performed = 0;
    try {
      await perform(steps);
    } finally {
      performed = (Date.now() - startedAt) / 1000;
      // Phones drop a still ending. Changing the clock adds one last frame, which keeps the full length.
      demo('clock', '-e', 'hhmm', '1001');
      await sleep(400);
      // An interrupt lets Android finish the file. Killing it would leave it unplayable.
      spawnSync(adb, ['-s', device, 'shell', 'pkill', '-INT', 'screenrecord'], { windowsHide: true });
      await Promise.race([finished, sleep(10_000, undefined, { ref: false })]);
    }
    try {
      run(['-s', device, 'pull', remote, local], 120_000);
      const data = readFileSync(local);
      keep(name, 'mp4', data, mp4Info(data), performed, note);
    } finally {
      rmSync(local, { force: true });
      shell('rm', '-f', remote);
      demo('clock', '-e', 'hhmm', '1000');
    }
  };

  mkdirSync(output, { recursive: true });
  const demoBefore = shell('settings', 'get', 'global', 'sysui_demo_allowed').trim();
  try {
    // A clean status bar: no notifications, names or real time.
    shell('settings', 'put', 'global', 'sysui_demo_allowed', '1');
    demo('enter');
    demo('clock', '-e', 'hhmm', '1000');
    shell('cmd', 'statusbar', 'send-disable-flag', 'notification-icons');
    demo('battery', '-e', 'level', '100', '-e', 'plugged', 'false');
    demo('network', '-e', 'wifi', 'show', '-e', 'level', '4', '-e', 'fully', 'true', '-e', 'mobile', 'hide');
    for (const step of plan.steps) await (step.do !== 'record' ? act(step)
      : (isEmulator ? recordOnComputer : recordOnPhone)(step.name, step.steps, step.note));
  } finally {
    demo('exit');
    shell('cmd', 'statusbar', 'send-disable-flag', 'none');
    if (demoBefore === 'null') shell('settings', 'delete', 'global', 'sysui_demo_allowed');
    else shell('settings', 'put', 'global', 'sysui_demo_allowed', demoBefore);
  }
  return captures;
}
