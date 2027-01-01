import {
  color,
  decode,
  encode,
  ffmpeg,
  ffprobe,
  filterAudio,
  fromImageData,
  toImageData,
  type ImageDataOptions,
  probe,
  selectStreams,
  transcode,
  type Media,
  type TranscodeOptions,
} from "../src/index.js";
const tracks = [
  { index: 0, codec_name: "h264", codec_type: "video", trackId: 7 },
] as const;
const selected: 7 = selectStreams(tracks, "v")[0]!.trackId;
void selected;

const media: Media = { video: color({ width: 32, height: 16, frameRate: 4 }) };
const options: TranscodeOptions = {
  format: "mp4",
  videoCodec: "h264",
  videoFilter: "hflip",
};
const movie: Uint8Array = transcode(media, options);
const result: string | undefined = probe(movie).format.duration;
const data = decode(movie);
const shared: ImageDataOptions = { copy: false };
const video = fromImageData(
  { width: 2, height: 1, data: new Uint8ClampedArray(8) },
  25,
  shared,
);
const owned: Uint8ClampedArray<ArrayBuffer> = toImageData(video).data;
const pixels: Uint8ClampedArray = toImageData(video, 0, shared).data;
void [owned, pixels];
if (data.audio) filterAudio(data.audio, "volume=0.5");
const files = ffmpeg(["-i", "clip.mp4", "still.png"], { "clip.mp4": movie });
const report: string = ffprobe(["-of", "json", "still.png"], files);
void [result, report];
// @ts-expect-error Unknown output formats are caught at compile time.
encode(media, { format: "unknown" });
// @ts-expect-error Sample rates use numbers.
transcode(movie, { format: "wav", sampleRate: "48000" });
