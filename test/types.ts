import {
  color,
  decode,
  encode,
  ffmpeg,
  ffprobe,
  filterAudio,
  probe,
  transcode,
  type Media,
  type TranscodeOptions,
} from "../src/index.js";
const media: Media = { video: color({ width: 32, height: 16, frameRate: 4 }) };
const options: TranscodeOptions = {
  format: "mp4",
  videoCodec: "h264",
  videoFilter: "hflip",
};
const movie: Uint8Array = transcode(media, options);
const result: string | undefined = probe(movie).format.duration;
const data = decode(movie);
if (data.audio) filterAudio(data.audio, "volume=0.5");
const files = ffmpeg(["-i", "clip.mp4", "still.png"], { "clip.mp4": movie });
const report: string = ffprobe(["-of", "json", "still.png"], files);
void [result, report];
// @ts-expect-error Unknown output formats are caught at compile time.
encode(media, { format: "unknown" });
// @ts-expect-error Sample rates use numbers.
transcode(movie, { format: "wav", sampleRate: "48000" });
