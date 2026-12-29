import {
  bytes,
  check,
  imageFormats,
  integer,
  option,
  pcmFormats,
  rate,
  requireAudio,
  requireVideo,
  seconds,
  unsupported,
  validateAudio,
  validateVideo,
  videoDuration,
  audioDuration,
  type Format,
  type ImageFormat,
  type InputOptions,
  type Media,
  type OutputOptions,
  type TranscodeOptions,
  type TransformOptions,
} from "./core.js";
import {
  decodePCM,
  encodePCM,
  pcm,
  readAiff,
  readWav,
  writeAiff,
  writeWav,
} from "./pcm.js";
import { decodeFlac, encodeFlac } from "./flac.js";
import { readGif, writeGif } from "./gif.js";
import { readImage, writeImage } from "./image.js";
import { readVideo, writeVideo } from "./pixels.js";
import { decodeAvi, encodeAvi } from "./avi.js";
import { decodeMp4, encodeMp4 } from "./mp4.js";
import { filterAudio, remix, resample, trimAudio } from "./audio.js";
import { filterVideo, trimVideo, fps } from "./video.js";

export const formats: readonly Format[] = [
  ...pcmFormats,
  ...imageFormats,
  "wav",
  "flac",
  "aiff",
  "gif",
  "avi",
  "mp4",
  "mov",
  "rawvideo",
  "yuv4mpegpipe",
];
export function imageFormat(value: string): value is ImageFormat {
  return (imageFormats as readonly string[]).includes(value);
}
export function parseFormat(value: string): Format {
  const aliases: Record<string, string> = {
    jpg: "jpeg",
    mjpeg: "jpeg",
    aif: "aiff",
    wave: "wav",
    y4m: "yuv4mpegpipe",
    yuv: "rawvideo",
    rgb: "rawvideo",
    m4v: "mp4",
    m4a: "mp4",
    png_pipe: "png",
    jpeg_pipe: "jpeg",
    bmp_pipe: "bmp",
  };
  const fmt = aliases[value] ?? value;
  if (!(formats as readonly string[]).includes(fmt))
    unsupported(`Unsupported format ${value}`);
  return fmt as Format;
}
export function sniff(b: Buffer) {
  const tag = b.toString("latin1", 0, 4),
    second = b.toString("latin1", 4, 8),
    kind = b.toString("latin1", 8, 12);
  if (tag === "RIFF" && kind === "WAVE") return "wav";
  if (tag === "RIFF" && kind === "AVI ") return "avi";
  if (tag === "FORM" && kind === "AIFF") return "aiff";
  if (tag === "fLaC") return "flac";
  if (tag === "\x89PNG") return "png";
  if (tag.startsWith("GIF8")) return "gif";
  if (b[0] === 255 && b[1] === 216) return "jpeg";
  if (tag.startsWith("BM")) return "bmp";
  if (tag.startsWith("P6")) return "ppm";
  if (tag.startsWith("P5")) return "pgm";
  if (tag === "YUV4") return "yuv4mpegpipe";
  if (["ftyp", "moov", "mdat", "free", "wide"].includes(second))
    return kind === "qt  " ? "mov" : "mp4";
  if (tag === "OggS") return "ogg";
  if (tag === "\x1aE\xdf\xa3") return "matroska";
  if (tag.startsWith("ID3") || (b[0] === 255 && (b[1] & 224) === 224))
    return "mpeg-audio";
  return unsupported(
    "Unknown input format. Specify a format and stream settings for raw input.",
  );
}
export function decode(
  input: Uint8Array,
  options: InputOptions = {},
  select: { audio?: boolean; video?: boolean } = {},
): Media {
  const data = bytes(input),
    fmt = options.format ?? sniff(data);
  if (imageFormat(fmt)) {
    const { width, height, frame } = readImage(data, fmt);
    return {
      video: {
        width,
        height,
        frameRate: rate(options.frameRate ?? 25),
        frames: [frame],
      },
    };
  }
  switch (fmt) {
    case "wav":
    case "aiff": {
      const info = fmt === "wav" ? readWav(data) : readAiff(data);
      return {
        audio: decodePCM(info.body, info.fmt, info.sampleRate, info.channels),
        metadata: info.metadata,
      };
    }
    case "flac":
      return decodeFlac(data);
    case "gif":
      return { video: readGif(data) };
    case "rawvideo":
    case "yuv4mpegpipe":
      return { video: readVideo(data, options, fmt === "yuv4mpegpipe").video };
    case "avi":
      return decodeAvi(data, select);
    case "mp4":
    case "mov":
      return decodeMp4(data, select);
    case "ogg":
    case "matroska":
    case "mpeg-audio":
      unsupported(
        `This input supports inspection with probe(). Decoding ${fmt} is unavailable.`,
      );
    default:
      return {
        audio: decodePCM(
          data,
          pcm(fmt),
          options.sampleRate ?? 44100,
          options.channels ?? 1,
        ),
      };
  }
}
export function streamsFor(format: Format) {
  const av = format === "avi" || format === "mp4" || format === "mov";
  const audio = ["wav", "aiff", "flac", ...pcmFormats].includes(format);
  return { audio: av || audio, video: av || !audio };
}
export function encode(media: Media, opts: OutputOptions): Buffer {
  const { format: fmt, audioCodec, videoCodec } = opts;
  const allowed = streamsFor(fmt);
  if (audioCodec)
    option(allowed.audio && media.audio, "Selected output has no audio stream");
  if (videoCodec)
    option(allowed.video && media.video, "Selected output has no video stream");
  if (opts.pixelFormat)
    option(
      ["rawvideo", "yuv4mpegpipe", "png", "pgm", "ppm"].includes(fmt) ||
        (videoCodec === "png" && ["avi", "mov", "mp4"].includes(fmt)) ||
        ((fmt === "mp4" || fmt === "mov") &&
          opts.pixelFormat === "yuv420p" &&
          (!videoCodec || videoCodec === "h264")) ||
        (fmt === "avi" &&
          opts.pixelFormat === "bgr24" &&
          (!videoCodec || videoCodec === "rawvideo")),
      "Unsupported pixel format for this output",
    );
  if (fmt !== "avi" && fmt !== "mov" && fmt !== "mp4" && videoCodec) {
    option(
      videoCodec ===
        (fmt === "jpeg" ? "mjpeg" : fmt === "png" ? "png" : "rawvideo") &&
        ["jpeg", "png", "rawvideo", "yuv4mpegpipe"].includes(fmt),
      "Video codec does not match the output format",
    );
  }
  if (audioCodec === "flac")
    option(fmt === "flac", "FLAC codec expects a FLAC output");
  if (fmt === "avi" || fmt === "mp4" || fmt === "mov") {
    if (media.audio) validateAudio(media.audio);
    if (media.video) validateVideo(media.video);
    return fmt === "avi" ? encodeAvi(media, opts) : encodeMp4(media, opts);
  }
  if (imageFormat(fmt)) return writeImage(requireVideo(media), fmt, opts);
  if (fmt === "gif") return writeGif(requireVideo(media), opts.loop);
  if (fmt === "rawvideo" || fmt === "yuv4mpegpipe")
    return writeVideo(
      requireVideo(media),
      opts.pixelFormat ?? "yuv420p",
      fmt === "yuv4mpegpipe",
    );
  const a = requireAudio(media);
  if (fmt === "flac") {
    option(!audioCodec || audioCodec === "flac", "Expected FLAC audio codec");
    return encodeFlac(a, media.metadata, opts.bitDepth);
  }
  const codec = audioCodec ? pcm(audioCodec.slice(4)) : undefined;
  if (fmt === "wav") return writeWav(a, codec ?? "s16le", media.metadata);
  if (fmt === "aiff") return writeAiff(a, codec ?? "s16be", media.metadata);
  option(!codec || codec === fmt, "PCM codec must match the raw output format");
  return encodePCM(a, pcm(fmt));
}
export function transform(media: Media, opts: TransformOptions = {}): Media {
  let audio = opts.audio === false ? undefined : media.audio,
    video = opts.video === false ? undefined : media.video;
  option(audio || video, "No matching input streams");
  option(
    audio ||
      !(
        opts.audioFilter ||
        opts.channels !== undefined ||
        opts.sampleRate !== undefined
      ),
    "No audio stream to filter",
  );
  option(
    video ||
      !(
        opts.videoFilter ||
        opts.frameRate !== undefined ||
        opts.frames !== undefined
      ),
    "No video stream to filter",
  );
  const start = seconds(opts.start ?? 0),
    duration = opts.duration === undefined ? undefined : seconds(opts.duration);
  if (audio) {
    validateAudio(audio);
    if (start || duration !== undefined)
      audio = trimAudio(audio, start, duration);
    if (opts.audioFilter) audio = filterAudio(audio, opts.audioFilter);
    if (opts.channels !== undefined) audio = remix(audio, opts.channels);
    if (opts.sampleRate !== undefined) audio = resample(audio, opts.sampleRate);
  }
  if (video) {
    validateVideo(video);
    if (start || duration !== undefined)
      video = trimVideo(video, start, duration);
    if (opts.videoFilter) video = filterVideo(video, opts.videoFilter);
    if (opts.frameRate !== undefined) video = fps(video, opts.frameRate);
    if (opts.frames !== undefined)
      video = filterVideo(
        video,
        `trim=end_frame=${integer(opts.frames, "Frame count")}`,
      );
  }
  if (opts.shortest && audio && video) {
    const end = Math.min(audioDuration(audio), videoDuration(video));
    audio = trimAudio(audio, 0, end);
    video = trimVideo(video, 0, end);
  }
  const metadata = { ...media.metadata, ...opts.metadata };
  for (const key of Object.keys(metadata))
    if (!metadata[key]) delete metadata[key];
  return { audio, video, metadata };
}
export function transcode(
  input: Uint8Array | Media,
  opts: TranscodeOptions,
): Buffer {
  const allowed = streamsFor(opts.format);
  const select = {
    audio: allowed.audio && opts.audio !== false,
    video: allowed.video && opts.video !== false,
  };
  const media =
    input instanceof Uint8Array ? decode(input, opts.input, select) : input;
  check(media, "Missing media");
  return encode(transform(media, { ...opts, ...select }), opts);
}
