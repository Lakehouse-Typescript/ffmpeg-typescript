import { isUint8Array, isUint8ClampedArray } from "node:util/types";
import {
  byte,
  clamp,
  FrameClock,
  integer,
  option,
  rate,
  seconds,
  sumDurations,
  unsupported,
  validateVideo,
  videoDuration,
  videoSize,
  type Video,
} from "./core.js";
import { chain, number, type Filter } from "./filter.js";
import { pack, pixel, unpack } from "./pixels.js";

export interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

export interface ImageDataOptions {
  /** Defaults to true. Set to false to share the exact byte range with the source. */
  copy?: boolean;
}

/** Import one or more equally sized, top-down RGBA8 images into a video. */
export function fromImageData(
  input: ImageDataLike | readonly ImageDataLike[],
  frameRate = 25,
  { copy = true }: ImageDataOptions = {},
): Video {
  const images = "data" in input ? [input] : input;
  option(images.length > 0, "Expected at least one image");
  const { width, height } = images[0];
  rate(frameRate);
  videoSize(width, height, images.length);
  const frames = Array.from(images, (image) => {
    option(
      image.width === width &&
        image.height === height &&
        image.data.length === width * height * 4,
      "Expected equally sized RGBA images",
    );
    const { data } = image;
    if (copy) return new Uint8Array(data);
    option(
      isUint8Array(data) || isUint8ClampedArray(data),
      "Expected an RGBA byte view",
    );
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  });
  return { width, height, frameRate, frames };
}

/** Export a clamped image. The default copy has a dedicated ArrayBuffer. */
export function toImageData(
  video: Video,
  index?: number,
  options?: { copy?: true },
): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export function toImageData(
  video: Video,
  index: number | undefined,
  options: ImageDataOptions,
): { width: number; height: number; data: Uint8ClampedArray };
export function toImageData(
  video: Video,
  index = 0,
  { copy = true }: ImageDataOptions = {},
) {
  const { width, height, frames } = video;
  integer(index, "Frame index", frames.length - 1, 0);
  const frame = frames[index];
  option(frame.length === videoSize(width, height), "Expected an RGBA frame");
  if (!copy) option(isUint8Array(frame), "Expected an RGBA byte view");
  return {
    width,
    height,
    data: copy
      ? new Uint8ClampedArray(frame)
      : new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength),
  };
}

