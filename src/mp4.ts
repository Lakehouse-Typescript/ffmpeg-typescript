import {
  audioSize,
  bounded,
  check,
  option,
  ratio,
  unsupported,
  videoSize,
  type Media,
  type OutputOptions,
  type PCMFormat,
} from "./core.js";
import { annexB, avcConfig, avcSamples, decodeAvc } from "./avc.js";
import { decodePCM, encodePCM, pcm } from "./pcm.js";
import { readImage, writeImage } from "./image.js";

function u32(...numbers: number[]) {
  const data = Buffer.alloc(numbers.length * 4);
  numbers.forEach((n, i) => data.writeUInt32BE(n, i * 4));
  return data;
}
function box(id: string, ...parts: Buffer[]) {
  return Buffer.concat([
    u32(8 + parts.reduce((n, b) => n + b.length, 0)),
    Buffer.from(id, "latin1"),
    ...parts,
  ]);
}
function full(id: string, flags: number, ...parts: Buffer[]) {
  return box(id, u32(flags), ...parts);
}
const matrix = u32(65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30);
const tags: Record<string, string> = {
  "©nam": "title",
  "©ART": "artist",
  "©alb": "album",
  "©day": "date",
  "©too": "encoder",
  "©cmt": "comment",
  "©gen": "genre",
};
function userData(metadata: Media["metadata"] = {}) {
  const entries = Object.entries(tags).flatMap(([code, key]) =>
    metadata[key]
      ? [box(code, full("data", 1, u32(0), Buffer.from(metadata[key])))]
      : [],
  );
  if (!entries.length) return Buffer.alloc(0);
  return box(
    "udta",
    full(
      "meta",
      0,
      full("hdlr", 0, u32(0), Buffer.from("mdirappl"), Buffer.alloc(9)),
      box("ilst", ...entries),
    ),
  );
}
interface EncodedTrack {
  video: boolean;
  width: number;
  height: number;
  scale: number;
  delta: number;
  count: number;
  sampleSize: number;
  entry: Buffer;
  packets: Buffer[];
}
const movieScale = 1000;
function movieDuration(t: EncodedTrack) {
  return Math.round((t.delta * t.count * movieScale) / t.scale);
}
function trackBox(t: EncodedTrack, id: number, offset: number) {
  const { video, width, height, count, scale, delta, sampleSize, packets } = t;
  const tkhd = full(
    "tkhd",
    3,
    u32(0, 0, id, 0, movieDuration(t), 0, 0, 0, video ? 0 : 0x01000000),
    matrix,
    u32(width * 65536, height * 65536),
  );
  const mdhd = full("mdhd", 0, u32(0, 0, scale, delta * count, 0x55c40000));
  const hdlr = full(
    "hdlr",
    0,
    u32(0),
    Buffer.from(video ? "vide" : "soun"),
    Buffer.alloc(12),
    Buffer.from(video ? "VideoHandler\0" : "SoundHandler\0"),
  );
  const mediaHead = video
    ? full("vmhd", 1, Buffer.alloc(8))
    : full("smhd", 0, u32(0));
  const dinf = box("dinf", full("dref", 0, u32(1), full("url ", 1)));
  const sizes = Buffer.alloc(sampleSize ? 0 : 4 * count);
  if (!sampleSize)
    packets.forEach((b, i) => sizes.writeUInt32BE(b.length, i * 4));
  const table = box(
    "stbl",
    full("stsd", 0, u32(1), t.entry),
    full("stts", 0, u32(1, count, delta)),
    full("stsc", 0, u32(1, 1, count, 1)),
    full("stsz", 0, u32(sampleSize, count), sizes),
    full("stco", 0, u32(1, offset)),
  );
  return box(
    "trak",
    tkhd,
    box("mdia", mdhd, hdlr, box("minf", mediaHead, dinf, table)),
  );
}
export function encodeMp4(media: Media, opts: OutputOptions) {
  const { video: v, audio: a } = media,
    mov = opts.format === "mov";
  const tracks: EncodedTrack[] = [];
  if (v) {
    const { width, height, frames } = v,
      [scale, delta] = ratio(v.frameRate);
    option(
      scale <= 0xffffffff && delta * frames.length <= 0xffffffff,
      "Frame rate out of MP4 range",
    );
    const codec = opts.videoCodec ?? "h264";
    option(
      codec === "h264" || codec === "mjpeg" || codec === "png",
      "Movie expects h264, mjpeg or png video",
    );
    const header = Buffer.alloc(78);
    header.writeUInt16BE(1, 6);
    header.writeUInt16BE(width, 24);
    header.writeUInt16BE(height, 26);
    header.writeUInt32BE(72 * 65536, 28);
    header.writeUInt32BE(72 * 65536, 32);
    header.writeUInt16BE(1, 40);
    header.writeUInt16BE(24, 74);
    header.writeUInt16BE(65535, 76);
    const entry =
      codec === "h264"
        ? box("avc1", header, box("avcC", avcConfig(width, height)))
        : box(codec === "mjpeg" ? "jpeg" : "png ", header);
    const packets =
      codec === "h264"
        ? avcSamples(v)
        : frames.map((frame) =>
            writeImage(
              { ...v, frames: [frame] },
              codec === "mjpeg" ? "jpeg" : "png",
              opts,
            ),
          );
    tracks.push({
      video: true,
      width,
      height,
      scale,
      delta,
      count: frames.length,
      sampleSize: 0,
      entry,
      packets,
    });
  }
  if (a) {
    option(
      !opts.audioCodec || opts.audioCodec === "pcm_s16le",
      "Movie audio expects pcm_s16le",
    );
    option(
      a.sampleRate <= 65535 && a.samples.length > 0,
      "Movie audio expects a nonempty track up to 65535 Hz",
    );
    const header = Buffer.alloc(28);
    header.writeUInt16BE(1, 6);
    header.writeUInt16BE(a.channels, 16);
    header.writeUInt16BE(16, 18);
    header.writeUInt16BE(a.sampleRate, 24);
    const entry = mov
      ? box("sowt", header)
      : box("ipcm", header, full("pcmC", 0, Buffer.from([1, 16])));
    tracks.push({
      video: false,
      width: 0,
      height: 0,
      scale: a.sampleRate,
      delta: 1,
      count: a.samples.length / a.channels,
      sampleSize: a.channels * 2,
      entry,
      packets: [encodePCM(a, "s16le")],
    });
  }
  option(tracks.length, "Expected at least one movie track");
  const ftyp = box(
    "ftyp",
    Buffer.from(mov ? "qt  " : "isom"),
    u32(512),
    Buffer.from(mov ? "qt  " : "isomiso2avc1mp41"),
  );
  const mvhd = full(
    "mvhd",
    0,
    u32(
      0,
      0,
      movieScale,
      Math.max(...tracks.map(movieDuration)),
      65536,
      0x01000000,
      0,
      0,
    ),
    matrix,
    Buffer.alloc(24),
    u32(tracks.length + 1),
  );
  const udta = userData(media.metadata);
  function movie(offset: number) {
    const boxes = tracks.map((t, i) => {
      const result = trackBox(t, i + 1, offset);
      for (const packet of t.packets) offset += packet.length;
      return result;
    });
    return box("moov", mvhd, ...boxes, udta);
  }
  const moov = movie(ftyp.length + movie(0).length + 8);
  const packets = tracks.flatMap((track) => track.packets);
  const size = packets.reduce((sum, p) => sum + p.length, 8);
  return Buffer.concat([
    ftyp,
    moov,
    u32(size),
    Buffer.from("mdat"),
    ...packets,
  ]);
}

