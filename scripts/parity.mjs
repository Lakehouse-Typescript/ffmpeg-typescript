import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backgroundGif } from "../test/background-gif.mjs";
import {
  encode,
  decode,
  probe,
  extractTrack,
  remuxMp4,
  transcode,
  filterVideo,
  filterAudio,
  color,
  sine,
  testSource,
} from "ffmpeg-typescript";

const dir = mkdtempSync(join(tmpdir(), "ffmpeg-typescript-reference-"));
const run = (bin, args, input) =>
  execFileSync(bin, args, { input, cwd: dir, maxBuffer: 32 * 1024 * 1024 });
const ff = (args, input) =>
  run("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], input);
const get = (name) => readFileSync(join(dir, name));
const put = (name, data) => writeFileSync(join(dir, name), data);
let checks = 0;
function same(a, b, label) {
  assert.ok(
    a.equals(b),
    label +
      ": first difference at byte " +
      a.findIndex((x, i) => b[i] !== x) +
      ", lengths " +
      a.length +
      " and " +
      b.length,
  );
  checks++;
}
function compareProbe(path, tolerance = 0.00001) {
  const expected = JSON.parse(
    run("ffprobe", [
      "-v",
      "error",
      "-of",
      "json",
      "-show_streams",
      "-show_format",
      path,
    ]),
  );
  const actual = probe(get(path), { filename: path });
  assert.equal(actual.format.nb_streams, expected.format.nb_streams, path);
  assert.equal(actual.format.format_name, expected.format.format_name, path);
  for (const [i, s] of expected.streams.entries()) {
    for (const key of [
      "codec_name",
      "codec_type",
      "channels",
      "sample_rate",
      "width",
      "height",
    ]) {
      assert.equal(actual.streams[i][key], s[key], path + " " + key);
    }
    if (s.codec_type === "video" && /\.(gif|avi|mp4|mov|y4m)$/.test(path)) {
      for (const key of ["time_base", "duration_ts"]) {
        assert.equal(actual.streams[i][key], s[key], path + " " + key);
      }
    }
  }
  if (expected.format.duration !== undefined) {
    assert.ok(
      Math.abs(+actual.format.duration - Number(expected.format.duration)) <=
        tolerance,
      path +
        " duration " +
        actual.format.duration +
        " vs " +
        expected.format.duration,
    );
  }
  checks++;
}
try {
  console.log(run("ffmpeg", ["-version"]).toString().split("\n")[0]);
  const audio = sine({
    frequency: 311,
    sampleRate: 44100,
    channels: 2,
    duration: 0.35,
  });
  const video = testSource({
    width: 82,
    height: 46,
    frameRate: 10,
    duration: 0.5,
  });
  for (const [format, codecs] of Object.entries({
    wav: ["u8", "s16le", "s24le", "s32le", "f32le", "f64le", "alaw", "mulaw"],
    aiff: ["s8", "s16be", "s24be", "s32be"],
  })) {
    for (const codec of codecs) {
      const name = "audio." + format;
      const data = encode(
        { audio, metadata: { title: "Reference" } },
        { format, audioCodec: "pcm_" + codec },
      );
      put(name, data);
      compareProbe(name);
      same(
        ff(["-i", name, "-f", "f64le", "-"]),
        transcode(data, { format: "f64le" }),
        format + " " + codec,
      );
    }
  }
  for (const bitDepth of [16, 24]) {
    const raw = "s" + bitDepth + "le";
    const original = encode({ audio }, { format: raw });
    put("out.flac", encode({ audio }, { format: "flac", bitDepth }));
    compareProbe("out.flac");
    same(ff(["-i", "out.flac", "-f", raw, "-"]), original, "FLAC to FFmpeg");
    ff(
      [
        "-f",
        raw,
        "-ar",
        "44100",
        "-ac",
        "2",
        "-i",
        "-",
        "-compression_level",
        "8",
        "ref.flac",
      ],
      original,
    );
    same(
      transcode(get("ref.flac"), { format: raw }),
      original,
      "FLAC from FFmpeg",
    );
  }
  console.log("PCM, G.711, WAVE, AIFF and FLAC checked");
  const raw = encode({ video }, { format: "rawvideo", pixelFormat: "rgba" });
  const rawInput = [
    "-f",
    "rawvideo",
    "-video_size",
    "82x46",
    "-pix_fmt",
    "rgba",
    "-framerate",
    "10",
    "-i",
    "-",
  ];
  const adam7 = ff(
    [
      ...rawInput,
      "-frames:v",
      "1",
      "-flags",
      "+ildct",
      "-pred",
      "mixed",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
      "-",
    ],
    raw,
  );
  assert.equal(adam7[28], 1);
  same(
    Buffer.from(decode(adam7).video.frames[0]),
    Buffer.from(video.frames[0]),
    "Adam7 PNG from FFmpeg",
  );
  for (const fmt of ["png", "bmp", "ppm", "pgm", "jpeg", "gif"]) {
    const name = "frame." + fmt,
      data = encode({ video }, { format: fmt });
    put(name, data);
    compareProbe(name);
    const ref = ff(["-i", name, "-pix_fmt", "rgba", "-f", "rawvideo", "-"]);
    if (fmt !== "jpeg")
      same(
        ref,
        transcode(data, { format: "rawvideo", pixelFormat: "rgba" }),
        fmt + " from TypeScript",
      );
    else assert.equal(ref.length, 82 * 46 * 4);
    if (fmt !== "gif")
      ff([...rawInput, "-frames:v", "1", "-update", "1", "ref." + fmt], raw);
    else ff([...rawInput, "ref.gif"], raw);
    const frames = decode(get("ref." + fmt)).video;
    assert.equal(frames.frames.length, fmt === "gif" ? 5 : 1);
    if (["png", "ppm", "bmp"].includes(fmt))
      same(
        Buffer.from(frames.frames[0]),
        Buffer.from(video.frames[0]),
        fmt + " from FFmpeg",
      );
  }
  const transparent = Buffer.from(video.frames[1]);
  transparent[3] = 0;
  transparent[7] = 127;
  const frames = [video.frames[0], transparent, transparent, video.frames[0]];
  for (const format of ["mov", "mp4", "avi"]) {
    const name = "alpha." + format;
    const clip = encode(
      { video: { ...video, frames } },
      { format, videoCodec: "png" },
    );
    put(name, clip);
    const reference = JSON.parse(
      run("ffprobe", [
        "-v",
        "error",
        "-of",
        "json",
        "-show_entries",
        "stream=pix_fmt",
        name,
      ]),
    );
    assert.equal(reference.streams[0].pix_fmt, "rgba");
    assert.equal(probe(clip).streams[0].pix_fmt, reference.streams[0].pix_fmt);
    same(
      ff(["-i", name, "-pix_fmt", "rgba", "-f", "rawvideo", "-"]),
      Buffer.concat(frames),
      name + " PNG track",
    );
    ff(
      [...rawInput, "-c:v", "png", "-pix_fmt", "rgba", name],
      Buffer.concat(frames),
    );
    const native = get(name);
    assert.equal(probe(native).streams[0].pix_fmt, "rgba");
    same(
      Buffer.concat(decode(native).video.frames),
      Buffer.concat(frames),
      name + " from FFmpeg",
    );
  }
  for (const [format, videoCodec] of [
    ["mp4", "h264"],
    ["mov", "h264"],
    ["avi", "png"],
    ["avi", "mjpeg"],
    ["avi", "rawvideo"],
    ["yuv4mpegpipe", undefined],
  ]) {
    const name = "out." + (format === "yuv4mpegpipe" ? "y4m" : format),
      data = encode({ audio, video }, { format, videoCodec });
    put(name, data);
    compareProbe(name);
    const yuv = videoCodec === "h264" || !videoCodec;
    const ref = ff([
      "-i",
      name,
      "-pix_fmt",
      yuv ? "yuv420p" : "rgba",
      "-f",
      "rawvideo",
      "-",
    ]);
    if (videoCodec !== "mjpeg")
      same(
        ref,
        yuv
          ? encode({ video }, { format: "rawvideo", pixelFormat: "yuv420p" })
          : raw,
        name + " video",
      );
    if (videoCodec)
      same(
        ff(["-i", name, "-f", "s16le", "-"]),
        encode({ audio }, { format: "s16le" }),
        name + " audio",
      );
  }
  ff(
    [...rawInput, "-c:v", "rawvideo", "-pix_fmt", "bgr24", "reference.avi"],
    raw,
  );
  same(
    transcode(get("reference.avi"), {
      format: "rawvideo",
      pixelFormat: "rgba",
    }),
    raw,
    "FFmpeg AVI",
  );
  console.log("Image formats, GIF, Y4M, AVI, MOV and MP4 checked");
  put("background.gif", backgroundGif);
  compareProbe("background.gif");
  same(
    ff([
      "-trans_color",
      "0",
      "-i",
      "background.gif",
      "-fps_mode",
      "passthrough",
      "-enc_time_base",
      "1/100",
      "-pix_fmt",
      "rgba",
      "-f",
      "rawvideo",
      "-",
    ]),
    transcode(backgroundGif, { format: "rawvideo", pixelFormat: "rgba" }),
    "GIF background and transparent disposal",
  );
  for (const [extension, codec] of [
    ["avi", "rawvideo"],
    ["y4m", "wrapped_avframe"],
    ["mov", "png"],
    ["mp4", "mjpeg"],
    ["mp4", "png"],
  ]) {
    const name = "clock-" + codec + "." + extension;
    ff([
      "-f",
      "lavfi",
      "-i",
      "color=blue:s=16x16:r=300/17",
      "-frames:v",
      "5",
      "-c:v",
      codec,
      ...(extension === "avi" ? ["-pix_fmt", "bgr24"] : []),
      name,
    ]);
    compareProbe(name);
    if (extension === "mov" || extension === "mp4") {
      const original = get(name);
      const copied = remuxMp4(original);
      assert.equal(decode(copied).video.frames.length, 5);
      assert.equal(
        probe(copied).format.duration,
        probe(original).format.duration,
      );
      assert.equal(
        probe(copied).streams[0].duration_ts,
        probe(original).streams[0].duration_ts,
      );
    }
  }
  const durations = [0.1, 0.3, 0.5, 0.7, 0.1];
  ff(
    [
      ...rawInput,
      "-vf",
      "setpts=N*N",
      "-fps_mode",
      "vfr",
      "-c:v",
      "png",
      "timed.mov",
    ],
    raw,
  );
  assert.deepEqual(decode(get("timed.mov")).video.durations, durations);
  checks++;
  const clip = {
    ...color({ width: 16, height: 16, frameRate: 5, color: "c8c8c8" }),
    durations,
  };
  for (const format of ["mp4", "mov"]) {
    const path = "timed-out." + format;
    put(
      path,
      encode(
        { video: clip },
        { format, videoCodec: format === "mp4" ? "h264" : "png" },
      ),
    );
    const reference = JSON.parse(
      run("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=avg_frame_rate,time_base,duration_ts:packet=duration_time",
        "-of",
        "json",
        path,
      ]),
    );
    assert.deepEqual(
      reference.packets.map((p) => +p.duration_time),
      durations,
    );
    const stream = probe(get(path)).streams[0];
    for (const key of ["avg_frame_rate", "time_base", "duration_ts"])
      assert.equal(stream[key], reference.streams[0][key]);
    checks++;
  }
  const fade = "fade=t=in:st=0.1:d=1";
  same(
    ff([
      "-i",
      "timed-out.mov",
      "-vf",
      fade,
      "-fps_mode",
      "passthrough",
      "-pix_fmt",
      "rgba",
      "-f",
      "rawvideo",
      "-",
    ]),
    encode(
      { video: filterVideo(clip, fade) },
      { format: "rawvideo", pixelFormat: "rgba" },
    ),
    "Variable-rate fade",
  );
  for (const graph of [
    "hflip",
    "vflip",
    "transpose=clock",
    "crop=40:20:2:4,hflip,transpose=2",
    "reverse",
    "scale=164:92:flags=neighbor",
    "fps=5",
  ]) {
    const ref = ff(
      [...rawInput, "-vf", graph, "-pix_fmt", "rgba", "-f", "rawvideo", "-"],
      raw,
    );
    same(
      ref,
      encode(
        { video: filterVideo(video, graph) },
        { format: "rawvideo", pixelFormat: "rgba" },
      ),
      graph,
    );
  }
  const pcm = encode({ audio }, { format: "s16le" });
  for (const graph of [
    "areverse",
    "atrim=start_sample=10:end_sample=200",
    "adelay=1S|3S",
    "apad=pad_len=123",
  ]) {
    const ref = ff(
      [
        "-f",
        "s16le",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-i",
        "-",
        "-af",
        graph,
        "-f",
        "s16le",
        "-",
      ],
      pcm,
    );
    same(
      ref,
      encode({ audio: filterAudio(audio, graph) }, { format: "s16le" }),
      graph,
    );
  }
  console.log("Audio and video filter comparisons passed");
  const silence = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=0.25"];
  for (const ext of ["mp3", "ogg", "opus", "aac"]) {
    ff([...silence, "ref." + ext]);
    compareProbe("ref." + ext, ext === "aac" ? 0.002 : 0.00001);
  }
  const source = [
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=64x48:r=12:d=0.25",
    ...silence,
  ];
  ff([
    ...source,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "ref.mp4",
  ]);
  compareProbe("ref.mp4");
  const mp4 = get("ref.mp4");
  for (const [fmt, ext, rawFmt] of [
    ["h264", "h264", "rawvideo"],
    ["adts", "aac", "s16le"],
  ]) {
    const name = "copy." + ext;
    put(name, extractTrack(mp4, fmt));
    ff(["-i", "ref.mp4", "-c", "copy", "ref-copy." + ext]);
    same(
      ff(["-i", name, "-f", rawFmt, "-"]),
      ff(["-i", "ref-copy." + ext, "-f", rawFmt, "-"]),
      fmt + " extraction",
    );
  }
  for (const [type, name, fmt] of [
    ["audio", "remux.m4a", "s16le"],
    ["video", "silent.mp4", "rawvideo"],
  ]) {
    put(
      name,
      remuxMp4(mp4, { audio: type === "audio", video: type === "video" }),
    );
    compareProbe(name);
    same(
      ff(["-i", name, "-f", fmt, "-"]),
      ff(["-i", "ref.mp4", "-f", fmt, "-"]),
      type + " remux",
    );
  }
  ff([...source, "-c:v", "libvpx-vp9", "-c:a", "libopus", "ref.webm"]);
  compareProbe("ref.webm");
  console.log("Compressed probes and H.264/AAC stream copy checked");
  console.log(checks + " reference comparisons passed");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