const colors: Record<string, string> = {
  black: "000000",
  white: "ffffff",
  red: "ff0000",
  green: "008000",
  blue: "0000ff",
  yellow: "ffff00",
  orange: "ffa500",
  purple: "800080",
  magenta: "ff00ff",
  cyan: "00ffff",
  lime: "00ff00",
  gray: "808080",
  grey: "808080",
  pink: "ffc0cb",
  transparent: "00000000",
};
function rgba(arg: string) {
  const [name, alpha, ...rest] = arg.toLowerCase().split("@");
  const hex = colors[name] ?? name.replace(/^(#|0x)/, "");
  option(
    !rest.length && /^[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex),
    `Invalid color ${arg}`,
  );
  const color = Buffer.from(hex.length === 6 ? hex + "ff" : hex, "hex");
  if (alpha !== undefined) {
    const a = number(alpha);
    option(a >= 0 && a <= 1, "Opacity must be between 0 and 1");
    color[3] = byte(a * 255);
  }
  return color;
}
export interface VideoSourceOptions {
  width?: number;
  height?: number;
  duration?: number;
  frameRate?: number;
  color?: string;
}
export function color({
  width = 320,
  height = 240,
  frameRate = 25,
  duration = 1,
  color = "black",
}: VideoSourceOptions = {}): Video {
  const count = Math.ceil(seconds(duration) * rate(frameRate) - 1e-9);
  option(count > 0, "Expected a nonempty video");
  videoSize(width, height, count);
  const value = rgba(color);
  const frames = Array.from({ length: count }, () =>
    Buffer.alloc(width * height * 4, value),
  );
  return { width, height, frameRate, frames };
}
export function testSource(options: VideoSourceOptions = {}): Video {
  const v = color(options),
    { width: w, height: h } = v;
  const bars = [
    "white",
    "yellow",
    "cyan",
    "lime",
    "magenta",
    "red",
    "blue",
    "black",
  ].map(rgba);
  for (let i = 0; i < v.frames.length; i++) {
    const frame = v.frames[i];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const q = (y * w + x) * 4,
          offset = (x + Math.floor((w * i) / v.frameRate / 2)) % w;
        if (y < h * 0.75) frame.set(bars[Math.floor((x * 8) / w)], q);
        else
          frame[q] =
            frame[q + 1] =
            frame[q + 2] =
              byte((offset * 255) / Math.max(1, w - 1));
        if (Math.abs(offset - w / 2) < Math.max(1, w / 60))
          for (let c = 0; c < 3; c++) frame[q + c] = 255 - frame[q + c];
      }
  }
  return v;
}
export function trimVideo(v: Video, start = 0, duration?: number): Video {
  const end =
    duration === undefined ? Infinity : seconds(start) + seconds(duration);
  let lo = 0,
    hi = v.frames.length;
  if (v.durations) {
    const clock = new FrameClock();
    while (lo < hi && clock.time < seconds(start) - 1e-9)
      clock.advance(v.durations[lo++]);
    hi = lo;
    while (hi < v.frames.length && clock.time < end - 1e-9)
      clock.advance(v.durations[hi++]);
  } else {
    lo = Math.ceil(seconds(start) * v.frameRate - 1e-9);
    hi = Math.ceil(end * v.frameRate - 1e-9);
  }
  return sliceVideo(v, lo, hi);
}
function sliceVideo(v: Video, start: number, end: number) {
  const frames = v.frames.slice(start, end),
    durations = v.durations?.slice(start, end);
  option(frames.length, "The selected time range contains no video frames");
  return {
    ...v,
    frames,
    durations,
    frameRate: durations
      ? frames.length / sumDurations(durations)
      : v.frameRate,
  };
}
// Sample at increasing times and hold the final frame after the clip ends.
function frameSampler(v: Video) {
  const clock = new FrameClock();
  let k = 0;
  clock.advance(v.durations?.[0] ?? 1 / v.frameRate);
  return (time: number) => {
    while (k + 1 < v.frames.length && clock.time <= time + 1e-10) {
      k++;
      clock.advance(v.durations?.[k] ?? 1 / v.frameRate);
    }
    return v.frames[k];
  };
}
export function fps(v: Video, frameRate: number): Video {
  validateVideo(v);
  rate(frameRate);
  const tick = (time: number) => Math.round(time * frameRate + 1e-9);
  const count = Math.max(1, tick(videoDuration(v)));
  videoSize(v.width, v.height, count);
  // FFmpeg rounds source timestamps to the output clock. At a half tick
  // the next source frame starts on the following output frame.
  const frames = new Array<Uint8Array>(count);
  const clock = new FrameClock();
  let start = 0;
  for (let i = 0; i < v.frames.length; i++) {
    const time = clock.advance(v.durations?.[i] ?? 1 / v.frameRate);
    const end = i === v.frames.length - 1 ? count : tick(time);
    frames.fill(v.frames[i], start, end);
    start = end;
  }
  return { ...v, frameRate, frames, durations: undefined };
}
function mapPixels(
  v: Video,
  width: number,
  height: number,
  paint: (out: Uint8Array, frame: Uint8Array, i: number) => void,
): Video {
  videoSize(width, height, v.frames.length);
  return {
    ...v,
    width,
    height,
    frames: v.frames.map((frame, i) => {
      const out = new Uint8Array(width * height * 4);
      paint(out, frame, i);
      return out;
    }),
  };
}
function transform(
  v: Video,
  w: number,
  h: number,
  source: (x: number, y: number) => number,
) {
  return mapPixels(v, w, h, (out, frame) => {
    for (let y = 0, p = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = source(x, y) * 4;
        for (let c = 0; c < 4; c++) out[p++] = frame[i + c];
      }
  });
}
export function scale(
  v: Video,
  width: number,
  height: number,
  method: "neighbor" | "bilinear" = "bilinear",
) {
  validateVideo(v);
  const { width: w, height: h } = v;
  if (width === 0) width = w;
  if (height === 0) height = h;
  option(
    width > 0 || height > 0,
    "At least one scale dimension must be nonnegative",
  );
  if (width < 0)
    width = Math.max(-width, Math.round((height * w) / h / -width) * -width);
  if (height < 0)
    height = Math.max(-height, Math.round((width * h) / w / -height) * -height);
  if (method === "neighbor")
    return transform(
      v,
      width,
      height,
      (x, y) =>
        Math.floor(((y + 0.5) * h) / height) * w +
        Math.floor(((x + 0.5) * w) / width),
    );
  return mapPixels(v, width, height, (out, frame) => {
    for (let y = 0; y < height; y++) {
      const sy = clamp(((y + 0.5) * h) / height - 0.5, 0, h - 1),
        y0 = Math.floor(sy),
        y1 = Math.min(y0 + 1, h - 1),
        dy = sy - y0;
      for (let x = 0; x < width; x++) {
        const sx = clamp(((x + 0.5) * w) / width - 0.5, 0, w - 1),
          x0 = Math.floor(sx),
          x1 = Math.min(x0 + 1, w - 1),
          dx = sx - x0;
        for (let c = 0; c < 4; c++) {
          const a =
            frame[(y0 * w + x0) * 4 + c] * (1 - dx) +
            frame[(y0 * w + x1) * 4 + c] * dx;
          const b =
            frame[(y1 * w + x0) * 4 + c] * (1 - dx) +
            frame[(y1 * w + x1) * 4 + c] * dx;
          out[(y * width + x) * 4 + c] = byte(a * (1 - dy) + b * dy);
        }
      }
    }
  });
}
export function concatVideo(inputs: readonly Video[]): Video {
  option(inputs.length, "Expected at least one video");
  const first = inputs[0],
    frames: Uint8Array[] = [],
    durations: number[] = [];
  for (const v of inputs) {
    validateVideo(v);
    option(
      v.width === first.width && v.height === first.height,
      "Match video dimensions before concatenating",
    );
    videoSize(v.width, v.height, frames.length + v.frames.length);
    for (let i = 0; i < v.frames.length; i++) {
      frames.push(v.frames[i]);
      durations.push(v.durations?.[i] ?? 1 / v.frameRate);
    }
  }
  return {
    ...first,
    frames,
    durations,
    frameRate: frames.length / sumDurations(durations),
  };
}
export function overlay(base: Video, top: Video, x = 0, y = 0): Video {
  validateVideo(base);
  validateVideo(top);
  option(
    Number.isInteger(x) && Number.isInteger(y),
    "Expected integer overlay coordinates",
  );
  const sample = frameSampler(top);
  const clock = new FrameClock();
  return mapPixels(base, base.width, base.height, (out, frame, i) => {
    out.set(frame);
    const duration = base.durations?.[i] ?? 1 / base.frameRate;
    const fg = sample(clock.time + duration / 2);
    clock.advance(duration);
    for (
      let row = Math.max(-y, 0);
      row < Math.min(top.height, base.height - y);
      row++
    )
      for (
        let col = Math.max(-x, 0);
        col < Math.min(top.width, base.width - x);
        col++
      ) {
        const p = 4 * (row * top.width + col),
          q = 4 * ((row + y) * base.width + col + x);
        const alpha = fg[p + 3] / 255,
          back = ((1 - alpha) * frame[q + 3]) / 255,
          a = alpha + back;
        if (!a) continue;
        for (let c = 0; c < 3; c++)
          out[q + c] = byte((fg[p + c] * alpha + frame[q + c] * back) / a);
        out[q + 3] = byte(a * 255);
      }
  });
}

function apply(v: Video, f: Filter): Video {
  const { width: w, height: h } = v;
  switch (f.name) {
    case "null":
      return v;
    case "hflip":
      return transform(v, w, h, (x, y) => y * w + w - 1 - x);
    case "vflip":
      return transform(v, w, h, (x, y) => (h - y - 1) * w + x);
    case "transpose": {
      const arg = f.get("0|dir", "cclock_flip");
      if (["clock", "1"].includes(arg))
        return transform(v, h, w, (x, y) => (h - 1 - x) * w + y);
      if (["cclock", "2"].includes(arg))
        return transform(v, h, w, (x, y) => x * w + w - 1 - y);
      if (["cclock_flip", "0"].includes(arg))
        return transform(v, h, w, (x, y) => x * w + y);
      if (["clock_flip", "3"].includes(arg))
        return transform(v, h, w, (x, y) => (h - 1 - x) * w + w - 1 - y);
      unsupported(`Unsupported transpose direction ${arg}`);
    }
    case "reverse":
      return {
        ...v,
        frames: [...v.frames].reverse(),
        durations: v.durations?.slice().reverse(),
      };
    case "scale": {
      const flags = f.get("flags", "bilinear");
      option(
        flags === "bilinear" || flags === "neighbor",
        "Scale flags support neighbor and bilinear",
      );
      return scale(v, f.num("w|width|0"), f.num("h|height|1"), flags);
    }
    case "crop":
    case "pad": {
      const crop = f.name === "crop";
      const width = integer(f.num("w|width|out_w|0", w), "Width", 65535),
        height = integer(f.num("h|height|out_h|1", h), "Height", 65535);
      if (crop) option(width <= w && height <= h, "Crop exceeds input");
      const x = integer(
        f.num("x|2", crop ? Math.floor((w - width) / 2) : 0),
        "X",
        65535,
        0,
      );
      const y = integer(
        f.num("y|3", crop ? Math.floor((h - height) / 2) : 0),
        "Y",
        65535,
        0,
      );
      if (crop) {
        option(x + width <= w && y + height <= h, "Crop exceeds input");
        return transform(
          v,
          width,
          height,
          (col, row) => (y + row) * w + x + col,
        );
      }
      option(
        x + w <= width && y + h <= height,
        "Pad dimensions must contain input",
      );
      const fill = rgba(f.get("color|4", "black"));
      return mapPixels(v, width, height, (out, frame) => {
        Buffer.from(out.buffer, out.byteOffset, out.byteLength).fill(fill);
        for (let i = 0; i < h; i++)
          out.set(
            frame.subarray(i * w * 4, (i + 1) * w * 4),
            ((y + i) * width + x) * 4,
          );
      });
    }
    case "fps":
      return fps(v, rate(f.get("fps|0", "25")));
    case "trim": {
      const end = f.get("end|1"),
        duration = f.get("duration");
      const start = seconds(f.get("start|0", "0")),
        stop = end ? seconds(end) : Infinity;
      const first = integer(
        f.num("start_frame", 0),
        "First frame",
        Number.MAX_SAFE_INTEGER,
        0,
      );
      const last = integer(
        f.num("end_frame", v.frames.length),
        "Last frame",
        Number.MAX_SAFE_INTEGER,
        0,
      );
      const length = Math.min(
        stop - start,
        duration ? seconds(duration) : Infinity,
      );
      const selected = trimVideo(
        v,
        start,
        Number.isFinite(length) ? length : undefined,
      );
      return sliceVideo(selected, first, last);
    }
    case "format": {
      const fmt = pixel(f.get("pix_fmts|0"));
      return {
        ...v,
        frames: v.frames.map((frame) =>
          unpack(pack(frame, w, h, fmt), w, h, fmt),
        ),
      };
    }
    case "negate":
      return mapPixels(v, w, h, (out, frame) => {
        for (let i = 0; i < out.length; i++)
          out[i] = i % 4 === 3 ? frame[i] : 255 - frame[i];
      });
    case "eq":
    case "hue": {
      const brightness = f.name === "eq" ? f.num("brightness|1", 0) : 0;
      const contrast = f.name === "eq" ? f.num("contrast|0", 1) : 1;
      const saturation = f.num(f.name === "eq" ? "saturation|2" : "s", 1);
      return mapPixels(v, w, h, (out, frame) => {
        for (let p = 0; p < out.length; p += 4) {
          const luma =
            0.299 * frame[p] + 0.587 * frame[p + 1] + 0.114 * frame[p + 2];
          for (let c = 0; c < 3; c++)
            out[p + c] = byte(
              ((frame[p + c] - luma) * saturation + luma - 127.5) * contrast +
                127.5 +
                brightness * 255,
            );
          out[p + 3] = frame[p + 3];
        }
      });
    }
    case "fade": {
      const type = f.get("t|type|0", "in"),
        fill = rgba(f.get("c|color", "black"));
      option(type === "in" || type === "out", "Fade expects in or out");
      const start = f.num("s|start_frame|1", 0),
        startTime = seconds(f.get("st|start_time", "0")),
        length = f.num("n|nb_frames|2", 25),
        duration = seconds(f.get("d|duration", "0"));
      option(
        Number.isInteger(start) &&
          start >= 0 &&
          Number.isInteger(length) &&
          length > 0,
        "Invalid fade timing",
      );
      const clock = new FrameClock();
      let first: number | undefined,
        begin = startTime;
      return mapPixels(v, w, h, (out, frame, i) => {
        const time = clock.time;
        clock.advance(v.durations?.[i] ?? 1 / v.frameRate);
        if (i === start) begin = Math.max(begin, time);
        if (i >= start && time >= begin - 1e-9) first ??= i;
        const progress =
          first === undefined
            ? 0
            : duration
              ? (time - begin) / duration
              : (i - first) / length;
        const t = clamp(progress, 0, 1),
          a = type === "in" ? t : 1 - t;
        for (let p = 0; p < out.length; p++)
          out[p] =
            p % 4 === 3 ? frame[p] : byte(frame[p] * a + fill[p % 4] * (1 - a));
      });
    }
    default:
      unsupported(`Unsupported video filter ${f.name}`);
  }
}
export function filterVideo(video: Video, filters: string): Video {
  validateVideo(video);
  return chain(video, filters, apply);
}
