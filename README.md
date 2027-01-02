# FFmpeg TypeScript - Inspect and convert audio, video and images

Convert audio, video and images in memory with `transcode`, then inspect the streams with `probe`. For files and pipes, use the Node.js commands `ffmpeg-ts` and `ffprobe-ts`.

Node.js 22.15+ · [Quick start](#quick-start) · [Install from source](#install-from-source) · [CLI](#command-line) · [Features](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/ffmpeg-typescript/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

## Quick start

The [conversion example](examples/convert.mjs) turns one clip into a GIF, a sound file and a still frame. Run it from the repository root with a fresh `media` directory.

```sh
npm ci
npm run build
node examples/convert.mjs media
node dist/ffprobe.js -show_entries stream=codec_name,width,height,sample_rate:format=duration -of json media/bars.mp4
```

`media/bars.mp4` shows two seconds of color bars. The last command prints JSON describing the 160 × 90 video and 24 kHz audio. Open `preview.gif`, `tone.flac` and `frame.png` in the same directory to compare the three conversions.

## Command line

The two commands are `ffmpeg-ts` and `ffprobe-ts`. Run `node dist/ffmpeg.js --help` for conversion options or `node dist/ffmpeg.js --version` for the build number.

Use `node dist/ffmpeg.js -filters` to list the available filters and `node dist/ffprobe.js --help` to choose stream fields. The [pixel exchange example](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs/blob/main/docs/guides/independent-packages.md#exchange-rgba-frames) checks the bytes of two decoded frames.

## Run the example locally

From the repository root, install dependencies with `npm ci`. Run `npm run demo` to print the codec, duration and size of each output. To save the files, use `npm run demo -- media` with a fresh `media` directory.

## Install from source

### Run the local CLI

After `npm install` and `npm run build` in the repository root, use these commands to see the options and version for `ffmpeg-ts`.

```sh
npm run --silent cli -- --help
npm run --silent cli -- --version
```

Run `npm run` to list the other tools. For example, `npm run --silent cli:ffprobe-ts -- --help` shows the options for `ffprobe-ts`.

### Test the npm archive

Pack the checkout and install the archive in a temporary project. The final command prints the version of `ffmpeg-ts` from that project.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
"$app/node_modules/.bin/ffmpeg-ts" --version
```

## Guides

[Convert audio](GUIDE.md#convert-audio) · [Edit video](GUIDE.md#edit-video) · [Copy compressed tracks](GUIDE.md#copy-existing-compressed-tracks) · [CLI options](GUIDE.md#command-line)