function* boxes(data: Buffer, start = 0) {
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
function find(data: Buffer, id: string, start = 0) {
  for (const item of boxes(data, start)) if (item.id === id) return item.body;
  return undefined;
}
function need(data: Buffer, id: string, length = 0) {
  const body = find(data, id);
  check(body && body.length >= length, `Missing or truncated ${id} box`);
  return body;
}
function timing(body: Buffer) {
  const wide = body[0] === 1;
  check(body.length >= (wide ? 32 : 20), "Truncated MP4 timing header");
  const scale = body.readUInt32BE(wide ? 20 : 12);
  const ticks = wide ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
  check(scale > 0, "Invalid MP4 timescale");
  return { scale, ticks, duration: ticks / scale };
}
const codecs: Record<string, string> = {
  avc1: "h264",
  avc3: "h264",
  hvc1: "hevc",
  hev1: "hevc",
  vp09: "vp9",
  av01: "av1",
  mp4v: "mpeg4",
  jpeg: "mjpeg",
  mjpa: "mjpeg",
  "png ": "png",
  mp4a: "aac",
  alac: "alac",
  Opus: "opus",
  "ac-3": "ac3",
  "ec-3": "eac3",
  fLaC: "flac",
  tx3g: "mov_text",
};
export const aacRates = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025,
  8000, 7350,
];
function aacInfo(esds: Buffer) {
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
  if (esds[decoder] !== 64) return undefined;
  const index = descriptor(decoder + 13, 5);
  check(index + 2 <= esds.length, "Invalid AudioSpecificConfig");
  const value = esds.readUInt16BE(index);
  return {
    profile: value >> 11,
    rateIndex: (value >> 7) & 15,
    layout: (value >> 3) & 15,
  };
}
interface MovieTrack {
  kind: "video" | "audio" | "subtitle" | "data";
  codec: string;
  tag: string;
  table: Buffer;
  count: number;
  scale: number;
  duration: number;
  width?: number;
  height?: number;
  frameRate?: number;
  channels?: number;
  sampleRate?: number;
  config?: Buffer;
  aac?: ReturnType<typeof aacInfo>;
  pcm?: PCMFormat;
}
export function movieTracks(data: Buffer) {
  const moov = need(data, "moov");
  const { duration } = timing(need(moov, "mvhd"));
  const tracks: MovieTrack[] = [];
  const metadata: Record<string, string> = {};
  const meta = find(find(moov, "udta") ?? Buffer.alloc(0), "meta");
  const ilst = meta && find(meta, "ilst", 4);
  if (ilst)
    for (const { id, body } of boxes(ilst)) {
      if (!tags[id]) continue;
      const value = find(body, "data");
      if (value) metadata[tags[id]] = value.toString("utf8", 8);
    }
  for (const { id, body } of boxes(moov)) {
    if (id !== "trak") continue;
    const mdia = need(body, "mdia");
    const timingInfo = timing(need(mdia, "mdhd"));
    const type = need(mdia, "hdlr", 12).toString("latin1", 8, 12);
    const kind =
      type === "vide"
        ? "video"
        : type === "soun"
          ? "audio"
          : ["subt", "sbtl", "text"].includes(type)
            ? "subtitle"
            : "data";
    const table = need(need(mdia, "minf"), "stbl");
    const sizes = find(table, "stsz"),
      count = sizes && sizes.length >= 12 ? sizes.readUInt32BE(8) : 0;
    const entry = boxes(need(table, "stsd", 8), 8).next().value;
    check(entry, "Missing MP4 sample description");
    const tag = entry.id,
      e = entry.body;
    const track: MovieTrack = {
      kind,
      codec: codecs[tag] ?? tag,
      tag,
      table,
      count,
      scale: timingInfo.scale,
      duration: timingInfo.duration,
    };
    const edits = find(body, "edts"),
      elst = edits && find(edits, "elst");
    if (elst && elst.length >= 20 && elst.readUInt32BE(4) === 1) {
      const length =
        elst[0] === 1 ? Number(elst.readBigUInt64BE(8)) : elst.readUInt32BE(8);
      if (length) track.duration = length / timing(need(moov, "mvhd")).scale;
    }
    if (kind === "video") {
      check(e.length >= 78, "Incomplete visual sample entry");
      track.width = e.readUInt16BE(24);
      track.height = e.readUInt16BE(26);
      track.frameRate = timingInfo.duration ? count / timingInfo.duration : 0;
      if (track.codec === "h264") track.config = find(e, "avcC", 78);
    } else if (kind === "audio") {
      check(e.length >= 28, "Incomplete audio sample entry");
      track.channels = e.readUInt16BE(16);
      track.sampleRate = e.readUInt16BE(24) || track.scale;
      if (tag === "sowt" || tag === "twos" || tag === "ipcm") {
        const conf = tag === "ipcm" ? find(e, "pcmC", 28) : undefined;
        const little = tag === "sowt" || !!(conf && conf[4] & 1),
          depth = conf?.[5] ?? e.readUInt16BE(18);
        track.pcm = pcm(
          depth === 8 ? "s8" : `s${depth}${little ? "le" : "be"}`,
        );
        track.codec = "pcm_" + track.pcm;
      }
      if (tag === "mp4a" && e.readUInt16BE(8) === 0) {
        const esds = find(e, "esds", 28);
        if (esds) {
          const aac = (track.aac = aacInfo(esds));
          if (aac) {
            if (aac.layout) track.channels = aac.layout === 7 ? 8 : aac.layout;
            track.sampleRate = aacRates[aac.rateIndex] ?? track.sampleRate;
          }
        }
      }
    }
    tracks.push(track);
  }
  check(tracks.length, "Missing MP4 tracks");
  return { tracks, duration, metadata };
}

