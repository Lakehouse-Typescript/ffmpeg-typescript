import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  linkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  ffmpeg,
  ffprobe,
  decode,
  probe,
  seconds,
  rate,
  MediaError,
} from "ffmpeg-typescript";
const source = ["-f", "lavfi", "-i", "testsrc=s=24x16:r=8:d=1"];
const tone = ["-f", "lavfi", "-i", "sine=f=250:r=8000:d=1"];
const files = ffmpeg([
  ...tone,
  ...source,
  "-map",
  "1:v",
  "-map",
  "0:a",
  "-metadata",
  "title=First",
  "clip.mp4",
]);
const clip = files["clip.mp4"];

test("input and output options have independent scope", () => {
  const outputs = ffmpeg(
    [
      "-ss",
      "250ms",
      "-t",
      "0.5",
      "-i",
      "clip.mp4",
      "-ar",
      "16000",
      "-ac",
      "2",
      "-af",
      "volume=0.5",
      "audio.wav",
      "-vf",
      "scale=12:-2",
      "-frames:v",
      "2",
      "video.gif",
    ],
    files,
  );
  const a = decode(outputs["audio.wav"]).audio,
    v = decode(outputs["video.gif"]).video;
  assert.equal(v.width, 12);
  assert.equal(v.frames.length, 2);
  assert.equal(a.channels, 2);
  assert.equal(a.samples.length, 16000);
  assert.equal(a.sampleRate, 16000);
  assert.equal(probe(outputs["audio.wav"]).format.tags.title, "First");
});
test("probe writers and section selection", () => {
  const run = (...opts) => ffprobe(["-v", "error", ...opts, "clip.mp4"], files);
  assert.equal(
    run(
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=sample_rate",
      "-of",
      "default=nw=1:nk=1",
    ),
    "8000\n",
  );
  assert.equal(
    run(
      "-select_streams",
      "v",
      "-show_entries",
      "stream=width,height,nb_frames",
      "-of",
      "csv=p=0",
    ),
    "24,16,8\n",
  );
  assert.equal(
    run("-show_entries", "format_tags=title", "-of", "compact=p=0"),
    "TAG:title=First\n",
  );
  assert.deepEqual(
    JSON.parse(
      run("-show_entries", "stream=codec_type:format=duration", "-of", "json"),
    ),
    {
      streams: [{ codec_type: "video" }, { codec_type: "audio" }],
      format: { duration: "1.000000" },
    },
  );
  assert.deepEqual(
    JSON.parse(
      run("-show_streams", "-select_streams", "a:1", "-print_format", "json"),
    ).streams,
    [],
  );
});
test("numbered image outputs can be read as a sequence", () => {
  const frames = ffmpeg(
    ["-i", "clip.mp4", "-vf", "fps=4", "-start_number", "7", "frame-%03d.png"],
    files,
  );
  assert.deepEqual(Object.keys(frames), [
    "frame-007.png",
    "frame-008.png",
    "frame-009.png",
    "frame-010.png",
  ]);
  const movie = ffmpeg(
    [
      "-framerate",
      "4",
      "-start_number",
      "7",
      "-i",
      "frame-%03d.png",
      "-c:v",
      "png",
      "x.avi",
    ],
    frames,
  );
  assert.equal(probe(movie["x.avi"]).format.duration, "1.000000");
});
test("complex filters and source time bounds", () => {
  const a = ffmpeg([
    ...tone,
    ...tone,
    "-filter_complex",
    "amix=inputs=2:weights=1 -1",
    "-f",
    "s16le",
    "-",
  ]);
  assert.ok(a["-"].every((x) => x === 0));
  const b = ffmpeg([
    ...tone,
    ...tone,
    "-filter_complex",
    "concat=n=2:v=0:a=1",
    "mix.flac",
  ]);
  assert.equal(probe(b["mix.flac"]).format.duration, "2.000000");
  const p = ffmpeg([
    ...source,
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=1x1",
    "-filter_complex",
    "overlay=1:1",
    "first.png",
  ]);
  assert.deepEqual(
    [...decode(p["first.png"]).video.frames[0].subarray(100, 104)],
    [255, 0, 0, 255],
  );
  const limited = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "anullsrc",
    "-t",
    "1.25",
    "-f",
    "wav",
    "pipe:1",
  ]);
  assert.equal(probe(limited["-"]).format.duration, "1.250000");
});
test("stream copy is byte exact, refuses filters", () => {
  assert.deepEqual(
    ffmpeg(["-i", "clip.mp4", "-c", "copy", "out.mp4"], files)["out.mp4"],
    clip,
  );
  const h264 = ffmpeg(
    ["-i", "clip.mp4", "-map", "0:v", "-c:v", "copy", "out.h264"],
    files,
  )["out.h264"];
  assert.deepEqual([...h264.subarray(0, 5)], [0, 0, 0, 1, 103]);
  assert.throws(
    () =>
      ffmpeg(
        ["-i", "clip.mp4", "-vf", "vflip", "-c", "copy", "out.mp4"],
        files,
      ),
    /unmodified/,
  );
});
test("invalid inputs produce actionable errors", () => {
  assert.equal(seconds("01:02:03.5"), 3723.5);
  assert.equal(seconds("200us"), 0.0002);
  assert.equal(rate("30000/1001"), 30000 / 1001);
  for (const args of [
    ["-i"],
    ["-i", "missing.wav", "a.wav"],
    ["-i", "clip.mp4", "-sf", "bad", "a.wav"],
    ["-i", "clip.mp4", "-map", "8:v", "a.gif"],
    ["-i", "clip.mp4", "-c:v", "libx264", "out.mp4"],
    ["-i", "clip.mp4", "-t", "x", "out.mp4"],
    [...tone, "-ar", "0", "out.wav"],
    [...source, "out.mkv"],
    [...tone, "one.wav", "one.wav"],
    [...source, "-y", "-n", "one.png"],
  ])
    assert.throws(() => ffmpeg(args, files), MediaError);
  assert.throws(() => ffprobe(["-of", "xml", "clip.mp4"], files), /writer/);
  assert.throws(
    () => ffprobe(["-show_entries", "packet=pts", "clip.mp4"], files),
    /section/,
  );
});
function run(name, args, cwd, input) {
  const file = fileURLToPath(
    new URL("../dist/" + name + ".js", import.meta.url),
  );
  return spawnSync(process.execPath, [file, ...args], {
    cwd,
    input,
    env: { ...process.env, PATH: "" },
  });
}
test("CLI pipes, overwrite, aliases, and multi-output preflight", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ffmpeg-ts-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const { status, stdout, stderr } = run(
    "ffmpeg",
    ["-i", "pipe:0", "-ss", "0.25", "-to", "0.75", "-f", "wav", "pipe:1"],
    dir,
    clip,
  );
  assert.equal(status, 0, stderr.toString());
  assert.equal(probe(stdout).format.duration, "0.500000");
  const result = run(
    "ffprobe",
    ["-show_entries", "stream=codec_name", "-of", "json", "-"],
    dir,
    stdout,
  );
  assert.equal(result.status, 0);
  assert.equal(
    JSON.parse(result.stdout.toString()).streams[0].codec_name,
    "pcm_s16le",
  );
  const path = join(dir, "a clip.wav");
  writeFileSync(path, "saved");
  const collision = run("ffmpeg", [...tone, "first.wav", "a clip.wav"], dir);
  assert.equal(collision.status, 1);
  assert.match(collision.stderr.toString(), /exists/);
  assert.equal(readFileSync(path, "utf8"), "saved");
  assert.equal(existsSync(join(dir, "first.wav")), false);
  assert.equal(run("ffmpeg", ["-y", ...tone, "a clip.wav"], dir).status, 0);
  const data = readFileSync(path);
  linkSync(path, join(dir, "alias.wav"));
  assert.equal(
    run("ffmpeg", ["-y", "-i", "a clip.wav", "alias.wav"], dir).status,
    1,
  );
  assert.deepEqual(readFileSync(path), data);
});

