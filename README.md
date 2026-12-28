# FFmpeg TypeScript — Audio and video conversion in Node.js

Convert media in memory with `transcode` and inspect streams with `probe`. The `ffmpeg-ts` and `ffprobe-ts` commands also work with files and pipes.

Node.js 22.15+ · [Quick start](#quick-start) · [Features](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

## Quick start

Run the [conversion example](examples/convert.mjs) from the project root. Use a fresh `media` directory for the output.

```sh
npm ci
npm run build
node examples/convert.mjs media
node dist/ffprobe.js -show_entries stream=codec_name,width,height,sample_rate:format=duration -of json media/bars.mp4
```

The example writes a two-second MP4, a GIF preview, a FLAC tone and a PNG frame. The last command prints JSON describing the MP4 streams and duration.

## Guides

[Convert audio](GUIDE.md#convert-audio) · [Edit video](GUIDE.md#edit-video) · [Copy compressed tracks](GUIDE.md#copy-existing-compressed-tracks) · [CLI options](GUIDE.md#command-line)
