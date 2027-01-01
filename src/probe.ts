import {
  bytes,
  check,
  option,
  ratio,
  rate,
  type InputOptions,
  type PCMFormat,
} from "./core.js";
import { bits, pcm, readAiff, readWav, waveFormat } from "./pcm.js";
import { aviTracks, aviVideo } from "./avi.js";
import { movieTracks } from "./mp4.js";
import { flacHeader } from "./flac.js";
import { readGif } from "./gif.js";
import { readImage } from "./image.js";
import { pngPixelFormat } from "./png.js";
import { readVideo } from "./pixels.js";
import { imageFormat, sniff } from "./media.js";
import {
  matroska,
  mpegAudio,
  ogg,
  type ContainerInfo,
  type StreamInfo,
} from "./inspect.js";

export interface ProbeStream {
  index: number;
  codec_name: string;
  codec_type: StreamInfo["kind"];
  codec_tag_string?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  channels?: number;
  channel_layout?: string;
  sample_rate?: string;
  sample_fmt?: string;
  bits_per_sample?: number;
  bits_per_raw_sample?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  time_base?: string;
  duration?: string;
  duration_ts?: number;
  bit_rate?: string;
  nb_frames?: string;
}
export interface ProbeFormat {
  filename?: string;
  nb_streams: number;
  format_name: string;
  size: string;
  duration?: string;
  bit_rate?: string;
  tags?: Record<string, string>;
}
export interface ProbeResult {
  streams: ProbeStream[];
  format: ProbeFormat;
}
export interface ProbeOptions extends InputOptions {
  filename?: string;
  selectStreams?: string;
}
function audioInfo(
  fmt: PCMFormat,
  channels: number,
  sampleRate: number,
  size: number,
): StreamInfo {
  const bitDepth = bits(fmt),
    count = (size * 8) / bitDepth / channels;
  check(
    Number.isSafeInteger(count) &&
      channels > 0 &&
      sampleRate > 0 &&
      Number.isSafeInteger(sampleRate) &&
      Number.isSafeInteger(channels),
    "Invalid PCM data or settings",
  );
  return {
    kind: "audio",
    codec: "pcm_" + fmt,
    channels,
    sampleRate,
    bitDepth,
    duration: count / sampleRate,
  };
}
function gifInfo(data: Buffer) {
  const video = readGif(data, false);
  return { video, pixelFormat: "bgra", count: video.durations!.length };
}
function inspect(data: Buffer, options: ProbeOptions): ContainerInfo {
  const format = options.format ?? sniff(data);
  if (imageFormat(format)) {
    const { width, height, pixelFormat } = readImage(data, format);
    const codec = format === "jpeg" ? "mjpeg" : format;
    const frameRate = rate(options.frameRate ?? 25);
    const file = format === "jpeg" && /\.jpe?g$/i.test(options.filename ?? "");
    return {
      format: file ? "image2" : format + "_pipe",
      streams: [
        {
          kind: "video",
          codec,
          width,
          height,
          pixelFormat,
          frameRate,
          duration: file ? 1 / frameRate : undefined,
        },
      ],
    };
  }
  if (format === "ogg") return ogg(data);
  if (format === "matroska") return matroska(data);
  if (format === "mpeg-audio") return mpegAudio(data);
  if (format === "mp4" || format === "mov") {
    const { duration, tracks, metadata } = movieTracks(data);
    return {
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      streams: tracks,
      duration,
      metadata,
    };
  }
  if (format === "avi") {
    const { tracks, metadata } = aviTracks(data);
    const streams = tracks.map((t): StreamInfo => {
      if (t.type === "auds") {
        const { fmt, channels, sampleRate } = waveFormat(t.format);
        return audioInfo(
          fmt,
          channels,
          sampleRate,
          t.packets.reduce((sum, p) => sum + p.length, 0),
        );
      }
      if (t.type === "vids") {
        const { width, height, frameRate, codec, depth } = aviVideo(t),
          count = t.packets.length;
        return {
          kind: "video",
          width,
          height,
          frameRate,
          codec,
          count,
          duration: count / frameRate,
          pixelFormat:
            codec === "rawvideo"
              ? depth === 32
                ? "bgra"
                : "bgr24"
              : codec === "png"
                ? pngPixelFormat(t.packets[0])
                : undefined,
        };
      }
      return { kind: "data", codec: t.type };
    });
    return { format, streams, metadata };
  }
  if (format === "wav" || format === "aiff") {
    const { fmt, channels, sampleRate, body, metadata } =
      format === "wav" ? readWav(data) : readAiff(data);
    return {
      format,
      metadata,
      streams: [audioInfo(fmt, channels, sampleRate, body.length)],
    };
  }
  if (format === "flac") {
    const { depth, sampleRate, channels, count, metadata } = flacHeader(data);
    return {
      format,
      metadata,
      streams: [
        {
          kind: "audio",
          codec: "flac",
          channels,
          sampleRate,
          bitDepth: depth,
          duration: count ? count / sampleRate : undefined,
        },
      ],
    };
  }
  if (format === "gif" || format === "yuv4mpegpipe" || format === "rawvideo") {
    const { video, pixelFormat, count } =
      format === "gif"
        ? gifInfo(data)
        : readVideo(data, options, format === "yuv4mpegpipe", false);
    const { width, height, frameRate } = video;
    return {
      format,
      streams: [
        {
          kind: "video",
          codec: format === "gif" ? "gif" : "rawvideo",
          scale: format === "gif" ? 100 : undefined,
          pixelFormat,
          width,
          height,
          frameRate,
          count,
          duration: count / frameRate,
        },
      ],
    };
  }
  return {
    format,
    streams: [
      audioInfo(
        pcm(format),
        options.channels ?? 1,
        options.sampleRate ?? 44100,
        data.length,
      ),
    ],
  };
}
function describe(s: StreamInfo, index: number): ProbeStream {
  const out: ProbeStream = { index, codec_name: s.codec, codec_type: s.kind };
  if (s.tag) out.codec_tag_string = s.tag;
  if (s.kind === "video") {
    out.width = s.width;
    out.height = s.height;
    if (s.pixelFormat) out.pix_fmt = s.pixelFormat;
    if (s.frameRate) {
      const [n, d] =
        typeof s.frameRate === "number" ? ratio(s.frameRate) : s.frameRate;
      out.r_frame_rate = out.avg_frame_rate = n + "/" + d;
      out.time_base = d + "/" + n;
    }
  }
  if (s.kind === "audio") {
    out.channels = s.channels;
    if (s.channels === 1) out.channel_layout = "mono";
    if (s.channels === 2) out.channel_layout = "stereo";
    if (s.sampleRate) {
      out.sample_rate = String(s.sampleRate);
      out.time_base = "1/" + s.sampleRate;
      if (s.bitDepth && s.channels && s.codec.startsWith("pcm_"))
        out.bit_rate = String(s.sampleRate * s.bitDepth * s.channels);
    }
    if (s.bitDepth) {
      out.bits_per_sample = s.codec === "flac" ? 0 : s.bitDepth;
      out.sample_fmt = s.codec.startsWith("pcm_f")
        ? s.bitDepth === 32
          ? "flt"
          : "dbl"
        : s.bitDepth > 16
          ? "s32"
          : s.bitDepth === 8 && s.codec === "pcm_u8"
            ? "u8"
            : "s16";
      if (s.codec === "flac" || s.bitDepth === 24)
        out.bits_per_raw_sample = String(s.bitDepth);
    }
  }
  if (s.scale) out.time_base = "1/" + s.scale;
  if (s.duration !== undefined) {
    out.duration = s.duration.toFixed(6);
    if (out.time_base) {
      const [a, b] = out.time_base.split("/").map(Number);
      out.duration_ts = Math.round((s.duration * b) / a);
    }
  }
  if (s.count) out.nb_frames = String(s.count);
  return out;
}
export function selectStreams<S extends ProbeStream>(streams: readonly S[], specifier: string): S[] {
  if (/^\d+$/.test(specifier))
    return streams.filter((s) => s.index === Number(specifier));
  const m = /^([avsd])(?::(\d+))?$/.exec(specifier);
  option(m, `Invalid stream specifier ${specifier}`);
  const matches = streams.filter((s) => s.codec_type[0] === m[1]);
  return m[2] === undefined ? matches : matches.slice(+m[2], +m[2] + 1);
}
export function probe(
  input: Uint8Array,
  options: ProbeOptions = {},
): ProbeResult {
  const info = inspect(bytes(input), options),
    streams = info.streams.map(describe);
  const format: ProbeFormat = {
    nb_streams: streams.length,
    format_name: info.format,
    size: String(input.length),
  };
  if (options.filename !== undefined) format.filename = options.filename;
  const duration =
    info.duration ??
    info.streams.reduce<number | undefined>(
      (n, s) => (s.duration === undefined ? n : Math.max(n ?? 0, s.duration)),
      undefined,
    );
  if (duration !== undefined) {
    format.duration = duration.toFixed(6);
    if (duration > 0)
      format.bit_rate = String(Math.floor((input.length * 8) / duration));
  }
  if (info.metadata && Object.keys(info.metadata).length)
    format.tags = info.metadata;
  return {
    format,
    streams: options.selectStreams
      ? selectStreams(streams, options.selectStreams)
      : streams,
  };
}
