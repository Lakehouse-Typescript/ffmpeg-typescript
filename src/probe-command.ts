import { option, rate, unsupported } from "./core.js";
import { dimensions } from "./filter.js";
import { parseFormat } from "./media.js";
import { pixel } from "./pixels.js";
import { probe, type ProbeOptions } from "./probe.js";
import {
  argument,
  stdinName,
  version,
  type CommandIO,
  type InputFiles,
} from "./command.js";

const help = `${version}
Usage: ffprobe-ts [options] INPUT
  -show_format   -show_streams   -select_streams v:0
  -show_entries stream=codec_name,width,height:format=duration
  -of json|default|compact|csv    -print_format json
  -f FORMAT  -ar HZ  -ac CHANNELS  -video_size WIDTHxHEIGHT
  -pixel_format FORMAT  -framerate RATE
  -h, -help, --help       Show this help
  -version, --version     Print the installed version

Example:
  ffprobe-ts -show_streams -of json clip.mp4
`;
type Fields = Record<string, unknown>;
function render(
  result: { streams?: Fields[]; format?: Fields },
  writer: string,
) {
  const [name, ...params] = writer.replace("=", ":").split(":");
  const json = name === "json",
    csv = name === "csv",
    compact = csv || name === "compact";
  option(
    json || compact || name === "default",
    `Unsupported output writer ${name}`,
  );
  let keys = !csv,
    wrappers = !csv,
    separator = csv ? "," : "|",
    indent = 2;
  for (const param of params) {
    const [k, v] = param.split("=");
    if (k === "noprint_wrappers" || k === "nw") wrappers = v !== "1";
    else if (k === "nokey" || k === "nk") keys = v !== "1";
    else if (k === "print_section" || k === "p") wrappers = v !== "0";
    else if (k === "item_sep" || k === "s") separator = v;
    else if (k === "compact" || k === "c") indent = v === "1" ? 0 : 2;
    else unsupported(`Unsupported writer option ${param}`);
  }
  if (json) return JSON.stringify(result, null, indent) + "\n";
  const lines: string[] = [];
  function section(name: string, data: Fields) {
    const values: string[] = [];
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      const entries =
        k === "tags"
          ? Object.entries(v as Fields).map(([key, value]) => [
              "TAG:" + key,
              value,
            ])
          : [[k, v]];
      for (const [key, value] of entries) {
        const s = (keys ? key + "=" : "") + String(value);
        values.push(
          csv && (/[\n\r"]/.test(s) || s.includes(separator))
            ? '"' + s.replaceAll('"', '""') + '"'
            : s,
        );
      }
    }
    if (compact)
      lines.push([...(wrappers ? [name] : []), ...values].join(separator));
    else {
      if (wrappers) lines.push("[" + name.toUpperCase() + "]");
      lines.push(...values);
      if (wrappers) lines.push("[/" + name.toUpperCase() + "]");
    }
  }
  for (const stream of result.streams ?? []) section("stream", stream);
  if (result.format) section("format", result.format);
  return lines.length ? lines.join("\n") + "\n" : "";
}
export function inspectCommand(args: readonly string[], io: CommandIO): string {
  const opts: ProbeOptions = {};
  let path = "",
    writer = "default",
    streams = false,
    format = false;
  const fields = new Map<string, string[] | undefined>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i],
      arg = () => argument(args, ++i);
    switch (flag) {
      case "-h":
      case "-help":
      case "--help":
        return help;
      case "-version":
      case "--version":
        return version + "\n";
      case "-v":
      case "-loglevel":
        arg();
        break;
      case "-hide_banner":
        break;
      case "-show_streams":
        streams = true;
        break;
      case "-show_format":
        format = true;
        break;
      case "-show_entries": {
        for (const item of arg().split(":")) {
          const [section, list] = item.split("=");
          option(
            ["stream", "format", "format_tags"].includes(section),
            `Unsupported section ${section}`,
          );
          fields.set(section, list === undefined ? undefined : list.split(","));
          if (section === "stream") streams = true;
          else format = true;
        }
        break;
      }
      case "-select_streams":
        opts.selectStreams = arg();
        break;
      case "-print_format":
      case "-of":
        writer = arg();
        break;
      case "-f":
        opts.format = parseFormat(arg());
        break;
      case "-ar":
        opts.sampleRate = +arg();
        break;
      case "-ac":
        opts.channels = +arg();
        break;
      case "-framerate":
        opts.frameRate = rate(arg());
        break;
      case "-pixel_format":
      case "-pix_fmt":
        opts.pixelFormat = pixel(arg());
        break;
      case "-s":
      case "-video_size":
        [opts.width, opts.height] = dimensions(arg());
        break;
      default: {
        if (flag !== "-" && flag !== "-i" && flag.startsWith("-"))
          unsupported(`Unsupported option ${flag}`);
        option(!path, "Expected a single input");
        path = flag === "-i" ? arg() : flag;
      }
    }
  }
  option(path, "Provide an input file. Use -h for help.");
  const data = io.read(stdinName(path));
  option(data, `Input file not found: ${path}`);
  const info = probe(data, { ...opts, filename: path });
  if (!streams && !format) streams = format = true;
  function pick(name: string, obj: object): Fields {
    const selected = fields.get(name);
    return Object.fromEntries(
      Object.entries(obj).filter(([k]) => !selected || selected.includes(k)),
    );
  }
  const out: { streams?: Fields[]; format?: Fields } = {};
  if (streams) out.streams = info.streams.map((s) => pick("stream", s));
  if (format) {
    out.format =
      fields.has("format_tags") && !fields.has("format")
        ? {}
        : pick("format", info.format);
    if (fields.has("format_tags") && info.format.tags)
      out.format.tags = pick("format_tags", info.format.tags);
  }
  return render(out, writer);
}
export function ffprobe(args: readonly string[], inputs: InputFiles): string {
  return inspectCommand(args, {
    read: (name) => (Object.hasOwn(inputs, name) ? inputs[name] : undefined),
  });
}
