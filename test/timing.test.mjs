import assert from "node:assert/strict";
import { test } from "node:test";
import { backgroundGif } from "./background-gif.mjs";
import {
  color,
  concatVideo,
  decode,
  encode,
  filterVideo,
  fps,
  probe,
  remuxMp4,
  sine,
  testSource,
  transcode,
  videoDuration,
} from "ffmpeg-typescript";

const video = {
  ...testSource({ width: 16, height: 16, frameRate: 5 }),
  durations: [0.1, 0.3, 0.5, 0.7, 0.1],
};

for (const format of ["mp4", "mov"]) {
  test(
    format + " preserves uneven frame delays, audio sync and average rate",
    () => {
      const audio = sine({ sampleRate: 8000, duration: 1.7 });
      for (const videoCodec of ["h264", "png", "mjpeg"]) {
        const bytes = encode({ audio, video }, { format, videoCodec });
        const info = probe(bytes);
        assert.equal(info.format.duration, "1.700000");
        assert.equal(info.streams[0].duration, info.streams[1].duration);
        assert.equal(info.streams[0].avg_frame_rate, "50/17");
        assert.equal(info.streams[0].duration_ts, 1700);
        assert.equal(info.streams[0].time_base, "1/1000");
        const clip = decode(remuxMp4(bytes, { audio: false })).video;
        assert.deepEqual(clip.durations, video.durations);
        assert.equal(clip.frameRate, 50 / 17);
        assert.equal(videoDuration(clip), videoDuration(video));
        if (videoCodec === "png") {
          const gif = transcode(bytes, { format: "gif" });
          assert.deepEqual(decode(gif).video.durations, video.durations);
        }
      }
    },
  );
}

test("mixed frame rates compress into timing runs and retain exact boundaries", () => {
  const input = concatVideo(
    [24, 30000 / 1001].map((frameRate) =>
      color({ width: 2, height: 2, frameRate, duration: 0.5 }),
    ),
  );
  const bytes = encode({ video: input }, { format: "mov", videoCodec: "png" });
  assert.equal(bytes.readUInt32BE(bytes.indexOf("stts") + 8), 2);
  assert.deepEqual(decode(bytes).video.durations, input.durations);
  const output = transcode(bytes, { format: "mp4", frameRate: 10 });
  assert.equal(decode(output).video.durations, undefined);
  assert.equal(probe(output).streams[0].nb_frames, "10");
});

test("movie boundaries round cumulatively and reject unrepresentable delays", () => {
  const clip = color({ width: 2, height: 2, frameRate: 300 });
  clip.durations = clip.frames.map((_, i) => (i % 2 ? 1 / 23 : 1 / 29));
  const output = encode({ video: clip }, { format: "mp4", videoCodec: "png" });
  assert.ok(
    Math.abs(videoDuration(decode(output).video) - videoDuration(clip)) <= 5e-7,
  );
  clip.durations[0] = 1e-8;
  assert.throws(() => encode({ video: clip }, { format: "mov" }), /duration/);
});

test("decode checks time-to-sample runs against the indexed frame count", () => {
  const bytes = encode({ video }, { format: "mp4" });
  for (const [offset, value] of [
    [8, 0xffffffff],
    [12, 0],
    [12, 2],
    [16, 0],
  ]) {
    const invalid = Buffer.from(bytes);
    invalid.writeUInt32BE(value, invalid.indexOf("stts") + offset);
    assert.throws(() => decode(invalid), { code: "INVALID_DATA" });
  }
});

test("fps rounds half ticks forward for constant and variable source rates", () => {
  const v = color({ width: 1, height: 1, frameRate: 8 });
  v.frames.forEach((frame, i) => (frame[0] = i + 1));
  const values = (clip) => clip.frames.map((frame) => frame[0]);
  assert.deepEqual(values(fps(v, 4)), [1, 3, 5, 7]);
  assert.deepEqual(values(filterVideo(v, "fps=2")), [2, 6]);
  v.durations = [0.1, 0.05, 0.15, 0.2, 0.2, 0.1, 0.1, 0.1];
  assert.deepEqual(values(fps(v, 5)), [1, 3, 4, 5, 7]);
});

