import { createRequire } from "node:module";
import {
  bytes,
  MediaError,
  integer,
  option,
  rate,
  seconds,
  unsupported,
  videoSize,
  type Format,
  type InputOptions,
  type Media,
  type OutputOptions,
  type TransformOptions,
} from "./core.js";
import {
  decode,
  encode,
  formats,
  imageFormat,
  parseFormat,
  streamsFor,
  transform,
} from "./media.js";
import { pixel } from "./pixels.js";
import { pcm } from "./pcm.js";
import { extractTrack, remuxMp4 } from "./mp4.js";
import { lavfi } from "./sources.js";
import { dimensions, Filter, number } from "./filter.js";
import { concatAudio, mixAudio } from "./audio.js";
import { concatVideo, overlay } from "./video.js";

export type InputFiles = Readonly<Record<string, Uint8Array>>;
export type OutputFiles = Record<string, Buffer>;
export interface CommandIO {
  read: (name: string) => Uint8Array | undefined;
}
const manifest = createRequire(import.meta.url)("../package.json") as {
  name: string;
  version: string;
};
export const version = `${manifest.name} ${manifest.version}`;
function help(cliName: string) {
  return `${version}
Usage: ${cliName} [input options] -i INPUT [output options] OUTPUT

Input     -f FORMAT  -s WIDTHxHEIGHT  -pix_fmt FORMAT  -framerate RATE
          -ar HZ  -ac CHANNELS  -ss TIME  -t TIME  -start_number N
Output    -f FORMAT  -c:a CODEC  -c:v CODEC  -frames:v N  -r RATE
          -af FILTERS  -vf FILTERS  -map INPUT[:a|v]  -an  -vn
          -ss TIME  -t TIME  -to TIME  -shortest  -metadata KEY=VALUE
Global    -y  -n  -formats  -filters
          -h, -help, --help       Show this help
          -version, --version     Print the installed version
Use - for stdin or stdout. Specify -f for stdout and raw inputs.

Examples:
  ${cliName} -f lavfi -i sine=f=440:d=1 -af volume=0.5 tone.wav
  ${cliName} -i clip.avi -vf scale=320:-2,fps=8 preview.gif
  ${cliName} -i clip.mp4 -map 0:a -c:a copy audio.aac
`;
}
const filters = `Sources: sine anullsrc color nullsrc testsrc
Audio: anull atrim volume areverse aresample asetrate afade adelay apad highpass lowpass
Video: null trim crop scale pad hflip vflip transpose fps format reverse negate eq hue fade
Multiple inputs: amix concat overlay
`;
interface FileArgs extends Omit<TransformOptions, "metadata"> {
  path: string;
  format?: string;
  size?: [number, number];
  pixelFormat?: InputOptions["pixelFormat"];
  acodec?: string;
  vcodec?: string;
  codec?: string;
  end?: number;
  maps: string[];
  metadata: Record<string, string>;
  startNumber?: number;
  loop?: number;
}
function fresh(): FileArgs {
  return { path: "", maps: [], metadata: Object.create(null) };
}
export function argument(args: readonly string[], i: number) {
  option(i < args.length && args[i] !== "", `Missing value for ${args[i - 1]}`);
  return args[i];
}
function parse(args: readonly string[], cliName: string) {
  const inputs: FileArgs[] = [],
    outputs: FileArgs[] = [];
  let overwrite = false,
    noOverwrite = false,
    graph = "",
    a = fresh(),
    message = "";
  for (let i = 0; i < args.length; i++) {
    const flag = args[i],
      arg = () => argument(args, ++i);
    switch (flag) {
      case "-h":
      case "--help":
      case "-help":
        message = help(cliName);
        break;
      case "-version":
      case "--version":
        message = version + "\n";
        break;
      case "-formats":
        message =
          "Media formats: " +
          formats.join(" ") +
          "\nSources: lavfi\nStream copy: adts h264\n";
        break;
      case "-filters":
        message = filters;
        break;
      case "-v":
      case "-loglevel":
        arg();
        break;
      case "-hide_banner":
      case "-nostdin":
      case "-nostats":
        break;
      case "-y":
        overwrite = true;
        break;
      case "-n":
        noOverwrite = true;
        break;
      case "-f":
        a.format = arg();
        break;
      case "-ss":
        a.start = seconds(arg());
        break;
      case "-t":
        a.duration = seconds(arg());
        break;
      case "-to":
        a.end = seconds(arg());
        break;
      case "-ar":
        a.sampleRate = integer(+arg(), "Sample rate", 768000);
        break;
      case "-ac":
        a.channels = integer(+arg(), "Channels", 32);
        break;
      case "-s":
      case "-video_size":
        a.size = dimensions(arg());
        break;
      case "-r":
      case "-framerate":
        a.frameRate = rate(arg());
        break;
      case "-pix_fmt":
      case "-pixel_format":
        a.pixelFormat = pixel(arg());
        break;
      case "-start_number":
        a.startNumber = integer(
          +arg(),
          "Start number",
          Number.MAX_SAFE_INTEGER,
          0,
        );
        break;
      case "-i": {
        option(!outputs.length, "Place input files before outputs");
        a.path = arg();
        inputs.push(a);
        a = fresh();
        break;
      }
      case "-map":
        a.maps.push(arg());
        break;
      case "-an":
        a.audio = false;
        break;
      case "-vn":
        a.video = false;
        break;
      case "-c":
      case "-codec":
        a.codec = arg();
        break;
      case "-c:a":
      case "-codec:a":
      case "-acodec":
        a.acodec = arg();
        break;
      case "-c:v":
      case "-codec:v":
      case "-vcodec":
        a.vcodec = arg();
        break;
      case "-af":
      case "-filter:a":
        a.audioFilter = arg();
        break;
      case "-vf":
      case "-filter:v":
        a.videoFilter = arg();
        break;
      case "-filter_complex":
        graph = arg();
        break;
      case "-vframes":
      case "-frames:v":
        a.frames = integer(+arg(), "Frame count", 100000);
        break;
      case "-shortest":
        a.shortest = true;
        break;
      case "-loop":
        a.loop = integer(+arg(), "Loop count", 65535, -1);
        break;
      case "-metadata": {
        const value = arg(),
          eq = value.indexOf("=");
        option(eq > 0, "Expected -metadata KEY=VALUE");
        a.metadata[value.slice(0, eq)] = value.slice(eq + 1);
        break;
      }
      default: {
        if (flag !== "-" && flag.startsWith("-"))
          unsupported(`Unsupported option ${flag}`);
        a.path = flag;
        outputs.push(a);
        a = fresh();
      }
    }
  }
  option(!(overwrite && noOverwrite), "Choose one overwrite mode");
  if (!message) {
    option(
      inputs.length && outputs.length,
      "Provide an input and an output. Use -h for help.",
    );
    option(
      JSON.stringify(a) === JSON.stringify(fresh()),
      "Trailing file options need an output",
    );
    for (const file of [...inputs, ...outputs])
      if (file.end !== undefined && file.duration === undefined) {
        option(file.end > (file.start ?? 0), "-to must follow the start time");
        file.duration = file.end - (file.start ?? 0);
      }
    for (const f of inputs)
      option(
        !f.maps.length &&
          !f.audioFilter &&
          !f.videoFilter &&
          !f.frames &&
          !f.shortest &&
          !f.acodec &&
          !f.vcodec &&
          !f.codec &&
          !Object.keys(f.metadata).length &&
          f.loop === undefined,
        "Place output options after -i",
      );
  }
  return { inputs, outputs, overwrite, graph, message };
}
function extension(path: string) {
  return path.slice(path.lastIndexOf(".") + 1).toLowerCase();
}
function outputFormat(out: FileArgs) {
  let name = out.format ?? extension(out.path);
  if (name === "image2" || name === "image2pipe")
    name = out.vcodec ?? out.codec ?? extension(out.path);
  if (name === "aac" || name === "adts") return "adts";
  if (name === "264" || name === "h264") return "h264";
  return parseFormat(name);
}
function encoder(out: FileArgs, format: Format): OutputOptions {
  const { audio, video } = streamsFor(format);
  const ac = out.acodec ?? (audio ? out.codec : undefined),
    vc = out.vcodec ?? (video ? out.codec : undefined);
  const opts: OutputOptions = {
    format,
    pixelFormat: out.pixelFormat,
    loop: out.loop,
  };
  if (ac) {
    if (ac === "flac") opts.audioCodec = "flac";
    else if (ac.startsWith("pcm_")) opts.audioCodec = `pcm_${pcm(ac.slice(4))}`;
    else unsupported(`Unsupported audio encoder ${ac}`);
  }
  if (vc) {
    if (vc === "mjpeg" || vc === "png" || vc === "h264" || vc === "rawvideo")
      opts.videoCodec = vc;
    else if (
      (vc === format && ["gif", "ppm", "pgm", "bmp"].includes(vc)) ||
      (vc === "wrapped_avframe" && format === "yuv4mpegpipe")
    )
      return opts;
    else unsupported(`Unsupported video encoder ${vc}`);
  }
  return opts;
}
export function stdinName(path: string) {
  return path === "-" || path === "pipe:0" ? "-" : path;
}
function read(io: CommandIO, path: string) {
  const data = io.read(stdinName(path));
  option(data, `Input file not found: ${path}`);
  return data;
}
const pattern = /%(?:0([1-9]\d?))?d/;
function numbered(name: string, n: number) {
  return name.replace(pattern, (_, digits) =>
    String(n).padStart(Number(digits ?? 0), "0"),
  );
}
function load(
  input: FileArgs,
  io: CommandIO,
  select: { audio: boolean; video: boolean },
  out: FileArgs,
): Media {
  let media: Media;
  if (input.format === "lavfi") {
    const bound =
      input.duration ??
      (out.duration === undefined
        ? undefined
        : out.duration + (out.start ?? 0));
    media = lavfi(input.path, {
      duration: bound === undefined ? undefined : bound + (input.start ?? 0),
      frames: out.frames,
    });
  } else {
    const fmt =
      input.format && input.format !== "image2"
        ? parseFormat(input.format)
        : undefined;
    const opts: InputOptions = {
      format: fmt,
      sampleRate: input.sampleRate,
      channels: input.channels,
      width: input.size?.[0],
      height: input.size?.[1],
      frameRate: input.frameRate,
      pixelFormat: input.pixelFormat,
    };
    if (pattern.test(input.path)) {
      let n = input.startNumber ?? 0;
      if (input.startNumber === undefined && !io.read(numbered(input.path, n)))
        n = 1;
      const first = decode(read(io, numbered(input.path, n)), opts).video;
      option(
        first?.frames.length === 1,
        "Expected a numbered still image sequence",
      );
      const frames = [first.frames[0]];
      for (;;) {
        const next = io.read(numbered(input.path, ++n));
        if (!next) break;
        videoSize(first.width, first.height, frames.length + 1);
        const image = decode(next, opts).video;
        option(
          image &&
            image.width === first.width &&
            image.height === first.height &&
            image.frames.length === 1,
          "Image sequence dimensions must match",
        );
        frames.push(image.frames[0]);
      }
      media = { video: { ...first, frames } };
    } else media = decode(read(io, input.path), opts, select);
  }
  return transform(media, {
    start: input.start,
    duration: input.duration,
    audio: input.audio,
    video: input.video,
  });
}

