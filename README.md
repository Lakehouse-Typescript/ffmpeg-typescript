# FFmpeg TypeScript

Convert audio, video and images in memory with `transcode`, then inspect the streams with `probe`. For files and pipes, use the Node.js commands `ffmpeg-ts` and `ffprobe-ts`.

Node.js 22.15+ · [Quick start](#quick-start) · [Features](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

## Quick start

The [conversion example](examples/convert.mjs) turns one clip into a GIF, a sound file and a still frame. Run it from the repository root with a fresh `media` directory.

```sh
npm ci
npm run build
node examples/convert.mjs media
node dist/ffprobe.js -show_entries stream=codec_name,width,height,sample_rate:format=duration -of json media/bars.mp4
```

`media/bars.mp4` shows two seconds of color bars. The last command prints JSON describing the 160 × 90 video and 24 kHz audio. Open `preview.gif`, `tone.flac` and `frame.png` in the same directory to compare the three conversions.

## Guides

[Convert audio](GUIDE.md#convert-audio) · [Edit video](GUIDE.md#edit-video) · [Copy compressed tracks](GUIDE.md#copy-existing-compressed-tracks) · [CLI options](GUIDE.md#command-line)
