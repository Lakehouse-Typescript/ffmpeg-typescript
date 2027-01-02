export class MediaError extends Error {
  override name = "MediaError";
  constructor(
    public readonly code:
      | "INVALID_DATA"
      | "INVALID_ARGUMENT"
      | "UNSUPPORTED"
      | "LIMIT"
      | "EXISTS"
      | "NO_STREAM",
    message: string,
  ) {
    super(message);
  }
}
export function check(
  condition: unknown,
  message: string,
  code: MediaError["code"] = "INVALID_DATA",
): asserts condition {
  if (!condition) throw new MediaError(code, message);
}
export function option(condition: unknown, message: string): asserts condition {
  check(condition, message, "INVALID_ARGUMENT");
}
export function unsupported(message: string): never {
  throw new MediaError("UNSUPPORTED", message);
}
export function integer(
  n: number,
  label: string,
  max = Number.MAX_SAFE_INTEGER,
  min = 1,
): number {
  option(
    Number.isSafeInteger(n) && n >= min && n <= max,
    `${label} must be an integer from ${min} to ${max}`,
  );
  return n;
}
export function bounded(size: number, max: number, label: string): number {
  check(
    Number.isSafeInteger(size) && size >= 0 && size <= max,
    `${label} exceeds the in-memory limit`,
    "LIMIT",
  );
  return size;
}
export function bytes(input: Uint8Array): Buffer {
  return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}
export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}
export function byte(n: number) {
  return clamp(Math.round(n), 0, 255);
}
export function gcd(a: number, b: number): number {
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}
export function ratio(n: number): [number, number] {
  option(Number.isFinite(n) && n > 0 && n <= 1_000_000, "Invalid rate");
  // Recover the source clock with continued fractions before rounding to
  // millionths. This keeps rates such as 50/3 and 30000/1001 exact.
  const limit = 1_000_000;
  let previous = 0,
    denominator = 1,
    value = n;
  while (denominator <= limit) {
    const numerator = Math.round(n * denominator);
    if (
      numerator &&
      Math.abs(n - numerator / denominator) <= 4 * Number.EPSILON * n
    )
      return [numerator, denominator];
    const remainder = value - Math.floor(value);
    if (!remainder) break;
    value = 1 / remainder;
    [previous, denominator] = [
      denominator,
      Math.floor(value) * denominator + previous,
    ];
  }
  const rounded = Math.round(n * limit);
  option(rounded > 0, "Rate is too small");
  const divisor = gcd(rounded, limit);
  return [rounded / divisor, limit / divisor];
}
export function rate(value: string | number): number {
  const parts = String(value).split("/");
  const n = Number(parts[0]) / Number(parts[1] ?? 1);
  option(parts.length <= 2 && n >= 1e-6 && n <= 1e6, `Invalid rate ${value}`);
  return n;
}
export function seconds(value: string | number): number {
  if (typeof value === "number") {
    option(
      Number.isFinite(value) && value >= 0,
      "Time must be finite and nonnegative",
    );
    return value;
  }
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d*)?|\.\d+)(ms|us|s)?$/.exec(
    String(value),
  );
  option(match && !(match[2] && match[4]), `Invalid time ${value}`);
  const t =
    Number(match[1] ?? 0) * 3600 +
    Number(match[2] ?? 0) * 60 +
    Number(match[3]) / (match[4] === "ms" ? 1000 : match[4] === "us" ? 1e6 : 1);
  option(Number.isFinite(t), "Time must be finite");
  return t;
}

export interface Audio {
  sampleRate: number;
  channels: number;
  /** Interleaved samples, nominal range [-1, 1]. */
  samples: Float64Array;
}
export interface Video {
  width: number;
  height: number;
  frameRate: number;
  /** Packed, top-down RGBA8 frames. */
  frames: Uint8Array[];
  /** Seconds per frame for variable frame rate input. */
  durations?: number[];
}
export interface Media {
  audio?: Audio;
  video?: Video;
  metadata?: Record<string, string>;
}
export const pcmFormats = [
  "u8",
  "s8",
  "s16le",
  "s16be",
  "s24le",
  "s24be",
  "s32le",
  "s32be",
  "f32le",
  "f32be",
  "f64le",
  "f64be",
  "alaw",
  "mulaw",
] as const;
export type PCMFormat = (typeof pcmFormats)[number];
export const pixelFormats = [
  "rgba",
  "bgra",
  "rgb24",
  "bgr24",
  "gray",
  "yuv420p",
  "yuv422p",
  "yuv444p",
] as const;
export type PixelFormat = (typeof pixelFormats)[number];
export const imageFormats = ["png", "jpeg", "bmp", "ppm", "pgm"] as const;
export type ImageFormat = (typeof imageFormats)[number];
export type Format =
  | PCMFormat
  | ImageFormat
  | "wav"
  | "aiff"
  | "flac"
  | "gif"
  | "rawvideo"
  | "yuv4mpegpipe"
  | "avi"
  | "mp4"
  | "mov";
