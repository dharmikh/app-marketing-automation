export interface VideoInfo { width: number; height: number; seconds: number; frames: number; /** Frames per second while the picture moves. */ fps: number }

function* boxes(data: Buffer, start: number, end: number): Generator<{ type: string; start: number; end: number }> {
  for (let at = start; at + 8 <= end;) {
    let size = data.readUInt32BE(at);
    let header = 8;
    if (size === 1 && at + 16 <= end) { size = Number(data.readBigUInt64BE(at + 8)); header = 16; }
    if (size === 0) size = end - at;
    if (size < header || at + size > end) return;
    yield { type: data.toString('latin1', at + 4, at + 8), start: at + header, end: at + size };
    at += size;
  }
}

/**
 * Reads the table that lists every frame's duration (trak > mdia > minf > stbl > stts).
 * Phones save a frame only when the screen changes, so still moments have none. The middle frame
 * duration therefore shows how smooth movement is, while an average would not.
 */
function readFrames(data: Buffer, trak: { start: number; end: number }): { frames: number; fps: number } {
  type Range = { start: number; end: number } | undefined;
  const child = (box: Range, type: string): Range => box && [...boxes(data, box.start, box.end)].find((b) => b.type === type);
  const mdia = child(trak, 'mdia');
  const header = child(mdia, 'mdhd');
  const table = child(child(child(mdia, 'minf'), 'stbl'), 'stts');
  if (!header || !table) return { frames: 0, fps: 0 };
  const scale = data.readUInt32BE(header.start + (data[header.start] === 1 ? 20 : 12));
  const entries: { count: number; length: number }[] = [];
  for (let i = 0; i < data.readUInt32BE(table.start + 4) && table.start + 16 + i * 8 <= table.end; i++) {
    entries.push({ count: data.readUInt32BE(table.start + 8 + i * 8), length: data.readUInt32BE(table.start + 12 + i * 8) });
  }
  const frames = entries.reduce((sum, e) => sum + e.count, 0);
  let seen = 0;
  const middle = entries.sort((x, y) => x.length - y.length).find((e) => (seen += e.count) >= frames / 2);
  return { frames, fps: middle?.length ? scale / middle.length : 0 };
}

/** Reads size, length and frame count from an MP4. Returns undefined if the file is cut off or has no video. */
export function mp4Info(data: Buffer): VideoInfo | undefined {
  const top = [...boxes(data, 0, data.length)];
  const moov = top.find((b) => b.type === 'moov');
  if (!moov || !top.some((b) => b.type === 'mdat' && b.end > b.start)) return undefined;
  let seconds = 0;
  let motion = { frames: 0, fps: 0 };
  let size: { width: number; height: number } | undefined;
  for (const box of boxes(data, moov.start, moov.end)) {
    if (box.type === 'mvhd') {
      const long = data[box.start] === 1;
      const scale = data.readUInt32BE(box.start + (long ? 20 : 12));
      const length = long ? Number(data.readBigUInt64BE(box.start + 24)) : data.readUInt32BE(box.start + 16);
      seconds = scale ? length / scale : 0;
    }
    if (box.type === 'trak') {
      for (const inner of boxes(data, box.start, box.end)) {
        if (inner.type !== 'tkhd') continue;
        // Width and height are the last two values, stored as 16.16 fixed point.
        const width = data.readUInt32BE(inner.end - 8) / 65536;
        const height = data.readUInt32BE(inner.end - 4) / 65536;
        if (width && height) {
          size = { width, height };
          motion = readFrames(data, box);
        }
      }
    }
  }
  return size && seconds > 0 ? { ...size, seconds, ...motion } : undefined;
}

/** Lists the parts of a WebM element. Every part is an id, a size and its content. */
function* elements(data: Buffer, start: number, end: number): Generator<{ id: number; start: number; end: number }> {
  for (let at = start; at < end;) {
    const idLength = Math.clz32(data[at]!) - 23;
    if (idLength > 4 || at + idLength >= end) return;
    const id = data.readUIntBE(at, idLength);
    at += idLength;
    const sizeLength = Math.clz32(data[at]!) - 23;
    if (sizeLength > 8 || at + sizeLength > end) return;
    let size = data[at]! & (0xff >> sizeLength);
    let unknown = size === 0xff >> sizeLength;
    for (let i = 1; i < sizeLength; i++) {
      size = size * 256 + data[at + i]!;
      unknown &&= data[at + i] === 0xff;
    }
    at += sizeLength;
    const stop = unknown ? end : at + size;
    if (stop > end) return;
    yield { id, start: at, end: stop };
    at = stop;
  }
}

/** Reads size, length and frame count from a WebM. Returns undefined if it is unfinished or has no video. */
export function webmInfo(data: Buffer): VideoInfo | undefined {
  const segment = [...elements(data, 0, data.length)].find((e) => e.id === 0x18538067);
  if (!segment) return undefined;
  const find = (parent: { start: number; end: number } | undefined, id: number) =>
    parent && [...elements(data, parent.start, parent.end)].find((e) => e.id === id);
  const number = (e: { start: number; end: number } | undefined) => (e ? data.readUIntBE(e.start, Math.min(e.end - e.start, 6)) : 0);
  let frames = 0;
  let scale = 1_000_000;
  let duration = 0;
  let size: { width: number; height: number } | undefined;
  for (const part of elements(data, segment.start, segment.end)) {
    if (part.id === 0x1549a966) { // Info
      scale = number(find(part, 0x2ad7b1)) || scale;
      const length = find(part, 0x4489);
      if (length) duration = length.end - length.start === 8 ? data.readDoubleBE(length.start) : data.readFloatBE(length.start);
    }
    if (part.id === 0x1654ae6b) { // Tracks
      for (const track of elements(data, part.start, part.end)) {
        const video = track.id === 0xae ? find(track, 0xe0) : undefined;
        if (video) size = { width: number(find(video, 0xb0)), height: number(find(video, 0xba)) };
      }
    }
    if (part.id === 0x1f43b675) { // Cluster: count SimpleBlocks and BlockGroups. Screen recordings have no sound.
      for (const block of elements(data, part.start, part.end)) if (block.id === 0xa3 || block.id === 0xa0) frames += 1;
    }
  }
  const seconds = (duration * scale) / 1e9;
  return size?.width && size.height && seconds > 0 && frames ? { ...size, seconds, frames, fps: frames / seconds } : undefined;
}
