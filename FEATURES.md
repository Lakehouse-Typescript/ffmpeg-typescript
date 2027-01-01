# Formats and API

[Project overview](README.md) · [Quick start](README.md#quick-start) · [CLI](README.md#command-line) · [Guide](GUIDE.md)

[Format support](#format-support) · [Library](#library) · [Filters and sources](#filters-and-sources) · [Command arguments in memory](#command-arguments-in-memory) · [References](#references)

## Format support

The conversion engine operates on a selected audio stream, video stream, or both. Inspection reports the streams in a container. Stream copy moves compressed packets while retaining the codec.

| Format | Operations | Details |
| --- | --- | --- |
| WAV | Inspect, decode, encode | Unsigned 8-bit, signed 16/24/32-bit, float 32/64-bit, G.711 A-law and μ-law, RIFF INFO tags |
| AIFF | Inspect, decode, encode | Signed 8/16/24/32-bit PCM, title and artist |
| Raw audio | Inspect, decode, encode | `u8`, `s8`, `s16le`, `s16be`, `s24le`, `s24be`, `s32le`, `s32be`, `f32le`, `f32be`, `f64le`, `f64be`, `alaw`, `mulaw` |
| FLAC | Inspect, decode, encode | Decode through 24 bits including LPC, fixed prediction, Rice coding and stereo decorrelation. Encode 16 or 24 bits with up to eight channels. Vorbis comments and frame CRCs |
| PNG | Inspect, decode, encode | Standard and Adam7-interlaced grayscale, RGB, indexed and alpha input through 16 bits. Gray, RGB and RGBA output at 8 bits per channel |
| JPEG | Inspect, decode, encode | JPEG images and Motion JPEG frames via jpeg-js. Output quality 1–100, default 90 |
| BMP, PPM, PGM | Inspect, decode, encode | Uncompressed 24/32-bit BMP input, 24-bit BMP output, binary P6 and P5 |
| GIF | Inspect, decode, encode | LZW, local and global palettes, interlaced input, transparency, frame disposal, delays, and looping. Exact palettes up to 256 entries, RGB332 quantization for larger palettes |
| Raw video | Inspect, decode, encode | `rgb24`, `bgr24`, `rgba`, `bgra`, `gray`, `yuv420p`, `yuv422p`, `yuv444p` |
| YUV4MPEG2 | Inspect, decode, encode | 8-bit planar YUV and mono, rational rates. Use `yuv4mpegpipe` or the `.y4m` extension |
| AVI | Inspect, decode, encode | Classic RIFF AVI, BGR video, PNG with both MPNG and PNG input tags, Motion JPEG, PCM audio, INFO tags and frame index |
| MP4, MOV | Inspect and remux | Indexed, self-contained audio and video tracks. H.264 to Annex B and AAC to ADTS extraction. Track timing and edit lists retained during remux |
| MP4, MOV | Decode and encode | Constant and variable frame timing for I_PCM H.264 produced by this package, Motion JPEG and PNG. Default H.264 expects even dimensions. Movie audio output is signed 16-bit little-endian PCM |
| MP3, ADTS AAC | Inspect | Frame rates and lengths, channel counts, ID3v2 text fields, MP3 encoder delay and padding |
| Ogg | Inspect | Opus and Vorbis page headers and granule positions |
| Matroska, WebM | Inspect | Segment duration, track types, codec IDs, dimensions, sample rates, channels and title |

## Library

Import functions and types from `ffmpeg-typescript`. Operations are synchronous. Use `Uint8Array` or Node.js `Buffer` input. Encoders return a `Buffer`.

| Operation | API |
| --- | --- |
| Inspect | `probe(bytes, options?)` returns `{ streams, format }`. Use `selectStreams: "a:0"` or `"v:0"` to keep a specific stream in the report |
| Read | `decode(bytes, inputOptions?, selection?)` returns `Media`. Use `{ audio: false }` or `{ video: false }` for a single movie track kind |
| Edit | `transform(media, options)` applies stream selection, time range, filters, output rate and channel conversion, frame limit, shortest duration, and metadata |
| Write | `encode(media, { format, ...options })` writes the selected container. Still formats use the first frame |
| Convert | `transcode(bytesOrMedia, { format, input?, ...options })` combines reading, editing, and writing |
| Copy | `remuxMp4(bytes, { audio, video, metadata })` selects all, zero, or one track of each kind with `true`, `false`, or a zero-based index |
| Extract | `extractTrack(bytes, "h264" \| "adts", index = 0)` selects an elementary stream by its position within that stream kind |

Set the raw input format explicitly. Raw PCM defaults to 44,100 Hz mono. Raw video requires width and height, and defaults to YUV420p at 25 fps.

```ts
import { transcode } from "ffmpeg-typescript";

const silence = new Uint8Array(16000 * 2);
const wav = transcode(silence, {
  input: { format: "s16le", channels: 1, sampleRate: 16000 },
  format: "wav",
  audioCodec: "pcm_s24le",
});
```

Audio uses interleaved `Float64Array` samples with a nominal range of −1 to 1. Integer outputs clip to their representable range. Video uses top-down RGBA8 frames with a numeric frame rate and optional per-frame durations in seconds. Treat shared frame arrays as read-only and copy an array before editing it directly.

GIF, MP4 and MOV use individual frame durations when provided. For example, three frames with `durations: [0.1, 0.25, 0.15]` play for half a second. Movie output rounds frame boundaries to the track clock. GIF uses hundredths of a second. Use `fps` to resample the timeline for fixed-rate output such as AVI or Y4M. For fades, `st` and `d` specify seconds, while `s` and `n` count frames.

For timing checks, multiply `duration_ts` by `time_base` to get seconds. GIF uses `1/100`, MP4 and MOV use the media track clock, and AVI, Y4M and raw video use one frame per tick. A GIF delay of zero plays for 10 ticks. For variable-rate video, `probe` reports the average rate in both `avg_frame_rate` and `r_frame_rate`. Native ffprobe estimates `r_frame_rate` separately. Use the decoded `durations` array for exact frame boundaries in supported video codecs.

The engine keeps inputs, decoded data, working buffers, and results in memory. Plan for four bytes per pixel per frame and eight bytes per audio sample per channel, plus temporary copies. Per-stream limits include 100,000 frames, 512 MiB of decoded RGBA data, and 67,108,864 interleaved audio samples. Short clips and bounded jobs work best. Use a worker thread for CPU-intensive jobs in a server.

## Filters and sources

Filter chains use comma-separated operations with numeric positional or named arguments. For example, `scale=320:-2:flags=neighbor,hflip,fps=12` preserves aspect ratio, rounds the height to a multiple of two, mirrors horizontally, and emits 12 frames per second. Durations accept seconds, `ms`, `us`, and clock times such as `00:00:01.500` in CLI time options. Library time ranges use seconds.

| Task | Functions and filter names |
| --- | --- |
| Generate | `sine`, `color`, `testSource`, and `lavfi` with `sine`, `anullsrc`, `color`, `nullsrc`, or `testsrc`. Sources default to one second. The test pattern uses color bars, a moving marker, and a grayscale ramp |
| Measure | `duration`, `audioDuration`, `videoDuration`, `audioStats` for peak and RMS values in linear units and dB |
| Audio | `filterAudio` accepts `volume`, `atrim`, `areverse`, `afade`, `adelay`, `apad`, `aresample`, `asetrate`, `lowpass`, `highpass`, `anull` |
| Sample conversion | `resample` uses a windowed sinc low-pass filter. `remix` averages channels to mono or expands a mono source. `trimAudio` uses sample boundaries |
| Video | `filterVideo` accepts `scale`, `crop`, `pad`, `hflip`, `vflip`, `transpose`, `fps`, `trim`, `reverse`, `format`, `negate`, `eq`, `hue=s=…`, `fade`, `null` |
| Frame conversion | `scale` offers bilinear and nearest-neighbor interpolation. `fps` samples the timeline. `trimVideo` selects frames by their start timestamps |
| Combine | `concatAudio`, `mixAudio`, `concatVideo`, `overlay`. The command interface accepts a single `-filter_complex` operation, `amix`, `concat`, or `overlay`, with inputs in file order |

## Command arguments in memory

The two command functions take arrays of arguments and a map of input names to bytes. Use the key `"-"` for a pipe. Output files stay in memory.

```ts
import { ffmpeg, ffprobe } from "ffmpeg-typescript";

const files = ffmpeg([
  "-f", "lavfi", "-i", "testsrc=s=64x48:r=4:d=1",
  "-vf", "hflip", "frame-%02d.png",
]);
const report = ffprobe([
  "-show_entries", "stream=width,height", "-of", "json", "frame-01.png",
], files);
console.log(report);
```

Options apply to the next input or output. Put input options before `-i`. For transcoding, select at most one audio and one video stream with `-map 0:a` and `-map 1:v`. Outputs infer the format from the extension. Use `-f` for pipes. Numbered images support `%d` and zero-padded patterns such as `%04d`.

The probe CLI supports `-show_streams`, `-show_format`, `-show_entries`, and `-select_streams`. Writers include `json`, `default`, `compact`, and `csv`. The default report includes streams and format. For scripting, use `-of json` or `-of default=nw=1:nk=1` for one value per line.

## References

The [FFmpeg command reference](https://ffmpeg.org/ffmpeg.html), [ffprobe manual](https://ffmpeg.org/ffprobe.html), [FLAC specification](https://www.rfc-editor.org/rfc/rfc9639.html), [PNG specification](https://www.w3.org/TR/png-3/), [GIF89a specification](https://www.w3.org/Graphics/GIF/spec-gif89a.txt), [AVI file reference](https://learn.microsoft.com/en-us/windows/win32/directshow/avi-riff-file-reference), [H.264 recommendation](https://www.itu.int/rec/T-REC-H.264), and [Matroska elements](https://www.matroska.org/technical/elements.html) describe the formats and conventions used here.
