import {
  audioSize,
  check,
  clamp,
  option,
  pcmFormats,
  unsupported,
  validateAudio,
  type Audio,
  type Media,
  type PCMFormat,
} from "./core.js";
import { chunk, chunks, container, readInfo, writeInfo } from "./riff.js";

export function pcm(value: string): PCMFormat {
  if (!(pcmFormats as readonly string[]).includes(value))
    unsupported(`Unsupported PCM format ${value}`);
  return value as PCMFormat;
}
export function bits(fmt: PCMFormat) {
  return Number(fmt.match(/\d+/)?.[0] ?? 8);
}
function expand(code: number, aLaw: boolean) {
  code ^= aLaw ? 0x55 : 0xff;
  const exponent = (code >> 4) & 7,
    mantissa = code & 15;
  const magnitude = aLaw
    ? (mantissa * 16 + (exponent ? 264 : 8)) << Math.max(0, exponent - 1)
    : ((mantissa * 8 + 132) << exponent) - 132;
  return magnitude === 0
    ? 0
    : (Boolean(code & 128) === aLaw ? magnitude : -magnitude) / 32768;
}
function compress(sample: number, aLaw: boolean) {
  const sign = sample < 0 ? 128 : 0;
  let value = clamp(Math.round(32768 * sample), -32768, 32767);
  if (value < 0) value = -value - (aLaw ? 1 : 0);
  value = Math.min(32767, value + (aLaw ? 0 : 132));
  const exp = Math.max(0, Math.floor(Math.log2(value)) - 7);
  return (
    (sign | (exp << 4) | ((value >> (exp + (aLaw && !exp ? 4 : 3))) & 15)) ^
    (aLaw ? 0xd5 : 0xff)
  );
}
export function decodePCM(
  data: Buffer,
  fmt: PCMFormat,
  sampleRate: number,
  channels: number,
): Audio {
  const width = bits(pcm(fmt)) / 8;
  check(data.length % (width * channels) === 0, "Incomplete PCM sample");
  const samples = new Float64Array(
    audioSize(data.length / width / channels, channels, sampleRate),
  );
  const little = fmt.endsWith("le");
  const scale = 2 ** (width * 8 - 1);
  for (let i = 0, p = 0; i < samples.length; i++, p += width) {
    switch (fmt) {
      case "alaw":
      case "mulaw":
        samples[i] = expand(data[p], fmt === "alaw");
        break;
      case "u8":
        samples[i] = (data[p] - 128) / 128;
        break;
      case "f32le":
        samples[i] = data.readFloatLE(p);
        break;
      case "f32be":
        samples[i] = data.readFloatBE(p);
        break;
      case "f64le":
        samples[i] = data.readDoubleLE(p);
        break;
      case "f64be":
        samples[i] = data.readDoubleBE(p);
        break;
      default:
        samples[i] =
          (little ? data.readIntLE(p, width) : data.readIntBE(p, width)) /
          scale;
    }
  }
  return { sampleRate, channels, samples };
}
export function encodePCM(audio: Audio, fmt: PCMFormat): Buffer {
  validateAudio(audio);
  const width = bits(pcm(fmt)) / 8,
    scale = 2 ** (width * 8 - 1);
  const data = Buffer.alloc(audio.samples.length * width);
  const little = fmt.endsWith("le");
  for (let i = 0, p = 0; i < audio.samples.length; i++, p += width) {
    const sample = audio.samples[i];
    switch (fmt) {
      case "alaw":
      case "mulaw":
        data[p] = compress(sample, fmt === "alaw");
        break;
      case "u8":
        data[p] = clamp(Math.round(128 * sample) + 128, 0, 255);
        break;
      case "f32le":
        data.writeFloatLE(sample, p);
        break;
      case "f32be":
        data.writeFloatBE(sample, p);
        break;
      case "f64le":
        data.writeDoubleLE(sample, p);
        break;
      case "f64be":
        data.writeDoubleBE(sample, p);
        break;
      default: {
        const n = clamp(Math.round(sample * scale), -scale, scale - 1);
        if (little) data.writeIntLE(n, p, width);
        else data.writeIntBE(n, p, width);
      }
    }
  }
  return data;
}
export function waveFormat(body: Buffer) {
  check(body.length >= 16, "Truncated WAVEFORMAT");
  let tag = body.readUInt16LE(0);
  const channels = body.readUInt16LE(2),
    sampleRate = body.readUInt32LE(4),
    depth = body.readUInt16LE(14);
  if (tag === 65534) {
    check(body.length >= 40, "Truncated WAVEFORMATEXTENSIBLE");
    tag = body.readUInt32LE(24);
  }
  const fmt =
    tag === 1
      ? pcm(depth === 8 ? "u8" : `s${depth}le`)
      : tag === 3
        ? pcm(`f${depth}le`)
        : tag === 6
          ? "alaw"
          : tag === 7
            ? "mulaw"
            : unsupported(`Unsupported WAVE format tag ${tag}`);
  check(
    body.readUInt16LE(12) === (channels * bits(fmt)) / 8,
    "Invalid WAV block alignment",
  );
  audioSize(0, channels, sampleRate);
  return { fmt, channels, sampleRate };
}
export function waveHeader(a: Audio, fmt: PCMFormat) {
  const tag = fmt.startsWith("f")
    ? 3
    : fmt === "alaw"
      ? 6
      : fmt === "mulaw"
        ? 7
        : 1;
  option(
    fmt === "u8" || fmt.endsWith("le") || tag >= 6,
    "WAV expects unsigned 8-bit, little-endian PCM or G.711",
  );
  const header = Buffer.alloc(tag === 1 ? 16 : 18);
  const align = (a.channels * bits(fmt)) / 8;
  header.writeUInt16LE(tag);
  header.writeUInt16LE(a.channels, 2);
  header.writeUInt32LE(a.sampleRate, 4);
  header.writeUInt32LE(a.sampleRate * align, 8);
  header.writeUInt16LE(align, 12);
  header.writeUInt16LE(bits(fmt), 14);
  return header;
}
export function readWav(data: Buffer) {
  let header: ReturnType<typeof waveFormat> | undefined;
  const parts: Buffer[] = [],
    metadata: Record<string, string> = {};
  for (const { id, body } of chunks(container(data, "WAVE"))) {
    if (id === "fmt ") header = waveFormat(body);
    if (id === "data") parts.push(body);
    if (id === "LIST") readInfo(body, metadata);
  }
  check(header && parts.length, "WAV requires fmt and data chunks");
  return {
    ...header,
    metadata,
    body: parts.length === 1 ? parts[0] : Buffer.concat(parts),
  };
}
export function writeWav(
  a: Audio,
  fmt: PCMFormat,
  metadata?: Media["metadata"],
) {
  const header = waveHeader(a, fmt),
    fact = Buffer.alloc(4);
  fact.writeUInt32LE(a.samples.length / a.channels);
  return chunk(
    "RIFF",
    Buffer.concat([
      Buffer.from("WAVE"),
      chunk("fmt ", header),
      header.length === 18 ? chunk("fact", fact) : Buffer.alloc(0),
      writeInfo(metadata),
      chunk("data", encodePCM(a, fmt)),
    ]),
  );
}

