import { check, option, unsupported, videoSize, type Video } from "./core.js";
import { pack, unpack } from "./pixels.js";

// The encoder uses baseline I_PCM macroblocks. Every picture is an IDR.
class Bits {
  private bits = "";
  put(value: number, n: number) {
    this.bits += value.toString(2).padStart(n, "0");
  }
  ue(value: number) {
    const code = (value + 1).toString(2);
    this.bits += "0".repeat(code.length - 1) + code;
  }
  bytes(trailing = false) {
    if (trailing) this.bits += "1";
    const out = Buffer.alloc(Math.ceil(this.bits.length / 8));
    for (let i = 0; i < this.bits.length; i++)
      if (this.bits[i] === "1") out[i >> 3] |= 128 >> (i & 7);
    return out;
  }
}
function escapeNal(raw: Buffer) {
  const out = Buffer.alloc(raw.length + Math.ceil(raw.length / 2));
  let pos = 0,
    zeros = 0;
  for (const value of raw) {
    if (zeros === 2 && value <= 3) {
      out[pos++] = 3;
      zeros = 0;
    }
    out[pos++] = value;
    zeros = value === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, pos);
}
function unescapeNal(data: Buffer) {
  const out = Buffer.alloc(data.length);
  let pos = 0,
    zeros = 0;
  for (const value of data) {
    if (zeros === 2 && value === 3) {
      zeros = 0;
      continue;
    }
    out[pos++] = value;
    zeros = value === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, pos);
}
export function avcConfig(width: number, height: number) {
  option(
    !(width % 2 || height % 2),
    "H.264 4:2:0 encoding needs even dimensions",
  );
  const columns = Math.ceil(width / 16),
    rows = Math.ceil(height / 16);
  option(columns * rows <= 36864, "Frame exceeds H.264 level 5.1");
  const s = new Bits();
  s.put(0x67, 8);
  s.put(66, 8);
  s.put(192, 8);
  s.put(51, 8);
  s.ue(0);
  s.ue(0);
  s.ue(2);
  s.ue(1);
  s.put(0, 1);
  s.ue(columns - 1);
  s.ue(rows - 1);
  s.put(1, 1);
  s.put(1, 1);
  const crop = width % 16 || height % 16;
  s.put(crop ? 1 : 0, 1);
  if (crop) {
    s.ue(0);
    s.ue((columns * 16 - width) / 2);
    s.ue(0);
    s.ue((rows * 16 - height) / 2);
  }
  s.put(0, 1);
  const p = new Bits();
  p.put(0x68, 8);
  p.ue(0);
  p.ue(0);
  p.put(0, 2);
  p.ue(0);
  p.ue(0);
  p.ue(0);
  p.put(0, 3);
  p.ue(0);
  p.ue(0);
  p.ue(0);
  p.put(4, 3);
  const sps = escapeNal(s.bytes(true)),
    pps = escapeNal(p.bytes(true));
  return Buffer.concat([
    Buffer.from([1, 66, 192, 51, 255, 225, 0, sps.length]),
    sps,
    Buffer.from([1, 0, pps.length]),
    pps,
  ]);
}
function firstBlock(index: number) {
  const s = new Bits();
  s.put(0x65, 8);
  s.ue(0);
  s.ue(2);
  s.ue(0);
  s.put(0, 4);
  s.ue(index % 2);
  s.put(0, 2);
  s.ue(0);
  s.ue(1);
  s.ue(25);
  return s.bytes();
}
function macroblocks(
  width: number,
  height: number,
  raw: Buffer,
  planes: Buffer,
  writing: boolean,
  index: number,
) {
  const head = firstBlock(index);
  if (writing) head.copy(raw);
  else
    check(
      raw.subarray(0, head.length).equals(head),
      "Invalid I_PCM slice header",
    );
  let pos = head.length;
  for (let row = 0; row < height; row += 16)
    for (let col = 0; col < width; col += 16) {
      // ue(25) followed by zero padding up to the next byte.
      if (row || col) {
        if (writing) raw.writeUInt16BE(0x0d00, pos);
        else
          check(raw.readUInt16BE(pos) === 0x0d00, "Invalid I_PCM macroblock");
        pos += 2;
      }
      for (let plane = 0; plane < 3; plane++) {
        const step = plane ? 2 : 1,
          w = width / step,
          h = height / step,
          side = 16 / step;
        const start = plane === 0 ? 0 : width * height + (plane - 1) * w * h;
        for (let j = 0; j < side; j++) {
          const y = row / step + j,
            x = col / step,
            n = Math.min(w - x, side);
          const offset = start + Math.min(y, h - 1) * w + x;
          if (writing) {
            planes.copy(raw, pos, offset, offset + n);
            if (n < side) raw.fill(planes[offset + n - 1], pos + n, pos + side);
          } else if (y < h) raw.copy(planes, offset, pos, pos + n);
          pos += side;
        }
      }
    }
  if (writing) raw[pos] = 128;
  else
    check(
      pos + 1 === raw.length && raw[pos] === 128,
      "Invalid I_PCM payload length",
    );
  return pos + 1;
}
export function avcSamples(v: Video) {
  const { width, height } = v;
  const size = Math.ceil(width / 16) * Math.ceil(height / 16) * 386 + 16;
  return v.frames.map((frame, i) => {
    const raw = Buffer.alloc(size);
    const length = macroblocks(
      width,
      height,
      raw,
      pack(frame, width, height, "yuv420p"),
      true,
      i,
    );
    const nal = escapeNal(raw.subarray(0, length)),
      sample = Buffer.alloc(nal.length + 4);
    sample.writeUInt32BE(nal.length);
    nal.copy(sample, 4);
    return sample;
  });
}
export function decodeAvc(
  samples: Buffer[],
  config: Buffer,
  width: number,
  height: number,
) {
  videoSize(width, height, samples.length);
  if (width % 2 || height % 2 || !config.equals(avcConfig(width, height)))
    unsupported(
      "H.264 decoding covers this encoder’s I_PCM profile. Use stream copy to extract other AVC tracks.",
    );
  return samples.map((sample, i) => {
    check(
      sample.length >= 8 && sample.readUInt32BE() === sample.length - 4,
      "Invalid AVC sample length",
    );
    const planes = Buffer.alloc((width * height * 3) / 2);
    const raw = unescapeNal(sample.subarray(4));
    check(
      raw.length >= Math.ceil(width / 16) * Math.ceil(height / 16) * 386,
      "Truncated I_PCM frame",
    );
    macroblocks(width, height, raw, planes, false, i);
    return unpack(planes, width, height, "yuv420p");
  });
}
export function annexB(samples: Buffer[], config: Buffer) {
  check(config.length >= 7 && config[0] === 1, "Invalid avcC header");
  const width = (config[4] & 3) + 1,
    start = Buffer.from([0, 0, 0, 1]);
  const out: Buffer[] = [];
  function nal(data: Buffer, p: number, n: number) {
    check(p + n <= data.length, "Missing NAL length");
    const length = data.readUIntBE(p, n);
    p += n;
    check(length > 0 && p + length <= data.length, "Invalid NAL length");
    out.push(start, data.subarray(p, p + length));
    return p + length;
  }
  let p = 6;
  for (let i = 0; i < (config[5] & 31); i++) p = nal(config, p, 2);
  check(p < config.length, "Missing AVC PPS count");
  const count = config[p++];
  for (let i = 0; i < count; i++) p = nal(config, p, 2);
  for (const sample of samples)
    for (let j = 0; j < sample.length;) j = nal(sample, j, width);
  return Buffer.concat(out);
}
