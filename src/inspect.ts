import { check, unsupported } from "./core.js";
import { aacRates } from "./mp4.js";

export interface StreamInfo {
  kind: "audio" | "video" | "subtitle" | "data";
  codec: string;
  duration?: number;
  channels?: number;
  sampleRate?: number;
  count?: number;
  width?: number;
  height?: number;
  frameRate?: number | [number, number];
  pixelFormat?: string;
  scale?: number;
  bitDepth?: number;
  tag?: string;
}
export interface ContainerInfo {
  format: string;
  streams: StreamInfo[];
  duration?: number;
  metadata?: Record<string, string>;
}
function syncSafe(data: Buffer, p: number) {
  let n = 0;
  for (let i = 0; i < 4; i++) {
    check(data[p + i] < 128, "Invalid ID3 size");
    n = n * 128 + data[p + i];
  }
  return n;
}
function id3(data: Buffer, metadata: Record<string, string>) {
  if (data.toString("latin1", 0, 3) !== "ID3") return 0;
  const end = 10 + syncSafe(data, 6);
  check(end <= data.length, "Truncated ID3 metadata");
  const keys: Record<string, string> = {
    TIT2: "title",
    TPE1: "artist",
    TALB: "album",
    TRCK: "track",
    TDRC: "date",
    TCON: "genre",
    TSSE: "encoder",
  };
  if ((data[3] === 3 || data[3] === 4) && !(data[5] & 0xc0)) {
    for (let p = 10; p + 10 <= end && data[p];) {
      const name = data.toString("latin1", p, p + 4),
        size = data[3] === 4 ? syncSafe(data, p + 4) : data.readUInt32BE(p + 4);
      p += 10;
      check(p + size <= end, "Truncated ID3 frame");
      if (keys[name] && size > 1) {
        const encoding = data[p],
          bytes = data.subarray(p + 1, p + size);
        const text =
          encoding === 0
            ? bytes.toString("latin1")
            : encoding === 3
              ? bytes.toString()
              : encoding === 1 && bytes[0] !== 254
                ? bytes.toString("utf16le")
                : Buffer.from(bytes.subarray(0, bytes.length & ~1))
                    .swap16()
                    .toString("utf16le");
        metadata[keys[name]] = text.replace(/^\uFEFF|\0+$/g, "");
      }
      p += size;
    }
  }
  return end + (data[3] === 4 && data[5] & 16 ? 10 : 0);
}
export function mpegAudio(data: Buffer): ContainerInfo {
  const metadata: Record<string, string> = {};
  let p = id3(data, metadata),
    sampleRate = 0,
    channels = 0,
    samples = 0,
    count = 0,
    padding = 0;
  const adts = (data[p + 1] & 0xf6) === 0xf0;
  while (p + 4 <= data.length) {
    if (
      data.toString("latin1", p, p + 3) === "TAG" ||
      data.toString("latin1", p, p + 8) === "APETAGEX"
    )
      break;
    check(
      data[p] === 255 && (data[p + 1] & 224) === 224,
      "Invalid MPEG audio sync",
    );
    let size: number, rate: number, ch: number;
    if (adts) {
      check(
        p + 7 <= data.length && (data[p + 1] & 0xf6) === 0xf0,
        "Invalid ADTS header",
      );
      rate = aacRates[(data[p + 2] >> 2) & 15];
      const layout = ((data[p + 2] & 1) << 2) | (data[p + 3] >> 6);
      ch = layout === 7 ? 8 : layout;
      size =
        ((data[p + 3] & 3) << 11) | (data[p + 4] << 3) | (data[p + 5] >> 5);
      check(size >= 7 && rate && ch, "Invalid ADTS configuration");
      samples += 1024 * ((data[p + 6] & 3) + 1);
    } else {
      const version = (data[p + 1] >> 3) & 3,
        layer = (data[p + 1] >> 1) & 3,
        index = data[p + 2] >> 4;
      if (layer !== 1) unsupported("Expected MPEG Layer III audio");
      const kbps = (
        version === 3
          ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
          : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
      )[index];
      rate =
        [44100, 48000, 32000][(data[p + 2] >> 2) & 3] /
        (version === 3 ? 1 : version === 2 ? 2 : 4);
      check(version !== 1 && rate && kbps, "Invalid MP3 frame header");
      ch = data[p + 3] >> 6 === 3 ? 1 : 2;
      size =
        Math.floor(((version === 3 ? 144000 : 72000) * kbps) / rate) +
        ((data[p + 2] >> 1) & 1);
      const side = version === 3 ? (ch === 1 ? 17 : 32) : ch === 1 ? 9 : 17;
      const tag = data.toString("latin1", p + 4 + side, p + 8 + side);
      if (count === 0 && (tag === "Xing" || tag === "Info")) {
        const offset = p + 8 + side;
        check(
          offset + 4 <= p + size && p + size <= data.length,
          "Truncated Xing header",
        );
        const flags = data.readUInt32BE(offset);
        const encoder =
          offset +
          4 +
          (flags & 1 ? 4 : 0) +
          (flags & 2 ? 4 : 0) +
          (flags & 4 ? 100 : 0) +
          (flags & 8 ? 4 : 0);
        if (
          encoder + 24 <= p + size &&
          /^(LAME|Lavc|Lavf)/.test(
            data.toString("latin1", encoder, encoder + 4),
          )
        ) {
          const delay = data.readUIntBE(encoder + 21, 3);
          padding = (delay >> 12) + (delay & 4095);
        }
        p += size;
        continue;
      }
      samples += version === 3 ? 1152 : 576;
    }
    check(
      p + size <= data.length && (!sampleRate || sampleRate === rate),
      "Truncated or inconsistent MPEG audio",
    );
    sampleRate = rate;
    channels = ch;
    count++;
    p += size;
  }
  check(count && sampleRate, "Missing MPEG audio frames");
  check(padding <= samples, "Invalid MPEG audio padding");
  const codec = adts ? "aac" : "mp3",
    duration = (samples - padding) / sampleRate;
  return {
    format: codec,
    duration,
    metadata,
    streams: [{ kind: "audio", codec, duration, channels, sampleRate, count }],
  };
}
export function ogg(data: Buffer): ContainerInfo {
  const tracks = new Map<number, StreamInfo>();
  for (let p = 0; p < data.length;) {
    check(
      p + 27 <= data.length &&
        data.toString("latin1", p, p + 4) === "OggS" &&
        !data[p + 4],
      "Invalid Ogg page",
    );
    const serial = data.readUInt32LE(p + 14),
      granule = data.readBigInt64LE(p + 6);
    const start = p + 27 + data[p + 26];
    check(start <= data.length, "Truncated Ogg segment table");
    let end = start;
    for (let i = p + 27; i < start; i++) end += data[i];
    check(end <= data.length, "Truncated Ogg page");
    const body = data.subarray(start, end);
    if (data[p + 5] & 2) {
      if (body.length >= 19 && body.toString("latin1", 0, 8) === "OpusHead")
        tracks.set(serial, {
          kind: "audio",
          codec: "opus",
          channels: body[9],
          sampleRate: 48000,
        });
      if (body.length >= 30 && body.toString("latin1", 0, 7) === "\x01vorbis")
        tracks.set(serial, {
          kind: "audio",
          codec: "vorbis",
          channels: body[11],
          sampleRate: body.readUInt32LE(12),
        });
    }
    const t = tracks.get(serial);
    if (t && granule >= 0n) {
      check(t.sampleRate && t.channels, "Invalid Ogg audio parameters");
      t.duration = Number(granule) / t.sampleRate;
    }
    p = end;
  }
  check(tracks.size, "Expected Ogg Opus or Vorbis");
  const streams = [...tracks.values()];
  return {
    format: "ogg",
    streams,
    duration: Math.max(...streams.map((t) => t.duration ?? 0)),
  };
}
function* elements(b: Buffer) {
  let p = 0;
  function vint(id: boolean) {
    check(p < b.length && b[p], "Invalid EBML integer");
    const n = Math.clz32(b[p]) - 23;
    check(p + n <= b.length && (!id || n <= 4), "Truncated EBML integer");
    let v = b[p++] & (id ? 255 : 255 >> n),
      unknown = !id && v === 255 >> n;
    for (let i = 1; i < n; i++) {
      unknown = unknown && b[p] === 255;
      v = v * 256 + b[p++];
    }
    return unknown ? b.length - p : v;
  }
  while (p < b.length) {
    const id = vint(true),
      n = vint(false);
    check(p + n <= b.length, "Truncated Matroska element");
    const body = b.subarray(p, p + n);
    p += n;
    yield { id, body };
  }
}
function field(data: Buffer, id: number) {
  for (const e of elements(data)) if (e.id === id) return e.body;
  return Buffer.alloc(0);
}
function uint(b: Buffer) {
  check(b.length <= 8, "Invalid EBML unsigned integer");
  return b.reduce((a, v) => a * 256 + v, 0);
}
function float(b: Buffer) {
  if (!b.length) return 0;
  check(b.length === 4 || b.length === 8, "Invalid EBML float");
  const n = b.length === 4 ? b.readFloatBE() : b.readDoubleBE();
  check(Number.isFinite(n) && n >= 0, "Invalid EBML value");
  return n;
}
export function matroska(data: Buffer): ContainerInfo {
  const segment = field(data, 0x18538067),
    info = field(segment, 0x1549a966),
    tracks = field(segment, 0x1654ae6b);
  const scale = uint(field(info, 0x2ad7b1)) || 1000000;
  const duration = (float(field(info, 0x4489)) * scale) / 1e9;
  const streams: StreamInfo[] = [];
  const codecs: Record<string, string> = {
    "V_MPEG4/ISO/AVC": "h264",
    "V_MPEGH/ISO/HEVC": "hevc",
    V_VP9: "vp9",
    V_VP8: "vp8",
    V_AV1: "av1",
    A_OPUS: "opus",
    A_VORBIS: "vorbis",
    A_AAC: "aac",
    A_FLAC: "flac",
    "A_MPEG/L3": "mp3",
    "S_TEXT/UTF8": "subrip",
    V_FFV1: "ffv1",
  };
  for (const { id, body } of elements(tracks)) {
    if (id !== 0xae) continue;
    const type = uint(field(body, 0x83)),
      name = field(body, 0x86).toString();
    const codec = codecs[name] ?? name;
    if (type === 1) {
      const v = field(body, 0xe0),
        ns = uint(field(body, 0x23e383));
      streams.push({
        kind: "video",
        codec,
        width: uint(field(v, 0xb0)),
        height: uint(field(v, 0xba)),
        frameRate: ns ? 1e9 / ns : undefined,
      });
    } else if (type === 2) {
      const a = field(body, 0xe1);
      streams.push({
        kind: "audio",
        codec,
        channels: uint(field(a, 0x9f)) || 1,
        sampleRate: float(field(a, 0xb5)) || 8000,
      });
    } else streams.push({ kind: type === 17 ? "subtitle" : "data", codec });
  }
  check(streams.length, "Missing Matroska tracks");
  const title = field(info, 0x7ba9).toString();
  return {
    format: "matroska,webm",
    streams,
    duration: duration || undefined,
    metadata: title ? { title } : undefined,
  };
}