export function readAiff(data: Buffer) {
  let format: Buffer | undefined, body: Buffer | undefined;
  const metadata: Record<string, string> = {};
  for (const entry of chunks(container(data, "AIFF", true), 0, true)) {
    if (entry.id === "COMM") format = entry.body;
    if (entry.id === "SSND") {
      check(entry.body.length >= 8, "Truncated AIFF sound data");
      body = entry.body.subarray(8 + entry.body.readUInt32BE());
    }
    if (entry.id === "NAME") metadata.title = entry.body.toString();
    if (entry.id === "AUTH") metadata.artist = entry.body.toString();
  }
  check(
    format && format.length >= 18 && body,
    "AIFF requires COMM and SSND chunks",
  );
  const channels = format.readUInt16BE(),
    count = format.readUInt32BE(2),
    depth = format.readUInt16BE(6);
  const fmt = pcm(depth === 8 ? "s8" : `s${depth}be`);
  const sampleRate = Math.round(
    Number(format.readBigUInt64BE(10)) *
      2 ** (format.readUInt16BE(8) - 16383 - 63),
  );
  check(
    body.length >= (count * channels * bits(fmt)) / 8,
    "Truncated AIFF samples",
  );
  return {
    fmt,
    channels,
    sampleRate,
    metadata,
    body: body.subarray(0, (count * channels * bits(fmt)) / 8),
  };
}
export function writeAiff(
  a: Audio,
  fmt: PCMFormat,
  metadata: Media["metadata"] = {},
) {
  option(
    fmt === "s8" || /^s.*be$/.test(fmt),
    "AIFF expects big-endian signed integer PCM",
  );
  const comm = Buffer.alloc(18),
    exp = Math.floor(Math.log2(a.sampleRate));
  comm.writeUInt16BE(a.channels);
  comm.writeUInt32BE(a.samples.length / a.channels, 2);
  comm.writeUInt16BE(bits(fmt), 6);
  comm.writeUInt16BE(16383 + exp, 8);
  comm.writeBigUInt64BE(BigInt(a.sampleRate) << BigInt(63 - exp), 10);
  return chunk(
    "FORM",
    Buffer.concat([
      Buffer.from("AIFF"),
      chunk("COMM", comm, true),
      metadata.title
        ? chunk("NAME", Buffer.from(metadata.title), true)
        : Buffer.alloc(0),
      metadata.artist
        ? chunk("AUTH", Buffer.from(metadata.artist), true)
        : Buffer.alloc(0),
      chunk("SSND", Buffer.concat([Buffer.alloc(8), encodePCM(a, fmt)]), true),
    ]),
    true,
  );
}