function samples(data: Buffer, t: MovieTrack) {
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

export function extractTrack(
  data: Uint8Array,
  format: "h264" | "adts",
  index = 0,
) {
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.length);
  const track = movieTracks(buffer).tracks.filter(
    (t) => t.kind === (format === "h264" ? "video" : "audio"),
  )[index];
  option(track, `Missing requested ${format} track`);
  if (format === "h264") {
    option(track.codec === "h264" && track.config, "Expected an H.264 track");
    return annexB(samples(buffer, track), track.config);
  }
  const aac = track.aac;
  option(
    aac &&
      aac.profile >= 1 &&
      aac.profile <= 4 &&
      aac.rateIndex < 13 &&
      aac.layout > 0 &&
      aac.layout <= 7,
    "Expected an ADTS-compatible AAC track",
  );
  const { profile, layout, rateIndex } = aac;
  return Buffer.concat(
    samples(buffer, track).flatMap((packet) => {
      const n = packet.length + 7;
      check(n < 8192, "AAC packet exceeds ADTS frame size");
      return [
        Buffer.from([
          255,
          241,
          ((profile - 1) << 6) | (rateIndex << 2) | (layout >> 2),
          ((layout & 3) << 6) | (n >> 11),
          n >> 3,
          (n << 5) | 31,
          252,
        ]),
        packet,
      ];
    }),
  );
}
export function decodeMp4(
  data: Buffer,
  select: { audio?: boolean; video?: boolean } = {},
): Media {
  const { tracks, metadata } = movieTracks(data);
  const media: Media = { metadata };
  for (const t of tracks) {
    if (t.kind === "audio" && select.audio !== false && !media.audio) {
      if (!t.pcm)
        unsupported(
          `Audio decoder for ${t.codec}. AAC tracks support ADTS extraction with stream copy.`,
        );
      audioSize(t.count, t.channels!, t.sampleRate!);
      media.audio = decodePCM(
        Buffer.concat(samples(data, t)),
        t.pcm,
        t.sampleRate!,
        t.channels!,
      );
    }
    if (t.kind === "video" && select.video !== false && !media.video) {
      const width = t.width!,
        height = t.height!;
      videoSize(width, height, t.count);
      const packets = samples(data, t);
      let frames: Uint8Array[];
      if (t.codec === "h264" && t.config)
        frames = decodeAvc(packets, t.config, width, height);
      else if (t.codec === "mjpeg" || t.codec === "png") {
        frames = packets.map((b) => {
          const img = readImage(b, t.codec === "png" ? "png" : "jpeg");
          check(
            img.width === width && img.height === height,
            "Movie frame dimensions changed",
          );
          return img.frame;
        });
      } else unsupported(`Unsupported movie codec ${t.codec}`);
      check(
        t.frameRate && Number.isFinite(t.frameRate),
        "Invalid movie frame rate",
      );
      media.video = { width, height, frames, frameRate: t.frameRate };
    }
  }
  check(
    media.video || media.audio,
    "Missing requested movie streams",
    "NO_STREAM",
  );
  return media;
}