test("remuxing selects tracks and retains compressed sample bytes", () => {
  const copied = ffmpeg(
    [
      "-i",
      "clip.mp4",
      "-map",
      "0:a",
      "-c",
      "copy",
      "-metadata",
      "title=Audio",
      "audio.m4a",
      "-an",
      "-c",
      "copy",
      "video.mp4",
    ],
    files,
  );
  const a = copied["audio.m4a"],
    v = copied["video.mp4"];
  assert.equal(probe(a).format.tags.title, "Audio");
  assert.equal(probe(a).streams.length, 1);
  assert.equal(probe(v).streams.length, 1);
  assert.equal(probe(v).streams[0].codec_name, "h264");
  assert.deepEqual(decode(a).audio, decode(clip).audio);
  assert.deepEqual(decode(v).video, decode(clip).video);
  assert.throws(
    () =>
      ffmpeg(["-i", "clip.mp4", "-map", "0:a:3", "-c", "copy", "a.m4a"], files),
    /Missing audio/,
  );
});

test("optional maps skip absent streams and M4A selects audio", () => {
  const inputs = ffmpeg([...source, "video.mp4"]);
  const out = ffmpeg(
    ["-i", "video.mp4", "-map", "0:v", "-map", "0:a?", "out.mp4"],
    inputs,
  );
  assert.equal(probe(out["out.mp4"]).streams.length, 1);
  assert.throws(
    () =>
      ffmpeg(
        ["-i", "video.mp4", "-map", "0:v", "-map", "0:a", "out.mp4"],
        inputs,
      ),
    /Missing requested/,
  );
  const result = ffmpeg(["-i", "clip.mp4", "track.m4a"], files);
  assert.deepEqual(
    probe(result["track.m4a"]).streams.map((t) => t.codec_type),
    ["audio"],
  );
});
