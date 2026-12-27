import { test } from "node:test";
import assert from "node:assert/strict";
import {
  color,
  decode,
  encode,
  extractTrack,
  filterVideo,
  overlay,
  pixelFormats,
  probe,
  scale,
  sine,
  testSource,
  transcode,
  videoDuration,
  concatVideo,
  fps,
  fromImageData,
  toImageData,
} from "ffmpeg-typescript";

const video = testSource({ width: 34, height: 18, frameRate: 5, duration: 1 });
const audio = sine({ sampleRate: 8000, duration: 1, channels: 2 });
const metadata = { title: "Round trip", artist: "Media lab" };
const av = { video, audio, metadata };
const raw = (v, fmt = "rgba") =>
  encode({ video: v }, { format: "rawvideo", pixelFormat: fmt });
test("image data transfers preserve RGBA frames, offsets and ownership", () => {
  const bytes = Uint8ClampedArray.of(9, 1, 2, 3, 0, 4, 5, 6, 128, 9);
  const a = { width: 2, height: 1, data: bytes.subarray(1, -1) };
  const b = { ...a, data: Buffer.from(a.data).reverse() };
  assert.deepEqual(toImageData(fromImageData(a)), a);
  const v = fromImageData([a, b], 10);
  assert.equal(videoDuration(v), 0.2);
  bytes.fill(0);
  b.data.fill(0);
  assert.deepEqual([...raw(v)], [1, 2, 3, 0, 4, 5, 6, 128, 128, 6, 5, 4, 0, 3, 2, 1]);
  const copy = toImageData(v, 1);
  copy.data.fill(0);
  assert.equal(v.frames[1][0], 128);
  assert.throws(() => toImageData(v, 2));
  assert.throws(() => fromImageData([]));
  assert.throws(() => fromImageData([a, { ...a, width: 1, height: 2 }]));
  assert.throws(() => fromImageData({ ...a, data: bytes }));
  assert.throws(() => fromImageData(a, 0));
});
for (const format of ["png", "ppm", "bmp", "pgm", "jpeg"])
  test(format + " still image round trip", () => {
    const b = encode(av, { format }),
      v = decode(b).video;
    const stream = probe(b).streams[0];
    assert.equal(stream.width, 34);
    assert.equal(stream.height, 18);
    assert.equal(v.frames.length, 1);
    const input = video.frames[0];
    if (format === "jpeg") {
      const error =
        v.frames[0].reduce((sum, x, i) => sum + Math.abs(x - input[i]), 0) /
        input.length;
      assert.ok(error < 15);
    } else if (format === "pgm")
      assert.deepEqual(
        raw(v, "gray"),
        raw({ ...video, frames: [input] }, "gray"),
      );
    else assert.deepEqual(raw(v), input);
  });
test("PNG alpha, CRC, truncation and signature validation", () => {
  const v = color({ width: 3, height: 2, color: "0x3388aa@0.5", frameRate: 1 });
  const png = encode({ video: v }, { format: "png" });
  assert.deepEqual(raw(decode(png).video), v.frames[0]);
  assert.equal(probe(png).streams[0].pix_fmt, "rgba");
  assert.throws(() => decode(png.subarray(0, -4)), /Incomplete/);
  png[30] ^= 1;
  assert.throws(() => decode(png), /CRC/);
  assert.throws(() => decode(Buffer.alloc(0)), /Unknown input/);
});
for (const pixelFormat of pixelFormats)
  test("packed and planar " + pixelFormat, () => {
    const v = color({ color: "white", width: 13, height: 9, frameRate: 3 });
    const b = raw(v, pixelFormat);
    const options = {
      format: "rawvideo",
      pixelFormat,
      width: v.width,
      height: v.height,
      frameRate: 3,
    };
    const decoded = decode(b, options).video;
    assert.deepEqual(raw(decoded), raw(v));
    assert.throws(() => decode(b.subarray(0, -1), options));
    if (pixelFormat.startsWith("yuv") || pixelFormat === "gray") {
      const y4m = encode({ video: v }, { format: "yuv4mpegpipe", pixelFormat });
      assert.equal(probe(y4m).streams[0].pix_fmt, pixelFormat);
      assert.deepEqual(raw(decode(y4m).video), raw(v));
    }
  });