test("fractional frame durations stay aligned at the in-memory frame limit", () => {
  const clip = color({ width: 1, height: 1, frameRate: 2 });
  const [even, odd] = clip.frames;
  clip.frameRate = 30000 / 1001;
  clip.frames = Array.from({ length: 100000 }, (_, i) => (i % 2 ? odd : even));
  clip.durations = clip.frames.map(() => 1 / clip.frameRate);
  const converted = fps(clip, clip.frameRate / 2);
  assert.equal(converted.frames.length, 50000);
  assert.ok(converted.frames.every((frame) => frame === even));
  assert.ok(Math.abs(videoDuration(clip) - videoDuration(converted)) < 1e-9);
});

test("GIF centisecond rounding keeps the same cadence across seconds", () => {
  const clip = color({ width: 1, height: 1, frameRate: 24, duration: 5 });
  const gif = decode(encode({ video: clip }, { format: "gif" })).video;
  const tick = (i) => Math.round((i * 100) / 24);
  assert.deepEqual(
    gif.durations,
    clip.frames.map((_, i) => (tick(i + 1) - tick(i)) / 100),
  );
});

test("GIF fills the screen and restores just the disposed rectangle", () => {
  const red = [255, 0, 0, 255],
    green = [0, 255, 0, 255],
    clear = [0, 0, 0, 0];
  const v = decode(backgroundGif).video;
  assert.deepEqual(
    v.frames.map((f) => [...f]),
    [
      [...red, ...green],
      [...red, ...red],
      [...red, ...green],
      [...clear, ...red],
    ],
  );
  assert.deepEqual(v.durations, [0.03, 0.07, 0.13, 0.05]);
  const clock = probe(backgroundGif).streams[0];
  assert.equal(clock.time_base, "1/100");
  assert.equal(clock.duration_ts, 28);
  assert.equal(clock.duration, "0.280000");
  assert.equal(clock.nb_frames, "4");
});

test("fractional source clocks survive probe and export", () => {
  for (const [n, d] of [
    [50, 3],
    [300, 17],
    [24000, 1001],
    [2997, 100],
  ]) {
    const clip = color({
      width: 2,
      height: 2,
      frameRate: n / d,
      duration: 0.2,
    });
    for (const format of ["rawvideo", "yuv4mpegpipe", "avi", "mp4", "mov"]) {
      const bytes = encode({ video: clip }, { format });
      const options =
        format === "rawvideo"
          ? { format, width: 2, height: 2, frameRate: n / d }
          : {};
      const info = probe(bytes, options);
      const stream = info.streams[0];
      assert.equal(
        info.format.duration,
        videoDuration(clip).toFixed(6),
        format,
      );
      const movie = format === "mp4" || format === "mov";
      assert.equal(stream.avg_frame_rate, n + "/" + d, format);
      assert.equal(stream.time_base, (movie ? 1 : d) + "/" + n, format);
      assert.equal(
        stream.duration_ts,
        clip.frames.length * (movie ? d : 1),
        format,
      );
    }
  }
});

test("fade uses presentation times for seconds and frame indices for counts", () => {
  const clip = color({ width: 1, height: 1, frameRate: 5, color: "c8c8c8" });
  clip.durations = video.durations;
  const values = (args) =>
    filterVideo(clip, "fade=" + args).frames.map((f) => f[0]);
  assert.deepEqual(values("in:st=0.1:d=1"), [0, 0, 60, 160, 200]);
  assert.deepEqual(values("in:s=2:d=1"), [0, 0, 0, 100, 200]);
  assert.deepEqual(values("out:st=0.4:n=2"), [200, 200, 200, 100, 0]);
  assert.deepEqual(values("in:0:2"), [0, 100, 200, 200, 200]);
  assert.deepEqual(values("in:0:2:d=1"), [0, 20, 80, 180, 200]);
});
