import { bounded, check, unsupported, type PCMFormat } from "./core.js";

export function* boxes(data: Buffer, start = 0) {
  for (let p = start; p < data.length;) {
    check(p + 8 <= data.length, "Truncated MP4 box header");
    const id = data.toString("latin1", p + 4, p + 8);
    let size = data.readUInt32BE(p),
      header = 8;
    if (size === 1) {
      check(p + 16 <= data.length, "Invalid extended MP4 size");
      size = Number(data.readBigUInt64BE(p + 8));
      header = 16;
    } else if (size === 0) size = data.length - p;
    check(size >= header && p + size <= data.length, `Invalid ${id} size`);
    yield { id, body: data.subarray(p + header, p + size) };
    p += size;
  }
}

export function find(data: Buffer, id: string, start = 0) {
  for (const item of boxes(data, start)) if (item.id === id) return item.body;
  return undefined;
}

export function need(data: Buffer, id: string, length = 0) {
  const body = find(data, id);
  check(body && body.length >= length, `Missing or truncated ${id} box`);
  return body;
}

export function decoderConfig(esds: Buffer) {
  // Nested MPEG-4 descriptors use a variable-length size before the payload.
  function descriptor(p: number, tag: number) {
    check(esds[p++] === tag, "Invalid MPEG-4 descriptor");
    let n = 0;
    for (let i = 0; i < 4; i++) {
      check(p < esds.length, "Truncated MPEG-4 descriptor");
      const b = esds[p++];
      n = n * 128 + (b & 127);
      if (!(b & 128)) {
        check(p + n <= esds.length, "Invalid MPEG-4 descriptor length");
        return p;
      }
    }
    return unsupported("Invalid MPEG-4 descriptor size");
  }
  let pos = descriptor(4, 3);
  const flags = esds[pos + 2];
  pos += 3 + (flags & 128 ? 2 : 0);
  if (flags & 64) pos += esds[pos] + 1;
  if (flags & 32) pos += 2;
  const decoder = descriptor(pos, 4);
  check(decoder + 13 <= esds.length, "Truncated MPEG-4 decoder configuration");
  return {
    objectType: esds[decoder],
    specificInfo: () => descriptor(decoder + 13, 5),
  };
}

export function aacInfo(esds: Buffer) {
  const config = decoderConfig(esds);
  if (config.objectType !== 64) return undefined;
  const index = config.specificInfo();
  check(index + 2 <= esds.length, "Invalid AudioSpecificConfig");
  const value = esds.readUInt16BE(index);
  return {
    profile: value >> 11,
    rateIndex: (value >> 7) & 15,
    layout: (value >> 3) & 15,
  };
}

export interface MovieTrack {
  kind: "video" | "audio" | "subtitle" | "data";
  codec: string;
  tag: string;
  table: Buffer;
  count: number;
  scale: number;
  duration: number;
  editDuration?: number;
  width?: number;
  height?: number;
  pixelFormat?: string;
  frameRate?: number | [number, number];
  channels?: number;
  sampleRate?: number;
  config?: Buffer;
  aac?: ReturnType<typeof aacInfo>;
  pcm?: PCMFormat;
}

export function samples(data: Buffer, t: MovieTrack) {
  const { table, count } = t;
  if (!count)
    unsupported("Sample extraction requires an indexed, non-fragmented movie");
  const sizes = need(table, "stsz", 12),
    fixed = sizes.readUInt32BE(4);
  check(fixed || sizes.length >= 12 + 4 * count, "Truncated MP4 sample sizes");
  const stsc = need(table, "stsc", 20),
    runs = stsc.readUInt32BE(4);
  check(
    runs && stsc.length >= 8 + 12 * runs && stsc.readUInt32BE(8) === 1,
    "Invalid MP4 sample table",
  );
  const stco = find(table, "stco"),
    offsets = stco ?? need(table, "co64", 8);
  check(offsets.length >= 8, "Truncated MP4 offsets");
  const n = offsets.readUInt32BE(4),
    step = stco ? 4 : 8;
  check(offsets.length >= 8 + step * n, "Truncated MP4 chunk offsets");
  const out: Buffer[] = [];
  let k = 0,
    run = 0,
    total = 0;
  function append(p: number, size: number) {
    check(size > 0 && p + size <= data.length, "Invalid MP4 sample offset");
    bounded(
      (total += size),
      Math.min(data.length, 512 * 1024 * 1024),
      "MP4 sample bytes",
    );
    bounded(out.length + 1, 1_000_000, "MP4 packet count");
    out.push(data.subarray(p, p + size));
  }
  for (let i = 0; i < n; i++) {
    if (run + 1 < runs && stsc.readUInt32BE(8 + 12 * (run + 1)) === i + 1)
      run++;
    const per = stsc.readUInt32BE(12 + run * 12);
    check(
      per > 0 && k + per <= count && stsc.readUInt32BE(16 + 12 * run) === 1,
      "Invalid MP4 chunk mapping",
    );
    let p = stco
      ? offsets.readUInt32BE(8 + step * i)
      : Number(offsets.readBigUInt64BE(8 + step * i));
    if (fixed && t.pcm) {
      append(p, per * fixed);
      k += per;
      continue;
    }
    for (let j = 0; j < per; j++, k++) {
      const size = fixed || sizes.readUInt32BE(12 + 4 * k);
      append(p, size);
      p += size;
    }
  }
  check(k === count, "Incomplete MP4 chunk map");
  return out;
}

export function frameTiming(t: MovieTrack) {
  const table = need(t.table, "stts", 8);
  const runs = table.readUInt32BE(4);
  check(
    runs && runs <= t.count && 8 + 8 * runs <= table.length,
    "Invalid MP4 time-to-sample table",
  );
  const durations = runs > 1 ? new Array<number>(t.count) : undefined;
  let frame = 0,
    ticks = 0;
  for (let i = 0; i < runs; i++) {
    const count = table.readUInt32BE(8 + 8 * i),
      delta = table.readUInt32BE(12 + 8 * i);
    check(
      count && delta && frame + count <= t.count,
      "Invalid MP4 frame timing",
    );
    durations?.fill(delta / t.scale, frame, frame + count);
    frame += count;
    ticks += count * delta;
  }
  check(frame === t.count, "Incomplete MP4 frame timing");
  const frameRate = (t.count * t.scale) / ticks;
  return durations ? { frameRate, durations } : { frameRate };
}