test("GIF variable delays, LZW dictionary growth, transparency and disposal", () => {
  const width = 137,
    height = 109;
  let seed = 42;
  const frames = Array.from({ length: 3 }, () =>
    Buffer.from(
      Array.from({ length: width * height * 4 }, (_, i) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return i % 4 === 3 ? 255 : (seed >>> 30) * 85;
      }),
    ),
  );
  frames[1].fill(0, 0, 40);
  const v = {
    width,
    height,
    frameRate: 10,
    frames,
    durations: [0.05, 0.1, 0.15],
  };
  const b = encode({ video: v }, { format: "gif", loop: 2 });
  const decoded = decode(b).video;
  assert.deepEqual(decoded.durations, v.durations);
  assert.deepEqual(raw(decoded), raw(v));
  assert.equal(fps(decoded, 20).frames.length, 6);
  assert.throws(() => decode(b.subarray(0, -4)), /Truncated/);
});
for (const format of ["avi", "mp4", "mov"])
  for (const videoCodec of [
    "png",
    "mjpeg",
    format === "avi" ? "rawvideo" : "h264",
  ]) {
    test(format + " " + videoCodec + " with stereo and tags", () => {
      const b = encode(av, { format, videoCodec }),
        m = decode(b);
      const info = probe(b);
      assert.equal(info.format.nb_streams, 2);
      assert.equal(info.streams[0].codec_name, videoCodec);
      assert.equal(info.streams[1].codec_name, "pcm_s16le");
      assert.equal(info.streams[0].nb_frames, "5");
      assert.equal(info.format.duration, "1.000000");
      assert.deepEqual(m.metadata, metadata);
      assert.equal(m.video.frames.length, 5);
      assert.deepEqual(
        encode(m, { format: "s16le" }),
        encode(av, { format: "s16le" }),
      );
      if (videoCodec === "rawvideo" || videoCodec === "png")
        assert.deepEqual(raw(m.video), raw(video));
      if (videoCodec === "h264") {
        assert.deepEqual(
          [...extractTrack(b, "h264").subarray(0, 5)],
          [0, 0, 0, 1, 103],
        );
        assert.throws(() => extractTrack(b, "adts"), /AAC/);
        assert.equal(m.video.width, 34);
      }
      assert.equal(probe(b, { selectStreams: "a:0" }).streams[0].index, 1);
      assert.throws(() => decode(b.subarray(0, b.length / 2)));
    });
  }
test("slicing, frame rate, geometry and alpha compositing", () => {
  const v = {
    width: 3,
    height: 2,
    frameRate: 1,
    frames: [
      Uint8Array.from([1, 2, 3, 4, 5, 6].flatMap((n) => [n, 0, 0, 255])),
    ],
  };
  const reds = (filters) =>
    [...filterVideo(v, filters).frames[0]].filter((_, i) => i % 4 === 0);
  assert.deepEqual(reds("hflip"), [3, 2, 1, 6, 5, 4]);
  assert.deepEqual(reds("vflip"), [4, 5, 6, 1, 2, 3]);
  assert.deepEqual(reds("transpose=clock"), [4, 1, 5, 2, 6, 3]);
  assert.deepEqual(
    reds("crop=2:2:1:0,pad=3:2:0:0:red"),
    [2, 3, 255, 5, 6, 255],
  );
  assert.deepEqual(reds("scale=6:2:flags=neighbor,crop=4:1:1:0"), [1, 2, 2, 3]);
  const fg = color({ width: 1, height: 1, color: "blue@0.5", frameRate: 1 });
  assert.deepEqual(
    [...overlay(v, fg, 2, 0).frames[0].subarray(8, 12)],
    [1, 0, 128, 255],
  );
  assert.equal(videoDuration(concatVideo([v, v])), 2);
  const scaled = scale(video, 68, -2);
  assert.equal(scaled.height, 36);
  assert.equal(
    filterVideo(video, "trim=start_frame=1:end_frame=3,reverse").frames[0],
    video.frames[2],
  );
  assert.equal(filterVideo(video, "fps=10").frames.length, 10);
  assert.equal(video.frames[0][0], 255);
});
test("overlay samples variable frame midpoints and holds the last foreground", () => {
  const base = color({ width: 1, height: 1, frameRate: 4 });
  base.durations = [0.1, 0.1, 0.6, 0.2];
  const top = color({ width: 1, height: 1, frameRate: 5, duration: 0.6 });
  top.frames.forEach((frame, i) => (frame[0] = i + 1));
  const result = overlay(base, top);
  assert.deepEqual(
    result.frames.map((f) => f[0]),
    [1, 1, 3, 3],
  );
  assert.deepEqual(result.durations, base.durations);
  assert.equal(base.frames[0][0], 0);
});
test("short overlays sample long foregrounds directly", () => {
  const base = color({ width: 1, height: 1, frameRate: 1000, duration: 0.01 });
  const top = color({
    width: 1,
    height: 1,
    frameRate: 1,
    duration: 120,
    color: "red",
  });
  const result = overlay(base, top);
  assert.equal(result.frames.length, 10);
  assert.ok(result.frames.every((frame) => frame[0] === 255));
});
test("mixed stream selection and output settings", () => {
  const mp4 = encode(av, { format: "mp4" });
  const wav = transcode(mp4, {
    format: "wav",
    sampleRate: 16000,
    start: 0.2,
    duration: 0.4,
  });
  assert.equal(decode(wav).audio.samples.length, 12800);
  const gif = transcode(mp4, {
    format: "gif",
    videoFilter: "hflip,scale=16:-2,fps=10",
    frames: 3,
  });
  const v = decode(gif).video;
  assert.equal(v.frames.length, 3);
  assert.equal(v.width, 16);
  assert.throws(
    () => transcode(mp4, { format: "wav", audio: false }),
    /No matching|Missing requested/,
  );
  assert.throws(() => filterVideo(video, "crop=99:99"), /Crop/);
  assert.throws(() => scale(video, 32768, 32768), /limit/);
  assert.throws(
    () => encode({ video: color({ width: 13 }) }, { format: "mp4" }),
    /even/,
  );
});

test("raw stream metadata counts frames without allocating decoded pixels", () => {
  const b = Buffer.alloc(100001);
  const options = {
    format: "rawvideo",
    pixelFormat: "gray",
    width: 1,
    height: 1,
    frameRate: 30000 / 1001,
  };
  const stream = probe(b, options).streams[0];
  assert.equal(stream.nb_frames, "100001");
  assert.equal(stream.avg_frame_rate, "30000/1001");
  assert.equal(stream.duration_ts, 100001);
});
