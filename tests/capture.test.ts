import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CapturePlan, checkPlan, focusProblem, pickDevice, recordingProblem } from '../src/capture.ts';
import { mp4Info, webmInfo } from '../src/video.ts';

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4);
  return Buffer.concat([head, body]);
};
const mvhd = (scale: number, length: number) => {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(scale, 12);
  b.writeUInt32BE(length, 16);
  return box('mvhd', b);
};
const tkhd = (width: number, height: number) => {
  const b = Buffer.alloc(84);
  b.writeUInt32BE(width * 65536, 76);
  b.writeUInt32BE(height * 65536, 80);
  return box('tkhd', b);
};
const stts = (...entries: [number, number][]) => {
  const b = Buffer.alloc(8 + entries.length * 8);
  b.writeUInt32BE(entries.length, 4);
  entries.forEach(([count, length], i) => { b.writeUInt32BE(count, 8 + i * 8); b.writeUInt32BE(length, 12 + i * 8); });
  const header = Buffer.alloc(24);
  header.writeUInt32BE(1000, 12);
  return box('mdia', box('mdhd', header), box('minf', box('stbl', box('stts', b))));
};
const mdat = box('mdat', Buffer.from('frames'));

test('a finished video is recognized and a broken one is not', () => {
  const moov = box('moov', mvhd(1000, 12_500), box('trak', tkhd(0, 0)), box('trak', tkhd(1080, 2400), stts([10, 2000], [100, 20], [40, 50])));
  const video = Buffer.concat([box('ftyp', Buffer.from('mp42')), mdat, moov]);
  assert.deepEqual(mp4Info(video), { width: 1080, height: 2400, seconds: 12.5, frames: 150, fps: 50 });
  assert.equal(mp4Info(video.subarray(0, video.length - 20)), undefined);
  assert.equal(mp4Info(mdat), undefined);
  assert.equal(mp4Info(moov), undefined);
  assert.equal(mp4Info(Buffer.concat([mdat, box('moov', mvhd(1000, 0), box('trak', tkhd(10, 10)))])), undefined);
  assert.equal(mp4Info(Buffer.from('not a video')), undefined);
});

test('capture plans are checked before the phone is touched', () => {
  const good: CapturePlan = { steps: [
    { do: 'start' }, { do: 'wait', seconds: 5 }, { do: 'screenshot', name: 'home' },
    { do: 'record', name: 'home', steps: [{ do: 'swipe', from: [0.5, 0.8], to: [0.5, 0.2] }] },
  ] };
  assert.deepEqual(checkPlan(good), []);
  const problems = checkPlan({ steps: [
    { do: 'tap', at: [540, 0.5] },
    { do: 'screenshot', name: '../../secret' },
    { do: 'screenshot', name: 'same' }, { do: 'screenshot', name: 'same' },
    { do: 'record', name: 'nested', steps: [{ do: 'record', name: 'inner', steps: [] }] },
    { do: 'wait', seconds: 9999 },
    { do: 'erase' },
  ] } as unknown as CapturePlan).join('\n');
  for (const expected of [/Step 1: "at"/, /Step 2: name/, /Step 4: "same" is used twice/, /Step 5\.1: a recording/, /Step 6/, /Step 7: unknown action "erase"/]) {
    assert.match(problems, expected);
  }
  assert.deepEqual(checkPlan({ steps: [] }), ['The plan has no steps']);
  assert.deepEqual(checkPlan({ ...good, testApp: 'com.demo.app.capture' }), []);
  assert.match(checkPlan({ ...good, testApp: 'com.demo.app' }).join(), /testApp must be/);
});

test('one ready device is chosen, and unclear cases are refused', () => {
  const list = (...lines: string[]) => ['List of devices attached', ...lines, ''].join('\r\n');
  assert.equal(pickDevice(list('emulator-5554\tdevice'), ''), 'emulator-5554');
  assert.throws(() => pickDevice(list('ABC\tunauthorized'), ''), /No phone/);
  assert.throws(() => pickDevice(list('A\tdevice', 'B\tdevice'), ''), /Several devices/);
  assert.equal(pickDevice(list('A\tdevice', 'B\tdevice'), 'B'), 'B');
  assert.throws(() => pickDevice(list('A\tdevice'), 'C'), /not connected/);
});

test('only the app itself counts as being on screen', () => {
  const app = 'mFocusedApp=ActivityRecord{1 u0 com.demo.app/.Main t9}';
  assert.equal(focusProblem(`${app}\n mCurrentFocus=Window{a1 u0 com.demo.app/com.demo.app.Main}`, 'com.demo.app'), undefined);
  assert.match(focusProblem(`${app}\n mCurrentFocus=Window{a1 u0 Application Not Responding: com.android.systemui}`, 'com.demo.app')!, /Not Responding/);
  assert.match(focusProblem('mCurrentFocus=Window{a1 u0 com.demo.app.other/.Main}', 'com.demo.app')!, /not in front/);
  assert.match(focusProblem('mCurrentFocus=null', 'com.demo.app')!, /nothing/);
});

test('a WebM recording is read, and an unfinished one is refused', () => {
  const element = (id: string, body: Buffer | number[]) => {
    const size = Buffer.alloc(8);
    size.writeUIntBE(body.length, 2, 6);
    size[0] = 0x01; // An 8-byte size field.
    return Buffer.concat([Buffer.from(id, 'hex'), size, Buffer.from(body)]);
  };
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(2500);
  const info = element('1549a966', Buffer.concat([element('2ad7b1', [0x0f, 0x42, 0x40]), element('4489', duration)]));
  const tracks = element('1654ae6b', element('ae', element('e0', Buffer.concat([element('b0', [0x02, 0xd0]), element('ba', [0x06, 0x40])]))));
  const cluster = element('1f43b675', Buffer.concat([element('e7', [0]), element('a3', [1, 2]), element('a3', [1, 2]), element('a0', [1])]));
  const header = element('1a45dfa3', [0]);
  const file = Buffer.concat([header, element('18538067', Buffer.concat([info, tracks, cluster, cluster]))]);
  assert.deepEqual(webmInfo(file), { width: 720, height: 1600, seconds: 2.5, frames: 6, fps: 2.4 });
  assert.equal(webmInfo(file.subarray(0, file.length - 5)), undefined);
  assert.equal(webmInfo(Buffer.concat([header, element('18538067', Buffer.concat([info, tracks]))])), undefined);
  assert.equal(webmInfo(Buffer.from('not a video')), undefined);
});

test('cut-off and jerky recordings are refused', () => {
  const video = { width: 720, height: 1600 };
  assert.equal(recordingProblem({ ...video, seconds: 20, frames: 400, fps: 60 }, 20), undefined);
  assert.match(recordingProblem({ ...video, seconds: 12, frames: 300, fps: 60 }, 20)!, /cut short/);
  assert.match(recordingProblem({ ...video, seconds: 20, frames: 60, fps: 5 }, 20)!, /jerky/);
});
