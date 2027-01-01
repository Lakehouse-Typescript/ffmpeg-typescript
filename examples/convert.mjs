// Run `npm run demo` from the repository root.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encode, probe, sine, testSource, transcode } from "ffmpeg-typescript";

const clip = encode(
  {
    video: testSource({ width: 160, height: 90, frameRate: 12, duration: 2 }),
    audio: sine({ frequency: 440, sampleRate: 24000, duration: 2 }),
    metadata: { title: "Color bars" },
  },
  { format: "mp4" },
);

const preview = transcode(clip, {
  format: "gif",
  videoFilter: "scale=128:-2,fps=6",
});
const audio = transcode(clip, {
  format: "flac",
  audioFilter: "afade=t=in:d=0.05,afade=t=out:st=1.9:d=0.1",
});
const thumbnail = transcode(clip, { format: "png", start: 0.5 });

for (const [name, bytes] of Object.entries({
  "bars.mp4": clip,
  "preview.gif": preview,
  "tone.flac": audio,
  "frame.png": thumbnail,
})) {
  const { streams, format } = probe(bytes);
  console.log(
    [
      name,
      streams.map((s) => s.codec_name).join("+"),
      format.duration ?? "still",
      format.size + " bytes",
    ].join("  "),
  );
  if (process.argv[2]) {
    mkdirSync(process.argv[2], { recursive: true });
    writeFileSync(join(process.argv[2], name), bytes, { flag: "wx" });
  }
}