export interface RemuxOptions {
  /** Select a track by its zero-based index within the audio tracks. */
  audio?: boolean | number;
  /** Select a track by its zero-based index within the video tracks. */
  video?: boolean | number;
  metadata?: Record<string, string>;
}
function replaceBox(parent: Buffer, name: string, value: Buffer) {
  const parts: Buffer[] = [];
  for (const { id, body } of boxes(parent)) {
    parts.push(id === name ? value : box(id, body));
  }
  return Buffer.concat(parts);
}
/** Rebuild a fast-start movie around indexed audio or video packets. */
export function remuxMp4(input: Uint8Array, opts: RemuxOptions = {}) {
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const moov = need(data, "moov"),
    mvhd = Buffer.from(need(moov, "mvhd"));
  const { tracks, metadata } = movieTracks(data);
  const ftyp = box(
    "ftyp",
    find(data, "ftyp") ??
      Buffer.concat([
        Buffer.from("isom"),
        u32(512),
        Buffer.from("isomiso2mp41"),
      ]),
  );
  const bodies = [...boxes(moov)]
    .filter((item) => item.id === "trak")
    .map((item) => item.body);
  const chosen = new Set<MovieTrack>();
  for (const kind of ["audio", "video"] as const) {
    const select = opts[kind];
    if (select === false) continue;
    const candidates = tracks.filter((t) => t.kind === kind);
    if (typeof select === "number") {
      option(candidates[select], `Missing ${kind} track ${select}`);
      chosen.add(candidates[select]);
    } else for (const t of candidates) chosen.add(t);
  }
  option(chosen.size, "No matching movie tracks");
  const selected = tracks.flatMap((t, i) => {
    if (!chosen.has(t)) return [];
    const body = bodies[i],
      mdia = need(body, "mdia"),
      minf = need(mdia, "minf");
    if (find(t.table, "saio") || t.tag === "encv" || t.tag === "enca")
      unsupported("Stream copy expects clear, self-contained tracks");
    const packets = samples(data, t),
      size = packets.reduce((a, b) => a + b.length, 0);
    const table = replaceBox(
      t.table,
      "stsc",
      full("stsc", 0, u32(1, 1, t.count, 1)),
    );
    function rebuild(offset: number) {
      // Keep composition offsets, edit lists, sync points and decoder configuration.
      const offsets = full("stco", 0, u32(1, offset));
      const stbl = box(
        "stbl",
        replaceBox(table, find(table, "stco") ? "stco" : "co64", offsets),
      );
      const mediaInfo = box("minf", replaceBox(minf, "stbl", stbl));
      return box(
        "trak",
        replaceBox(
          body,
          "mdia",
          box("mdia", replaceBox(mdia, "minf", mediaInfo)),
        ),
      );
    }
    return [{ packets, size, rebuild, duration: t.duration }];
  });
  const ticks = Math.round(
    Math.max(...selected.map((t) => t.duration)) * timing(mvhd).scale,
  );
  if (mvhd[0] === 1) mvhd.writeBigUInt64BE(BigInt(ticks), 24);
  else {
    option(ticks <= 0xffffffff, "Movie duration out of range");
    mvhd.writeUInt32BE(ticks, 16);
  }
  const tags = userData({ ...metadata, ...opts.metadata });
  function header(offset: number) {
    const parts = selected.map((t) => {
      const result = t.rebuild(offset);
      offset += t.size;
      return result;
    });
    return box("moov", box("mvhd", mvhd), ...parts, tags);
  }
  const mediaSize = selected.reduce((sum, t) => sum + t.size, 8);
  bounded(mediaSize, 1024 * 1024 * 1024, "Remuxed movie");
  return Buffer.concat([
    ftyp,
    header(ftyp.length + header(0).length + 8),
    u32(mediaSize),
    Buffer.from("mdat"),
    ...selected.flatMap((t) => t.packets),
  ]);
}