function complex(inputs: Media[], text: string): Media {
  const f = new Filter(text);
  let result: Media;
  if (f.name === "amix") {
    option(
      f.num("inputs|0", 2) === inputs.length,
      "amix input count must match",
    );
    const duration = f.get("duration|1", "longest");
    option(
      duration === "longest" || duration === "shortest" || duration === "first",
      "Invalid mix duration",
    );
    const weights = f.get("weights");
    const audio = mixAudio(
      inputs.map((m) => {
        option(m.audio, "amix requires audio inputs");
        return m.audio;
      }),
      {
        duration,
        normalize: !!f.num("normalize", 1),
        weights: weights
          ? weights.split(/ +/).map((s) => number(s))
          : undefined,
      },
    );
    result = { audio };
  } else if (f.name === "overlay") {
    option(
      inputs.length === 2 && inputs[0].video && inputs[1].video,
      "Overlay expects two video inputs",
    );
    result = {
      video: overlay(
        inputs[0].video,
        inputs[1].video,
        f.num("x|0", 0),
        f.num("y|1", 0),
      ),
      audio: inputs[0].audio,
    };
  } else if (f.name === "concat") {
    option(f.num("n|0", 2) === inputs.length, "concat input count must match");
    const video = f.num("v|1", 1),
      audio = f.num("a|2", 0);
    option(
      (video === 0 || video === 1) &&
        (audio === 0 || audio === 1) &&
        (video || audio),
      "concat supports one stream per kind",
    );
    result = {};
    if (video)
      result.video = concatVideo(
        inputs.map((m) => {
          option(m.video, "concat requires video");
          return m.video;
        }),
      );
    if (audio)
      result.audio = concatAudio(
        inputs.map((m) => {
          option(m.audio, "concat requires audio");
          return m.audio;
        }),
      );
  } else unsupported(`Unsupported complex filter ${text}`);
  f.finish();
  return result;
}
function selectInputs(
  inputs: FileArgs[],
  io: CommandIO,
  out: FileArgs,
  format: Format,
  graph: string,
) {
  const use = streamsFor(format);
  use.audio &&= out.audio !== false;
  use.video &&= out.video !== false && extension(out.path) !== "m4a";
  if (graph) {
    option(
      !out.maps.length,
      "Complex filters select their inputs in file order",
    );
    return complex(
      inputs.map((input) => load(input, io, use, out)),
      graph,
    );
  }
  const result: Media = {};
  const maps = out.maps.length ? out.maps : inputs.map((_, i) => String(i));
  for (const map of maps) {
    const m = /^(\d+)(?::([av])(?::0)?)?(\?)?$/.exec(map);
    option(m && inputs[+m[1]], `Invalid stream map ${map}`);
    const audio =
      use.audio && m[2] !== "v" && (!result.audio || !!out.maps.length);
    const video =
      use.video && m[2] !== "a" && (!result.video || !!out.maps.length);
    if (!audio && !video) {
      option(
        !out.maps.length || m[3],
        `Stream map ${map} conflicts with output`,
      );
      continue;
    }
    const input = inputs[+m[1]];
    let decoded: Media;
    try {
      decoded = load(input, io, { audio, video }, out);
    } catch (error) {
      if (
        (m[3] || !out.maps.length) &&
        error instanceof MediaError &&
        error.code === "NO_STREAM"
      )
        continue;
      throw error;
    }
    if (out.maps.length && !m[3])
      option(
        (audio && decoded.audio) || (video && decoded.video),
        `Stream map ${map} matched no streams`,
      );
    if (audio && decoded.audio) {
      option(!result.audio, "Select a single audio stream");
      result.audio = decoded.audio;
    }
    if (video && decoded.video) {
      option(!result.video, "Select a single video stream");
      result.video = decoded.video;
    }
    result.metadata ??= decoded.metadata;
  }
  return result;
}
function streamCopy(
  inputs: FileArgs[],
  out: FileArgs,
  format: Format | "adts" | "h264",
  io: CommandIO,
) {
  option(
    inputs.length === 1 && out.maps.length <= 1,
    "Stream copy expects one input",
  );
  const input = inputs[0],
    map = out.maps[0];
  option(
    !out.size &&
      !out.audioFilter &&
      !out.videoFilter &&
      !out.sampleRate &&
      !out.frameRate &&
      !out.channels &&
      !out.frames &&
      !out.pixelFormat &&
      !out.shortest &&
      out.loop === undefined &&
      [input, out].every(
        (f) => f.start === undefined && f.duration === undefined,
      ),
    "Stream copy requires unmodified tracks",
  );
  const data = read(io, input.path);
  if (format === "adts" || format === "h264") {
    option(
      !Object.keys(out.metadata).length,
      "Elementary streams require plain packet copy",
    );
    const type = format === "adts" ? "a" : "v";
    const spec = map ? new RegExp(`^0:${type}(?::(\\d+))?$`).exec(map) : null;
    option(!map || spec, `Expected -map 0:${type}`);
    option(
      (type === "a" ? (out.acodec ?? out.codec) : (out.vcodec ?? out.codec)) ===
        "copy" && (type === "a" ? out.audio : out.video) !== false,
      "Choose the matching stream for copy",
    );
    return extractTrack(data, format, Number(spec?.[1] ?? 0));
  }
  if (
    (format === "mp4" || format === "mov") &&
    (map ||
      out.audio === false ||
      out.video === false ||
      out.acodec ||
      out.vcodec ||
      extension(out.path) === "m4a" ||
      Object.keys(out.metadata).length)
  ) {
    const spec = map ? /^0(?::([av])(?::(\d+))?)?$/.exec(map) : null;
    option(!map || spec, "Expected -map 0:a or -map 0:v");
    const index = spec?.[2] === undefined ? 0 : Number(spec[2]);
    const audio =
      input.audio !== false && out.audio !== false && spec?.[1] !== "v";
    const video =
      input.video !== false &&
      out.video !== false &&
      spec?.[1] !== "a" &&
      extension(out.path) !== "m4a";
    option(
      !audio || (out.acodec ?? out.codec) === "copy",
      "Use -c copy for all selected streams",
    );
    option(
      !video || (out.vcodec ?? out.codec) === "copy",
      "Use -c copy for all selected streams",
    );
    return remuxMp4(data, {
      audio: audio && (spec?.[1] === "a" ? index : true),
      video: video && (spec?.[1] === "v" ? index : true),
      metadata: out.metadata,
    });
  }
  option(
    !Object.keys(out.metadata).length,
    "Metadata editing requires an encoded output or movie stream copy",
  );
  option(
    out.codec === "copy" &&
      !out.acodec &&
      !out.vcodec &&
      !map &&
      out.audio !== false &&
      out.video !== false &&
      input.audio !== false &&
      input.video !== false,
    "Whole-file copy expects -c copy and all streams",
  );
  option(
    parseFormat(input.format ?? extension(input.path)) === format,
    "Whole-file copy requires matching formats",
  );
  return bytes(data);
}
export function execute(
  args: readonly string[],
  io: CommandIO,
  cliName = "ffmpeg-ts",
) {
  const { inputs, outputs, overwrite, graph, message } = parse(args, cliName);
  const files: OutputFiles = Object.create(null);
  function add(path: string, b: Buffer) {
    const name = path === "pipe:1" ? "-" : path;
    option(!(name in files), `Duplicate output ${name}`);
    files[name] = b;
  }
  if (message) add("-", Buffer.from(message));
  else
    for (const out of outputs) {
      const format = outputFormat(out);
      if ([out.acodec, out.vcodec, out.codec].includes("copy")) {
        option(!graph, "Stream copy requires unfiltered input");
        add(out.path, streamCopy(inputs, out, format, io));
        continue;
      }
      if (format === "adts" || format === "h264")
        unsupported(`Use -c copy to extract ${format} from a movie`);
      const selected = selectInputs(inputs, io, out, format, graph);
      const filters = [
        out.videoFilter,
        out.size ? "scale=" + out.size.join(":") : undefined,
      ]
        .filter(Boolean)
        .join(",");
      const media = transform(selected, { ...out, videoFilter: filters });
      const options = encoder(out, format);
      if (pattern.test(out.path)) {
        option(
          imageFormat(format) && media.video,
          "Numbered output expects an image format",
        );
        const video = media.video;
        video.frames.forEach((frame, i) =>
          add(
            numbered(out.path, (out.startNumber ?? 1) + i),
            encode(
              { video: { ...video, frames: [frame], durations: undefined } },
              options,
            ),
          ),
        );
      } else add(out.path, encode(media, options));
    }
  return { files, overwrite };
}
/** Execute with a caller-owned virtual filesystem. The "-" key denotes a pipe. */
export function ffmpeg(
  args: readonly string[],
  inputs: InputFiles = {},
): OutputFiles {
  return execute(args, {
    read: (name) => (Object.hasOwn(inputs, name) ? inputs[name] : undefined),
  }).files;
}
