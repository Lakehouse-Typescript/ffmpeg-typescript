import { createHash } from "node:crypto";
import {
  audioSize,
  check,
  clamp,
  option,
  unsupported,
  type Audio,
  type Media,
} from "./core.js";
import { encodePCM } from "./pcm.js";

class Reader {
  pos: number;
  constructor(
    private data: Buffer,
    offset: number,
  ) {
    this.pos = 8 * offset;
  }
  read(n: number) {
    check(this.pos + n <= this.data.length * 8, "Truncated FLAC bitstream");
    let value = 0;
    while (n > 0) {
      const avail = 8 - (this.pos % 8),
        take = Math.min(avail, n);
      value =
        value * 2 ** take +
        ((this.data[Math.floor(this.pos / 8)] >> (avail - take)) &
          ((1 << take) - 1));
      this.pos += take;
      n -= take;
    }
    return value;
  }
  signed(n: number) {
    const x = this.read(n);
    return x >= 2 ** (n - 1) ? x - 2 ** n : x;
  }
  unary() {
    let n = 0;
    while (!this.read(1)) {
      check(++n < 2 ** 24, "Invalid FLAC unary code");
    }
    return n;
  }
  get offset() {
    return Math.ceil(this.pos / 8);
  }
}
function crc(data: Buffer, width: 8 | 16) {
  let state = 0;
  const polynomial = width === 8 ? 0x07 : 0x8005;
  for (const byte of data) {
    state ^= byte << (width - 8);
    for (let i = 0; i < 8; i++)
      state = (state << 1) ^ ((state >> (width - 1)) & 1 ? polynomial : 0);
  }
  return state & ((1 << width) - 1);
}
export function flacHeader(data: Buffer) {
  check(data.toString("latin1", 0, 4) === "fLaC", "Expected FLAC signature");
  let offset = 4,
    last = false;
  const metadata: Record<string, string> = Object.create(null);
  while (!last) {
    check(offset + 4 <= data.length, "Truncated FLAC metadata");
    last = !!(data[offset] & 128);
    const type = data[offset] & 127,
      length = data.readUIntBE(offset + 1, 3);
    check(
      offset !== 4 || (type === 0 && length === 34),
      "Missing FLAC STREAMINFO",
    );
    offset += 4;
    const end = offset + length;
    check(end <= data.length, "Truncated FLAC metadata block");
    if (type === 4) {
      let p = offset;
      function number() {
        check(p + 4 <= end, "Truncated FLAC comment");
        p += 4;
        return data.readUInt32LE(p - 4);
      }
      function string() {
        const n = number();
        check(p + n <= end, "Invalid FLAC comment length");
        p += n;
        return data.toString("utf8", p - n, p);
      }
      string();
      const count = number();
      for (let i = 0; i < count; i++) {
        const entry = string(),
          eq = entry.indexOf("=");
        if (eq > 0)
          metadata[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1);
      }
    }
    offset = end;
  }
  const fields = new Reader(data, 18);
  const sampleRate = fields.read(20),
    channels = fields.read(3) + 1,
    depth = fields.read(5) + 1,
    count = fields.read(36);
  check(sampleRate > 0 && depth >= 4, "Invalid FLAC STREAMINFO");
  return {
    sampleRate,
    channels,
    depth,
    count,
    offset,
    metadata: { ...metadata },
  };
}
const predictors = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];
function prediction(values: Float64Array, i: number, coeff: number[]) {
  let sum = 0;
  for (let j = 0; j < coeff.length; j++) sum += values[i - j - 1] * coeff[j];
  return sum;
}
function subframe(reader: Reader, n: number, depth: number) {
  check(reader.read(1) === 0, "Invalid FLAC subframe padding");
  const type = reader.read(6);
  const wasted = reader.read(1) ? reader.unary() + 1 : 0;
  depth -= wasted;
  check(depth > 0, "Invalid FLAC bit depth");
  const values = new Float64Array(n);
  if (type === 0) values.fill(reader.signed(depth));
  else if (type === 1) {
    for (let i = 0; i < n; i++) values[i] = reader.signed(depth);
  } else {
    const fixed = type >= 8 && type <= 12;
    check(fixed || type >= 32, "Reserved FLAC subframe");
    const order = fixed ? type - 8 : type - 31;
    check(order <= n, "Too many FLAC predictor coefficients");
    for (let i = 0; i < order; i++) values[i] = reader.signed(depth);
    let shift = 0,
      coeff = predictors[order];
    if (!fixed) {
      const precision = reader.read(4) + 1;
      check(precision < 16, "Invalid FLAC LPC precision");
      shift = reader.signed(5);
      check(shift >= 0, "Invalid FLAC LPC shift");
      coeff = Array.from({ length: order }, () => reader.signed(precision));
    }
    const coding = reader.read(2),
      partitions = 2 ** reader.read(4),
      size = n / partitions;
    check(
      coding <= 1 && Number.isInteger(size) && size >= order,
      "Invalid FLAC residual partition",
    );
    const width = 4 + coding;
    for (let p = 0, i = order; p < partitions; p++) {
      const k = reader.read(width),
        escape = k === 2 ** width - 1,
        raw = escape ? reader.read(5) : 0;
      for (; i < (p + 1) * size; i++) {
        let residual = 0;
        if (escape) residual = raw ? reader.signed(raw) : 0;
        else {
          const u = reader.unary() * 2 ** k + reader.read(k);
          residual = u % 2 ? -(u + 1) / 2 : u / 2;
        }
        values[i] =
          Math.floor(prediction(values, i, coeff) / 2 ** shift) + residual;
      }
    }
  }
  if (wasted) for (let i = 0; i < n; i++) values[i] *= 2 ** wasted;
  return values;
}
export function decodeFlac(data: Buffer): Media {
  const { sampleRate, channels, depth, count, offset, metadata } =
    flacHeader(data);
  if (depth > 24) unsupported("FLAC decoding supports up to 24 bits");
  const blocks: Float64Array[] = [];
  let total = 0;
  for (let pos = offset; pos < data.length;) {
    const reader = new Reader(data, pos);
    check(reader.read(15) === 0x7ffc, "Invalid FLAC sync");
    reader.read(1);
    const bs = reader.read(4),
      sr = reader.read(4),
      channelMode = reader.read(4),
      bps = reader.read(3);
    check(
      reader.read(1) === 0 &&
        bs > 0 &&
        sr < 15 &&
        channelMode <= 10 &&
        channels === (channelMode < 8 ? channelMode + 1 : 2),
      "Invalid FLAC frame header",
    );
    check(
      [depth, 8, 12, 0, 16, 20, 24, 32][bps] === depth,
      "Invalid FLAC frame depth",
    );
    const first = reader.read(8);
    if (first >= 128) {
      let n = 0;
      for (let mask = 128; mask & first; mask >>= 1) n++;
      check(n >= 2 && n <= 7, "Invalid FLAC frame number");
      for (let j = 1; j < n; j++)
        check((reader.read(8) & 192) === 128, "Invalid FLAC frame number");
    }
    const n =
      bs === 1
        ? 192
        : bs < 6
          ? 576 * 2 ** (bs - 2)
          : bs <= 7
            ? reader.read(bs === 6 ? 8 : 16) + 1
            : 256 * 2 ** (bs - 8);
    if (sr >= 12) reader.read(sr === 12 ? 8 : 16);
    check(
      crc(data.subarray(pos, reader.offset), 8) === reader.read(8),
      "FLAC header CRC mismatch",
    );
    total += n;
    audioSize(total, channels, sampleRate);
    check(!count || total <= count, "FLAC exceeds declared sample count");
    const planes = Array.from({ length: channels }, (_, c) =>
      subframe(
        reader,
        n,
        depth +
          Number(
            (c === 0 && channelMode === 9) ||
              (c === 1 && (channelMode === 8 || channelMode === 10)),
          ),
      ),
    );
    check(
      reader.read((8 - (reader.pos % 8)) % 8) === 0,
      "Invalid FLAC padding",
    );
    check(
      crc(data.subarray(pos, reader.offset), 16) === reader.read(16),
      "FLAC frame CRC mismatch",
    );
    pos = reader.offset;
    const samples = new Float64Array(n * channels);
    for (let i = 0; i < n; i++) {
      if (channelMode === 8) planes[1][i] = planes[0][i] - planes[1][i];
      if (channelMode === 9) planes[0][i] += planes[1][i];
      if (channelMode === 10) {
        const side = planes[1][i];
        planes[0][i] += Math.ceil(side / 2);
        planes[1][i] = planes[0][i] - side;
      }
      for (let c = 0; c < channels; c++)
        samples[i * channels + c] = planes[c][i] / 2 ** (depth - 1);
    }
    blocks.push(samples);
  }
  check(!count || count === total, "Truncated FLAC stream");
  const samples = new Float64Array(total * channels);
  let p = 0;
  for (const block of blocks) {
    samples.set(block, p);
    p += block.length;
  }
  return { audio: { sampleRate, channels, samples }, metadata };
}