export interface InputOptions {
  format?: Format;
  sampleRate?: number;
  channels?: number;
  width?: number;
  height?: number;
  frameRate?: number;
  pixelFormat?: PixelFormat;
}
export interface OutputOptions {
  format: Format;
  audioCodec?: `pcm_${PCMFormat}` | "flac";
  videoCodec?: "rawvideo" | "mjpeg" | "png" | "h264";
  pixelFormat?: PixelFormat;
  quality?: number;
  bitDepth?: 16 | 24;
  loop?: number;
}
export interface TransformOptions {
  start?: number;
  duration?: number;
  audioFilter?: string;
  videoFilter?: string;
  sampleRate?: number;
  channels?: number;
  frameRate?: number;
  frames?: number;
  audio?: boolean;
  video?: boolean;
  shortest?: boolean;
  metadata?: Record<string, string>;
}
export interface TranscodeOptions extends TransformOptions, OutputOptions {
  input?: InputOptions;
}
export function audioSize(count: number, channels: number, sampleRate: number) {
  integer(channels, "Channels", 32);
  integer(sampleRate, "Sample rate", 768000);
  return bounded(count * channels, 64 * 1024 * 1024, "Audio sample count");
}
export function videoSize(width: number, height: number, count = 1) {
  integer(width, "Width", 65535);
  integer(height, "Height", 65535);
  bounded(count, 100000, "Frame count");
  bounded(width * height, 64 * 1024 * 1024, "Frame size");
  return bounded(width * height * 4 * count, 512 * 1024 * 1024, "Video size");
}
export function validateAudio(audio: Audio) {
  option(
    audio.samples.length % audio.channels === 0,
    "Expected complete audio samples",
  );
  audioSize(
    audio.samples.length / audio.channels,
    audio.channels,
    audio.sampleRate,
  );
}
export function validateVideo(v: Video) {
  rate(v.frameRate);
  const size = videoSize(v.width, v.height);
  videoSize(v.width, v.height, v.frames.length);
  option(
    v.frames.length > 0 && v.frames.every((f) => f.length === size),
    "Expected complete RGBA frames",
  );
  if (v.durations)
    option(
      v.durations.length === v.frames.length &&
        v.durations.every((n) => Number.isFinite(n) && n > 0),
      "Expected a positive duration per frame",
    );
}
export function audioDuration(a: Audio) {
  return a.samples.length / a.channels / a.sampleRate;
}
// Carry the rounding error between frames so long clips stay on the same
// side of half-tick boundaries as short ones (Kahan summation).
export class FrameClock {
  time = 0;
  private error = 0;
  advance(duration: number) {
    const adjusted = duration - this.error,
      end = this.time + adjusted;
    this.error = end - this.time - adjusted;
    this.time = end;
    return end;
  }
}
export function sumDurations(durations: readonly number[]) {
  const clock = new FrameClock();
  for (const duration of durations) clock.advance(duration);
  return clock.time;
}
export function videoDuration(v: Video) {
  return v.durations
    ? sumDurations(v.durations)
    : v.frames.length / v.frameRate;
}
export function duration(m: Media) {
  return Math.max(
    m.audio ? audioDuration(m.audio) : 0,
    m.video ? videoDuration(m.video) : 0,
  );
}
export function requireAudio(media: Media) {
  option(media.audio, "An audio stream is required");
  validateAudio(media.audio);
  return media.audio;
}
export function requireVideo(media: Media) {
  option(media.video, "A video stream is required");
  validateVideo(media.video);
  return media.video;
}

export function isMediaError<Value extends MediaError['code']>(
  error: unknown, code: Value, ...others: Value[]
): error is MediaError & { readonly code: Value };
export function isMediaError(error: unknown, ...codes: MediaError['code'][]): error is MediaError;
export function isMediaError(error: unknown, ...codes: MediaError['code'][]): error is MediaError {
  return error instanceof MediaError &&
    (codes.length === 0 || codes.includes(error.code));
}
