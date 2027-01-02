# Audio and video workflows

[Project overview](README.md) · [Quick start](README.md#quick-start) · [CLI](README.md#command-line) · [Features](FEATURES.md)

- [Install a local build](#install-a-local-build)
- [Convert audio](#convert-audio)
- [Edit video](#edit-video)
- [Copy existing compressed tracks](#copy-existing-compressed-tracks)
- [Command line](#command-line)
- [Development](#development)

The engine runs in process. TypeScript handles the media pipeline, containers, filters, and codecs, with Node's zlib for PNG compression and [jpeg-js](https://github.com/jpeg-js/jpeg-js) for JPEG. The optional reference suite uses the system FFmpeg tools.

## Install a local build

For a second project, run `npm pack` in this checkout. Install the resulting archive in the second project with `npm install /path/to/ffmpeg-typescript-0.1.0.tgz`. The package includes TypeScript declarations and three executables. `ffmpeg-typescript` is an alias for `ffmpeg-ts`.

## Convert audio

After the quick start, save this example as `excerpt.mjs` in the checkout
and run `node excerpt.mjs`. It reads the generated `media/tone.flac`, writes
a one-second `excerpt.wav`, and prints `1.000000`.

Use `probe` to check the output container and streams in memory. When the
encoded tracks already fit the destination, [copy them directly](#copy-existing-compressed-tracks)
to save the decoding and encoding work.

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { probe, transcode } from "ffmpeg-typescript";

const input = readFileSync("media/tone.flac");
const excerpt = transcode(input, {
  format: "wav",
  start: 0.5,
  duration: 1,
  sampleRate: 16000,
  channels: 1,
  audioFilter: "volume=-3dB,afade=t=in:d=0.05",
  metadata: { title: "Excerpt" },
});
writeFileSync("excerpt.wav", excerpt);
console.log(probe(excerpt).format.duration); // 1.000000
```

## Edit video

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { transcode } from "ffmpeg-typescript";

const preview = transcode(readFileSync("media/bars.mp4"), {
  format: "gif",
  videoFilter: "crop=128:72,scale=96:-2,fps=6",
  loop: 0,
});
writeFileSync("preview.gif", preview);
```

The TypeScript H.264 encoder uses independent I_PCM pictures to preserve YUV samples. Allow space for uncompressed picture data. Frame editing supports that H.264 profile, Motion JPEG, PNG video, raw frames, Y4M, and GIF. For ordinary H.264/AAC camera files, use the inspection and stream-copy operations below.

### Add a color marker

This example puts a translucent square eight pixels from the top left of the test clip. It keeps the original frame timing and audio.

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { color, decode, encode, overlay } from "ffmpeg-typescript";

const clip = decode(readFileSync("media/bars.mp4"));
if (clip.video) {
  const marker = color({ width: 12, height: 12, color: "orange@0.75", frameRate: 1 });
  const video = overlay(clip.video, marker, 8, 8);
  writeFileSync("marked.mp4", encode({ ...clip, video }, { format: "mp4" }));
}
```

For variable frame rates, `overlay` samples the foreground at the midpoint of each base frame. It holds the final foreground frame through the end of the base clip.

Use `fromImageData(images, 24)` to turn an array of equally sized RGBA snapshots into a 24 fps video. Each snapshot has `width`, `height` and `data` fields, as returned by a browser canvas, Skia or OpenCV. A single image also works. `toImageData(video, 0)` copies the first frame into a fresh `Uint8ClampedArray` with its dimensions.

### Keep transparent frames in a movie

PNG video in MOV, MP4 and AVI uses one pixel format across the clip. If a later frame has transparency, the opening frame also uses RGBA. This lets players see the alpha channel when they open the track.

```ts
import { decode, encode, fromImageData, probe, toImageData } from "ffmpeg-typescript"

const opaque = { width: 1, height: 1, data: Uint8Array.of(30, 60, 90, 255) }
const fade = { ...opaque, data: Uint8ClampedArray.of(30, 60, 90, 128) }
const video = fromImageData([opaque, fade, fade], 25, { copy: false })
const clip = encode({ video }, { format: "mov", videoCodec: "png" })
console.log(probe(clip).streams[0]?.pix_fmt) // rgba
const decoded = decode(clip).video
if (decoded) {
  const image = toImageData(decoded, 1, { copy: false })
  console.log(image.data[3]) // 128
}
```

Both helpers copy by default. With `copy: false`, both views share the same bytes, including the exact offset of a subarray. Changes through either view are visible to the other. Use the default when a canvas renderer reuses its storage for the next frame.

For a fixed export format, set `pixelFormat` to `"rgba"`, `"rgb24"` or `"gray"`. Use `"rgba"` to carry an alpha channel even in a fully opaque clip.

### Pass frames between four packages

The [pixel pipeline](examples/pixel-pipeline.mjs) starts with a tiny Adam7 PNG.
FFmpeg expands its two-bit palette into RGBA. OpenCV rotates the pixels, ImageMagick
mirrors them, and Skia encodes the result as a PNG. The script decodes it again and
checks every channel against a matrix transpose, including the transparent pixels.

In the project where you installed the FFmpeg archive, add
`opencv-typescript`, `imagemagick-typescript`, and `browser-typescript` for this
example. The image encoder comes from `browser-typescript/skia`. The audio and video examples above use the base package alone.
Run the bundled script from the project root.

```sh
node node_modules/ffmpeg-typescript/examples/pixel-pipeline.mjs
# 2×3, 2 frames, 48 RGBA bytes
```

Pass a PNG path as the final argument to try your own input. The example keeps
everything in memory. Raw video output stores the frames in order in one buffer.
For RGBA, each frame occupies `width * height * 4` bytes.

## Copy existing compressed tracks

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { extractTrack, probe, remuxMp4 } from "ffmpeg-typescript";

const movie = readFileSync("camera.mp4");
console.log(probe(movie).streams);
writeFileSync("audio.m4a", remuxMp4(movie, { video: false }));
writeFileSync("silent.mp4", remuxMp4(movie, { audio: false }));
writeFileSync("video.h264", extractTrack(movie, "h264"));
writeFileSync("audio.aac", extractTrack(movie, "adts"));
```

Stream copy keeps the original compressed packets. Use an indexed MP4 or MOV with self-contained tracks. The [format guide](FEATURES.md#format-support) lists the supported operations by codec.

## Command line

Run these commands in a project with the package installed. The first command creates its own input.

```sh
npx ffmpeg-ts -f lavfi -i testsrc=s=160x90:r=12:d=2 -f lavfi -i sine=f=440:d=2 -c:v png bars.avi
npx ffmpeg-ts -i bars.avi -vf scale=96:-2,fps=6 preview.gif
npx ffmpeg-ts -i bars.avi -ss 0.5 -t 1 -ar 16000 excerpt.wav
npx ffmpeg-ts -i bars.avi -frames:v 3 'frame-%03d.png'
npx ffprobe-ts -select_streams v:0 -show_entries stream=width,height,nb_frames -of json bars.avi
npx ffmpeg-ts -i bars.avi -f flac - | npx ffprobe-ts -show_format -of json -
```

For a camera file with H.264 and AAC tracks, select the track to keep.

```sh
npx ffmpeg-ts -i camera.mp4 -map 0:a -c copy audio.m4a
npx ffmpeg-ts -i camera.mp4 -an -c copy silent.mp4
```

Use `-h`, `-formats`, and `-filters` for discovery. The CLI checks all output paths before writing and preserves existing files by default. Use `-y` to replace an existing output. Input files stay protected.

## Development

| Command | What it checks |
| --- | --- |
| `npm test` | Build, public types, codecs, filters, commands, file handling, and media validation |
| `npm run test:parity` | Local comparisons against FFmpeg and ffprobe, including decoded samples and pixels |
| `npm run test:package` | Offline archive installation, TypeScript consumer, example, and executable entry points |
| `npm run demo` | In-memory conversion with a summary of each output |

The reference script generates its own fixtures in a temporary directory. It uses FFmpeg with libx264, libvpx, libopus, Vorbis, MP3, and AAC support. The package check uses the npm cache populated by installation.