class Writer {
  private data: Buffer;
  private pos = 0;
  constructor(size: number) {
    this.data = Buffer.alloc(size);
  }
  write(value: number, n: number) {
    while (n > 0) {
      const avail = 8 - (this.pos % 8),
        take = Math.min(avail, n);
      this.data[this.pos >> 3] |=
        ((value >>> (n - take)) & ((1 << take) - 1)) << (avail - take);
      this.pos += take;
      n -= take;
    }
  }
  rice(u: number, k: number) {
    this.pos += u >>> k;
    this.write(1, 1);
    this.write(u, k);
  }
  finish() {
    return this.data.subarray(0, Math.ceil(this.pos / 8));
  }
}
function residual(values: Float64Array, i: number, order: number) {
  const r = values[i] - prediction(values, i, predictors[order]);
  return r < 0 ? -2 * r - 1 : 2 * r;
}
function writeSubframe(writer: Writer, values: Float64Array, depth: number) {
  if (values.every((v) => v === values[0])) {
    writer.write(0, 8);
    writer.write(values[0], depth);
    return;
  }
  let cost = values.length * depth,
    order = -1,
    k = 0;
  for (let o = 0; o <= Math.min(4, values.length - 1); o++) {
    let total = 0;
    for (let i = o; i < values.length; i++) total += residual(values, i, o);
    const param = clamp(
      Math.floor(Math.log2(total / (values.length - o) + 0.5)),
      0,
      14,
    );
    let bits = o * depth + 10 + (values.length - o) * (param + 1);
    for (let i = o; i < values.length && bits < cost; i++)
      bits += residual(values, i, o) >>> param;
    if (bits < cost) {
      cost = bits;
      order = o;
      k = param;
    }
  }
  if (order === -1) {
    writer.write(2, 8);
    for (const v of values) writer.write(v, depth);
    return;
  }
  writer.write((8 + order) << 1, 8);
  for (let i = 0; i < order; i++) writer.write(values[i], depth);
  writer.write(k, 10);
  for (let i = order; i < values.length; i++)
    writer.rice(residual(values, i, order), k);
}
function frameNumber(value: number) {
  if (value < 128) return [value];
  const tails = [];
  let mask = 0xc0;
  while (true) {
    tails.unshift(128 | (value & 63));
    value >>>= 6;
    if (value < 128 >> (tails.length + 1)) break;
    mask = 128 | (mask >> 1);
  }
  return [mask | value, ...tails];
}
function le(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
export function encodeFlac(
  a: Audio,
  metadata: Media["metadata"] = {},
  depth: 16 | 24 = 16,
) {
  const { sampleRate, channels, samples } = a,
    count = samples.length / channels;
  option(
    channels <= 8 && sampleRate <= 655350 && count > 0,
    "FLAC expects 1–8 channels, at least one sample and a rate up to 655350 Hz",
  );
  const blockSize = 4096,
    info = Buffer.alloc(42);
  info.write("fLaC");
  info[7] = 34;
  info.writeUInt16BE(blockSize, 8);
  info.writeUInt16BE(blockSize, 10);
  const fields =
    BigInt(sampleRate) * 2n ** 44n +
    BigInt(channels - 1) * 2n ** 41n +
    BigInt(depth - 1) * 2n ** 36n +
    BigInt(count);
  info.writeBigUInt64BE(fields, 18);
  const raw = encodePCM(a, depth === 16 ? "s16le" : "s24le");
  createHash("md5").update(raw).digest().copy(info, 26);
  const vendor = Buffer.from("ffmpeg-typescript");
  const tags = Object.entries(metadata).map(([k, v]) =>
    Buffer.from(k.toUpperCase() + "=" + v),
  );
  const comments = Buffer.concat([
    le(vendor.length),
    vendor,
    le(tags.length),
    ...tags.flatMap((v) => [le(v.length), v]),
  ]);
  const head = Buffer.alloc(4);
  head[0] = 132;
  head.writeUIntBE(comments.length, 1, 3);
  const out = [info, head, comments];
  for (let start = 0; start < count; start += blockSize) {
    const n = Math.min(blockSize, count - start);
    const header = Buffer.from([
      0xff,
      0xf8,
      0x70,
      (channels - 1) << 4,
      ...frameNumber(start / blockSize),
      (n - 1) >> 8,
      (n - 1) & 255,
    ]);
    const writer = new Writer(channels * (1 + n * (depth / 8)));
    for (let c = 0; c < channels; c++) {
      const values = new Float64Array(n);
      for (let i = 0; i < n; i++)
        values[i] = raw.readIntLE(
          ((i + start) * channels + c) * (depth / 8),
          depth / 8,
        );
      writeSubframe(writer, values, depth);
    }
    const frame = Buffer.concat([
      header,
      Buffer.from([crc(header, 8)]),
      writer.finish(),
    ]);
    const tail = Buffer.alloc(2);
    tail.writeUInt16BE(crc(frame, 16));
    out.push(frame, tail);
  }
  return Buffer.concat(out);
}
