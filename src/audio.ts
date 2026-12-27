import {
  audioDuration,
  audioSize,
  clamp,
  integer,
  option,
  seconds,
  unsupported,
  validateAudio,
  type Audio,
} from "./core.js";
import { chain, number, type Filter } from "./filter.js";

export interface ToneOptions {
  frequency?: number;
  sampleRate?: number;
  duration?: number;
  channels?: number;
  amplitude?: number;
}
export function sine({
  frequency = 440,
  sampleRate = 44100,
  duration = 1,
  channels = 1,
  amplitude = 0.125,
}: ToneOptions = {}): Audio {
  option(
    Number.isFinite(frequency) &&
      frequency >= 0 &&
      Number.isFinite(amplitude) &&
      amplitude >= 0,
    "Expected finite nonnegative frequency and amplitude",
  );
  const samples = new Float64Array(
    audioSize(Math.round(seconds(duration) * sampleRate), channels, sampleRate),
  );
  if (frequency && amplitude)
    for (let i = 0; i < samples.length; i += channels) {
      const value =
        amplitude *
        Math.sin((2 * Math.PI * frequency * (i / channels)) / sampleRate);
      for (let c = 0; c < channels; c++) samples[i + c] = value;
    }
  return { sampleRate, channels, samples };
}
export function trimAudio(a: Audio, start = 0, duration?: number): Audio {
  const end =
    duration === undefined
      ? audioDuration(a)
      : seconds(start) + seconds(duration);
  const p = Math.round(seconds(start) * a.sampleRate),
    q = Math.round(end * a.sampleRate);
  return { ...a, samples: a.samples.slice(p * a.channels, q * a.channels) };
}
export function remix(a: Audio, channels: number): Audio {
  validateAudio(a);
  if (channels === a.channels) return a;
  option(
    channels === 1 || a.channels === 1,
    "Channel conversion expects mono input or output",
  );
  const samples = new Float64Array(
    audioSize(a.samples.length / a.channels, channels, a.sampleRate),
  );
  if (channels === 1) {
    for (let i = 0; i < samples.length; i++) {
      let sum = 0;
      for (let c = 0; c < a.channels; c++) sum += a.samples[i * a.channels + c];
      samples[i] = sum / a.channels;
    }
  } else {
    for (let i = 0; i < a.samples.length; i++)
      samples.fill(a.samples[i], i * channels, (i + 1) * channels);
  }
  return { ...a, channels, samples };
}
function sinc(x: number) {
  return Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}
