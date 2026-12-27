import { test } from "node:test";
import assert from "node:assert/strict";
import {
  audioDuration,
  audioStats,
  concatAudio,
  decode,
  encode,
  filterAudio,
  lavfi,
  mixAudio,
  pcmFormats,
  probe,
  remix,
  resample,
  sine,
  transcode,
} from "ffmpeg-typescript";

const input = {
  sampleRate: 8000,
  channels: 2,
  samples: Float64Array.of(-1, 0, -0.5, 0.5, 0.25, -0.25, 0.75, 0.875),
};
const media = { audio: input, metadata: { title: "Tést", artist: "Studio" } };
for (const format of pcmFormats)
  test("raw " + format, () => {
    const data = encode(media, { format });
    const { audio } = decode(data, { format, sampleRate: 8000, channels: 2 });
    assert.equal(audioDuration(audio), 4 / 8000);
    for (let i = 0; i < input.samples.length; i++)
      assert.ok(
        Math.abs(audio.samples[i] - input.samples[i]) <=
          (["alaw", "mulaw"].includes(format) ? 0.032 : 0),
      );
    assert.equal(
      probe(data, { format, sampleRate: 8000, channels: 2 }).streams[0]
        .codec_name,
      "pcm_" + format,
    );
  });
for (const [format, codecs] of Object.entries({
  wav: ["u8", "s16le", "s24le", "s32le", "f32le", "f64le"],
  aiff: ["s8", "s16be", "s24be", "s32be"],
})) {
  for (const codec of codecs)
    test(format + " " + codec + " preserves PCM and tags", () => {
      const b = encode(media, { format, audioCodec: "pcm_" + codec });
      assert.deepEqual(decode(b), media);
      const {
        streams: [stream],
        format: info,
      } = probe(b);
      assert.equal(stream.sample_rate, "8000");
      assert.equal(stream.duration_ts, 4);
      assert.equal(info.tags.title, "Tést");
      assert.equal(info.duration, "0.000500");
      assert.equal(stream.codec_name, "pcm_" + codec);
    });
}
test("WAVE walks padded unknown chunks and bounded views", () => {
  const wav = encode({ audio: input }, { format: "wav" });
  const chunk = Buffer.from("4a554e4b0300000001020300", "hex");
  const modified = Buffer.concat([
    wav.subarray(0, 12),
    chunk,
    wav.subarray(12),
  ]);
  modified.writeUInt32LE(modified.length - 8, 4);
  const view = Buffer.concat([
    Buffer.alloc(7),
    modified,
    Buffer.alloc(7),
  ]).subarray(7, -7);
  assert.deepEqual(decode(view).audio, input);
  assert.throws(() => decode(view.subarray(0, -3)), /Truncated/);
});
for (const bitDepth of [16, 24])
  test(
    "FLAC " +
      bitDepth +
      " handles predictors, silence, noise, tails and metadata",
    () => {
      let seed = 3;
      const samples = Float64Array.from({ length: 6 * 12771 }, (_, i) => {
        if (i < 24576) return 0;
        if (i < 49152) return (Math.floor(i / 6) % 1024) / 1024;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2147483648 - 1;
      });
      const source = {
        ...media,
        audio: { sampleRate: 48000, channels: 6, samples },
      };
      const flac = encode(source, { format: "flac", bitDepth });
      const raw = { format: "s" + bitDepth + "le" };
      assert.deepEqual(transcode(flac, raw), encode(source, raw));
      assert.deepEqual(decode(flac).metadata, media.metadata);
      assert.equal(
        probe(flac).streams[0].bits_per_raw_sample,
        String(bitDepth),
      );
      flac[flac.length - 1] ^= 1;
      assert.throws(() => decode(flac), /CRC/);
    },
  );
test("trim and reverse keep stereo frames together", () => {
  assert.deepEqual(
    [
      ...filterAudio(
        input,
        "atrim=start_sample=1:end_sample=3,areverse,volume=2",
      ).samples,
    ],
    [0.5, -0.5, -1, 1],
  );
  assert.deepEqual(
    [...filterAudio(input, "adelay=1S|2S").samples],
    [0, 0, -1, 0, -0.5, 0, 0.25, 0.5, 0.75, -0.25, 0, 0.875],
  );
  assert.deepEqual([...remix(input, 1).samples], [-0.5, 0, 0, 0.8125]);
});
test("resampling removes energy above Nyquist and preserves DC", () => {
  const a = {
    sampleRate: 48000,
    channels: 1,
    samples: new Float64Array(4800).fill(0.375),
  };
  const b = resample(a, 16000);
  assert.equal(b.samples.length, 1600);
  assert.ok(b.samples.every((x) => Math.abs(x - 0.375) < 1e-10));
  const high = resample(
    sine({ frequency: 12000, sampleRate: 48000, duration: 0.1 }),
    16000,
  );
  assert.ok(
    audioStats(filterAudio(high, "atrim=start=0.01:end=0.09")).rmsDb < -80,
  );
});
test("filters apply in order and preserve inputs", () => {
  const a = {
    sampleRate: 8,
    channels: 1,
    samples: new Float64Array(8).fill(1),
  };
  const v = filterAudio(
    a,
    "afade=t=in:d=0.5,afade=t=out:st=0.5:d=0.5,volume=0.5",
  );
  assert.deepEqual(
    [...v.samples],
    [0, 0.125, 0.25, 0.375, 0.5, 0.375, 0.25, 0.125],
  );
  assert.equal(audioStats(a).rms, 1);
  assert.equal(
    audioDuration(filterAudio(a, "apad=whole_dur=2,asetrate=16")),
    1,
  );
  assert.equal(audioDuration(concatAudio([a, v])), 2);
  assert.deepEqual(
    [...mixAudio([a, v], { weights: [0, 1] }).samples],
    [...v.samples],
  );
  assert.deepEqual(
    [...mixAudio([a, v], { weights: [1, -1], normalize: false }).samples],
    Array.from(v.samples, (x) => 1 - x),
  );
});
test("finite filter sources and explicit validation", () => {
  const { audio } = lavfi("anullsrc=r=8000:cl=stereo:d=10ms");
  assert.equal(audio.samples.length, 160);
  assert.equal(audioStats(audio).peak, 0);
  assert.equal(
    lavfi("sine=f=300:r=16000:d=0.25,volume=0.25").audio.samples.length,
    4000,
  );
  for (const f of [
    "volume=NaN",
    "volume=1:no_such_option=1",
    "lowpass=f=8000",
    "aresample=0",
    "atrim=start=-1",
    "unknown",
  ])
    assert.throws(() => filterAudio(input, f));
  assert.throws(
    () => decode(Buffer.alloc(3), { format: "s16le" }),
    /Incomplete/,
  );
  assert.throws(
    () => encode(media, { format: "wav", audioCodec: "pcm_s16be" }),
    /WAV/,
  );
  assert.throws(() => sine({ duration: 1e9 }), /limit/);
});
test("both μ-law zero codes decode to positive zero", () => {
  const a = decode(Uint8Array.of(127, 255), { format: "mulaw" }).audio;
  assert.deepEqual([...a.samples], [0, 0]);
});
