import {
  integer,
  option,
  rate,
  seconds,
  unsupported,
  type Media,
} from "./core.js";
import { filterAudio, sine } from "./audio.js";
import { color, filterVideo, testSource } from "./video.js";
import { dimensions, Filter } from "./filter.js";

export function lavfi(
  graph: string,
  options: { duration?: number; frames?: number } = {},
): Media {
  const [source, ...filters] = graph.split(",");
  const f = new Filter(source);
  if (f.name === "sine" || f.name === "anullsrc") {
    const silent = f.name === "anullsrc";
    const frequency = silent ? 0 : f.num("frequency|f|0", 440);
    const sampleRate = f.num(
      silent ? "sample_rate|r|1" : "sample_rate|r|2",
      44100,
    );
    const layout = silent ? f.get("cl|channel_layout|0", "stereo") : "mono";
    option(
      layout === "stereo" || layout === "mono",
      "Expected mono or stereo layout",
    );
    const d = f.get("d|duration|3");
    f.finish();
    const audio = sine({
      sampleRate,
      frequency,
      channels: layout === "mono" ? 1 : 2,
      duration: d ? seconds(d) : (options.duration ?? 1),
    });
    return {
      audio: filters.length ? filterAudio(audio, filters.join(",")) : audio,
    };
  }
  if (f.name === "color" || f.name === "testsrc" || f.name === "nullsrc") {
    const solid = f.name === "color";
    const c = solid ? f.get("color|c|0", "black") : "black";
    const [width, height] = dimensions(
      f.get(solid ? "size|s|1" : "size|s|0", "320x240"),
    );
    const frameRate = rate(f.get(solid ? "rate|r|2" : "rate|r|1", "25"));
    const d = f.get(solid ? "duration|d|3" : "duration|d|2");
    f.finish();
    const duration = d
      ? seconds(d)
      : (options.duration ??
        (options.frames ? integer(options.frames, "Frames") / frameRate : 1));
    const video = (f.name === "testsrc" ? testSource : color)({
      width,
      height,
      frameRate,
      duration,
      color: c,
    });
    return {
      video: filters.length ? filterVideo(video, filters.join(",")) : video,
    };
  }
  unsupported(`Unsupported source ${f.name}`);
}