export function resample(a: Audio, sampleRate: number): Audio {
  validateAudio(a);
  if (sampleRate === a.sampleRate) return a;
  const { samples, channels } = a,
    count = samples.length / channels,
    step = a.sampleRate / sampleRate;
  const out = new Float64Array(
    audioSize(Math.round(count / step), channels, sampleRate),
  );
  // Low-pass before decimation. Cache fractional phases for rational rates.
  const cutoff = Math.min(1, 1 / step),
    radius = Math.min(256, Math.ceil(16 / cutoff));
  const phases = new Map<number, Float64Array>();
  for (let j = 0; j < out.length / channels; j++) {
    const whole = Math.floor((j * a.sampleRate) / sampleRate),
      frac = (j * a.sampleRate) % sampleRate;
    let taps = phases.get(frac);
    if (!taps) {
      taps = new Float64Array(2 * radius);
      let sum = 0;
      for (let i = 0; i < taps.length; i++) {
        const x = i - radius + 1 - frac / sampleRate;
        sum += taps[i] = sinc(x * cutoff) * sinc(x / radius);
      }
      for (let i = 0; i < taps.length; i++) taps[i] /= sum;
      if (phases.size < 4096) phases.set(frac, taps);
    }
    for (let i = 0; i < taps.length; i++) {
      const p = clamp(whole + i - radius + 1, 0, count - 1) * channels;
      for (let c = 0; c < channels; c++)
        out[j * channels + c] += samples[p + c] * taps[i];
    }
  }
  return { sampleRate, channels, samples: out };
}
function align(a: Audio, first: Audio) {
  return resample(remix(a, first.channels), first.sampleRate);
}
export function concatAudio(inputs: readonly Audio[]): Audio {
  option(inputs.length > 0, "Expected at least one input");
  const first = inputs[0],
    parts = inputs.map((a) => align(a, first));
  const length = parts.reduce((n, a) => n + a.samples.length, 0);
  const samples = new Float64Array(
    audioSize(length / first.channels, first.channels, first.sampleRate),
  );
  let p = 0;
  for (const part of parts) {
    samples.set(part.samples, p);
    p += part.samples.length;
  }
  return { ...first, samples };
}
export function mixAudio(
  inputs: readonly Audio[],
  opts: {
    duration?: "longest" | "shortest" | "first";
    normalize?: boolean;
    weights?: readonly number[];
  } = {},
): Audio {
  option(inputs.length > 0, "Expected at least one input");
  const first = inputs[0],
    parts = inputs.map((a) => align(a, first));
  const weights = opts.weights ?? inputs.map(() => 1);
  option(
    weights.length === parts.length && weights.every(Number.isFinite),
    "Expected a finite weight for each input",
  );
  const lengths = parts.map((a) => a.samples.length);
  const length =
    opts.duration === "first"
      ? lengths[0]
      : opts.duration === "shortest"
        ? Math.min(...lengths)
        : Math.max(...lengths);
  const samples = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0,
      weight = 0;
    for (let j = 0; j < parts.length; j++)
      if (i < lengths[j]) {
        sum += parts[j].samples[i] * weights[j];
        weight += Math.abs(weights[j]);
      }
    samples[i] = opts.normalize === false ? sum : sum / (weight || 1);
  }
  return { ...first, samples };
}
export function audioStats(a: Audio) {
  validateAudio(a);
  let peak = 0,
    energy = 0;
  for (const x of a.samples) {
    peak = Math.max(peak, Math.abs(x));
    energy += x * x;
  }
  const rms = Math.sqrt(energy / (a.samples.length || 1));
  return {
    peak,
    rms,
    peakDb: 20 * Math.log10(peak),
    rmsDb: 20 * Math.log10(rms),
  };
}
function apply(a: Audio, f: Filter): Audio {
  const { sampleRate, channels, samples } = a;
  const count = samples.length / channels;
  switch (f.name) {
    case "anull":
      return a;
    case "volume": {
      const arg = f.get("0|volume", "1");
      const gain = /db$/i.test(arg)
        ? 10 ** (number(arg.slice(0, -2)) / 20)
        : number(arg);
      option(Number.isFinite(gain), "Invalid volume");
      return { ...a, samples: samples.map((x) => x * gain) };
    }
    case "atrim": {
      const start = seconds(f.get("start|0", "0")),
        end = f.get("end|1"),
        duration = f.get("duration");
      const lo = f.num("start_sample", Math.round(start * sampleRate)),
        hi = f.num(
          "end_sample",
          end ? Math.round(seconds(end) * sampleRate) : count,
        );
      integer(lo, "First sample", Number.MAX_SAFE_INTEGER, 0);
      integer(hi, "Last sample", Number.MAX_SAFE_INTEGER, 0);
      return {
        ...a,
        samples: samples.slice(
          lo * channels,
          Math.min(
            hi,
            duration ? lo + Math.round(seconds(duration) * sampleRate) : count,
          ) * channels,
        ),
      };
    }
    case "areverse":
      return {
        ...a,
        samples: samples.map(
          (_, i) =>
            samples[
              (count - 1 - Math.floor(i / channels)) * channels + (i % channels)
            ],
        ),
      };
    case "aresample":
      return resample(a, f.num("0|sample_rate|osr"));
    case "asetrate": {
      const rate = integer(f.num("0|sample_rate|r"), "Sample rate", 768000);
      return { ...a, sampleRate: rate };
    }
    case "afade": {
      const type = f.get("type|t|0", "in");
      option(type === "in" || type === "out", "afade expects in or out");
      const start = f.num(
        "ss|start_sample",
        seconds(f.get("start_time|st", "0")) * sampleRate,
      );
      const duration = f.num(
        "ns|nb_samples",
        seconds(f.get("duration|d", String(44100 / sampleRate))) * sampleRate,
      );
      option(start >= 0 && duration > 0, "Invalid fade timing");
      return {
        ...a,
        samples: samples.map((v, i) => {
          const t = clamp((Math.floor(i / channels) - start) / duration, 0, 1);
          return v * (type === "in" ? t : 1 - t);
        }),
      };
    }
    case "adelay": {
      const values = f
        .get("0|delays")
        .split("|")
        .map((x) =>
          x.endsWith("S")
            ? integer(+x.slice(0, -1), "Delay", Number.MAX_SAFE_INTEGER, 0)
            : Math.round(seconds(x.endsWith("s") ? x : x + "ms") * sampleRate),
        );
      const all = f.num("all", 0);
      const delays = Array.from(
        { length: channels },
        (_, c) => values[c] ?? (all ? values.at(-1)! : 0),
      );
      const out = new Float64Array(
        audioSize(count + Math.max(...delays), channels, sampleRate),
      );
      for (let i = 0; i < samples.length; i++)
        out[i + delays[i % channels] * channels] = samples[i];
      return { ...a, samples: out };
    }
    case "apad": {
      const pad = f.get("pad_dur"),
        whole = f.get("whole_dur");
      const n = f.num(
        "pad_len",
        pad ? Math.round(seconds(pad) * sampleRate) : 0,
      );
      const total = f.num(
        "whole_len",
        whole ? Math.round(seconds(whole) * sampleRate) : 0,
      );
      option(
        n >= 0 && total >= 0 && (n || total),
        "apad needs a finite length",
      );
      const out = new Float64Array(
        audioSize(Math.max(count + n, total), channels, sampleRate),
      );
      out.set(samples);
      return { ...a, samples: out };
    }
    case "highpass":
    case "lowpass": {
      const high = f.name === "highpass",
        freq = f.num("f|frequency|0", high ? 3000 : 500);
      option(
        freq > 0 && freq < sampleRate / 2,
        "Cutoff must be between zero and Nyquist",
      );
      const w = (2 * Math.PI * freq) / sampleRate,
        cos = Math.cos(w),
        alpha = Math.sin(w) / Math.SQRT2;
      const b0 = (1 + (high ? cos : -cos)) / 2,
        b1 = high ? -2 * b0 : 2 * b0;
      const out = new Float64Array(samples.length);
      for (let c = 0; c < channels; c++) {
        let x1 = 0,
          x2 = 0,
          y1 = 0,
          y2 = 0;
        for (let i = c; i < samples.length; i += channels) {
          const y =
            (b0 * samples[i] +
              b1 * x1 +
              b0 * x2 +
              2 * cos * y1 -
              (1 - alpha) * y2) /
            (1 + alpha);
          out[i] = y;
          x2 = x1;
          x1 = samples[i];
          y2 = y1;
          y1 = y;
        }
      }
      return { ...a, samples: out };
    }
    default:
      unsupported(`Unsupported audio filter ${f.name}`);
  }
}
export function filterAudio(audio: Audio, filters: string) {
  validateAudio(audio);
  return chain(audio, filters, apply);
}
