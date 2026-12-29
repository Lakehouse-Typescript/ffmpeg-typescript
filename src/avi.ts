import {
  check,
  option,
  ratio,
  requireVideo,
  unsupported,
  videoSize,
  type Media,
  type OutputOptions,
} from "./core.js";
import { chunk, chunks, container, list, readInfo, writeInfo } from "./riff.js";
import {
  bitmapData,
  bitmapHeader,
  bitmapRows,
  readImage,
  writeImage,
} from "./image.js";
import { decodePCM, encodePCM, pcm, waveFormat, waveHeader } from "./pcm.js";
import { pngTrack } from "./png.js";

interface Track {
  type: string;
  header: Buffer;
  format: Buffer;
  packets: Buffer[];
}
export function aviTracks(data: Buffer) {
  const tracks: Track[] = [],
    metadata: Record<string, string> = {};
  function packets(data: Buffer, depth = 0) {
    check(depth <= 8, "Excessive AVI list nesting");
    for (const { id, body } of chunks(data, 4)) {
      if (id === "LIST") packets(body, depth + 1);
      if (/^\d\d(db|dc|wb)$/.test(id) && body.length) {
        const track = tracks[Number(id.slice(0, 2))];
        check(track, "Unknown AVI stream index");
        check(
          track.packets.length < 1_000_000,
          "Too many AVI packets",
          "LIMIT",
        );
        track.packets.push(body);
      }
    }
  }
  for (const { id, body } of chunks(container(data, "AVI "))) {
    if (id !== "LIST") continue;
    const kind = body.toString("latin1", 0, 4);
    if (kind === "hdrl") {
      for (const entry of chunks(body, 4)) {
        if (
          entry.id !== "LIST" ||
          entry.body.toString("latin1", 0, 4) !== "strl"
        )
          continue;
        let header: Buffer | undefined, format: Buffer | undefined;
        for (const block of chunks(entry.body, 4)) {
          if (block.id === "strh") header = block.body;
          if (block.id === "strf") format = block.body;
        }
        check(
          header && header.length >= 48 && format,
          "Incomplete AVI stream header",
        );
        tracks.push({
          type: header.toString("latin1", 0, 4),
          header,
          format,
          packets: [],
        });
      }
    }
    if (kind === "INFO") readInfo(body, metadata);
    if (kind === "movi") packets(body);
  }
  check(tracks.length > 0, "Missing AVI streams");
  return { tracks, metadata };
}
export function aviVideo(track: Track) {
  const { format, header } = track;
  check(format.length >= 40, "Invalid AVI bitmap header");
  const width = format.readInt32LE(4),
    h = format.readInt32LE(8),
    height = Math.abs(h);
  const depth = format.readUInt16LE(14),
    cc = format.toString("latin1", 16, 20);
  const frameRate = header.readUInt32LE(24) / header.readUInt32LE(20);
  check(frameRate > 0 && Number.isFinite(frameRate), "Invalid AVI frame rate");
  const codec =
    format.readUInt32LE(16) === 0
      ? "rawvideo"
      : /^(MJPG|JPEG|mjpa)$/.test(cc)
        ? "mjpeg"
        : cc === "MPNG" || cc === "png "
          ? "png"
          : cc;
  return { width, height, bottomUp: h > 0, depth, codec, frameRate };
}
export function decodeAvi(
  data: Buffer,
  select: { audio?: boolean; video?: boolean } = {},
): Media {
  const { tracks, metadata } = aviTracks(data);
  const media: Media = { metadata };
  for (const track of tracks) {
    if (track.type === "vids" && !media.video && select.video !== false) {
      const { width, height, bottomUp, depth, codec, frameRate } =
        aviVideo(track);
      videoSize(width, height, track.packets.length);
      const frames = track.packets.map((b) => {
        if (codec === "rawvideo")
          return bitmapRows(b, width, height, depth, bottomUp);
        if (codec !== "mjpeg" && codec !== "png")
          unsupported(`Unsupported AVI codec ${codec}`);
        const img = readImage(b, codec === "png" ? "png" : "jpeg");
        check(
          img.width === width && img.height === height,
          "AVI frame dimensions changed",
        );
        return img.frame;
      });
      check(frames.length, "Missing AVI frames");
      media.video = { width, height, frameRate, frames };
    } else if (
      track.type === "auds" &&
      !media.audio &&
      select.audio !== false
    ) {
      const { fmt, sampleRate, channels } = waveFormat(track.format);
      media.audio = decodePCM(
        Buffer.concat(track.packets),
        fmt,
        sampleRate,
        channels,
      );
    }
  }
  check(
    media.audio || media.video,
    "Missing requested AVI streams",
    "NO_STREAM",
  );
  return media;
}
function stream(
  type: string,
  handler: string,
  scale: number,
  rate: number,
  count: number,
  suggested: number,
  sampleSize: number,
  format: Buffer,
  width = 0,
  height = 0,
) {
  const head = Buffer.alloc(56);
  head.write(type);
  head.write(handler, 4);
  head.writeUInt32LE(scale, 20);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(count, 32);
  head.writeUInt32LE(suggested, 36);
  head.writeUInt32LE(0xffffffff, 40);
  head.writeUInt32LE(sampleSize, 44);
  head.writeUInt16LE(width, 52);
  head.writeUInt16LE(height, 54);
  return list("strl", chunk("strh", head), chunk("strf", format));
}
export function encodeAvi(media: Media, opts: OutputOptions) {
  const v = requireVideo(media),
    a = media.audio;
  const [rate, scale] = ratio(v.frameRate);
  option(
    rate <= 0xffffffff && v.frameRate >= 0.001,
    "AVI frame rate out of range",
  );
  const { width, height, frames } = v;
  const codec = opts.videoCodec ?? "rawvideo",
    compressed = codec !== "rawvideo";
  option(
    codec === "rawvideo" || codec === "mjpeg" || codec === "png",
    "AVI expects rawvideo, mjpeg or png",
  );
  const cc = codec === "mjpeg" ? "MJPG" : codec === "png" ? "png " : "DIB ";
  const bitmap = bitmapHeader(width, height);
  const png = codec === "png" ? pngTrack(v, opts.pixelFormat) : undefined;
  if (png) {
    bitmap.writeUInt16LE(png.depth, 14);
    bitmap.writeUInt32LE((png.depth / 8) * width * height, 20);
  }
  if (compressed) bitmap.write(cc, 16);
  const max = bitmap.readUInt32LE(20);
  const streams = [
    stream(
      "vids",
      cc,
      scale,
      rate,
      frames.length,
      max,
      0,
      bitmap,
      width,
      height,
    ),
  ];
  let audio: Buffer | undefined,
    align = 0;
  if (a) {
    const fmt = pcm(opts.audioCodec?.slice(4) ?? "s16le"),
      format = waveHeader(a, fmt);
    audio = encodePCM(a, fmt);
    align = format.readUInt16LE(12);
    streams.push(
      stream(
        "auds",
        "",
        align,
        a.sampleRate * align,
        audio.length / align,
        align * Math.ceil(a.sampleRate / v.frameRate),
        align,
        format,
      ),
    );
  }
  const avih = Buffer.alloc(56);
  avih.writeUInt32LE(Math.round(1e6 / v.frameRate));
  avih.writeUInt32LE(0x10, 12);
  avih.writeUInt32LE(frames.length, 16);
  avih.writeUInt32LE(streams.length, 24);
  avih.writeUInt32LE(max, 28);
  avih.writeUInt32LE(width, 32);
  avih.writeUInt32LE(height, 36);
  const header = list("hdrl", chunk("avih", avih), ...streams);
  const blocks = [Buffer.from("movi")],
    index: Buffer[] = [];
  let offset = 4,
    pos = 0;
  function packet(id: string, body: Buffer) {
    const entry = Buffer.alloc(16);
    entry.write(id);
    entry.writeUInt32LE(16, 4);
    entry.writeUInt32LE(offset, 8);
    entry.writeUInt32LE(body.length, 12);
    const block = chunk(id, body);
    blocks.push(block);
    index.push(entry);
    offset += block.length;
  }
  for (let i = 0; i < frames.length; i++) {
    const data = png
      ? png.encode(frames[i])
      : compressed
        ? writeImage({ ...v, frames: [frames[i]] }, "jpeg", opts)
        : bitmapData(frames[i], width, height);
    packet(compressed ? "00dc" : "00db", data);
    if (a && audio && pos < audio.length) {
      const next = Math.min(
        audio.length,
        Math.round(((i + 1) * a.sampleRate) / v.frameRate) * align,
      );
      if (next > pos) packet("01wb", audio.subarray(pos, next));
      pos = next;
    }
  }
  if (audio && pos < audio.length) packet("01wb", audio.subarray(pos));
  return chunk(
    "RIFF",
    Buffer.concat([
      Buffer.from("AVI "),
      header,
      writeInfo(media.metadata),
      chunk("LIST", Buffer.concat(blocks)),
      chunk("idx1", Buffer.concat(index)),
    ]),
  );
}
