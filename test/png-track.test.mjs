import assert from "node:assert/strict";
import test from "node:test";
import {
  decode,
  encode,
  fromImageData,
  probe,
  remuxMp4,
  toImageData,
} from "ffmpeg-typescript";

test("shared image views address only the selected bytes in both directions", () => {
  for (const source of [
    Uint8ClampedArray.of(99, 5, 4, 3, 2, 88),
    Buffer.from([99, 5, 4, 3, 2, 88]),
  ]) {
    const image = { width: 1, height: 1, data: source.subarray(1, 5) };
    const video = fromImageData(image, 24, { copy: false });
    const shared = toImageData(video, 0, { copy: false });
    const independent = toImageData(video);
    assert.ok(shared.data instanceof Uint8ClampedArray);
    assert.equal(shared.data.buffer, source.buffer);
    assert.equal(video.frames[0].byteOffset, image.data.byteOffset);
    source[1] = 37;
    assert.equal(shared.data[0], 37);
    shared.data[3] = 500;
    assert.deepEqual([...video.frames[0]], [37, 4, 3, 255]);
    assert.deepEqual([...source], [99, 37, 4, 3, 255, 88]);
    assert.deepEqual([...independent.data], [5, 4, 3, 2]);
  }
  assert.throws(
    () =>
      fromImageData({ width: 1, height: 1, data: new Uint16Array(4) }, 25, {
        copy: false,
      }),
    /byte view/,
  );
  assert.throws(
    () =>
      toImageData(
        { width: 1, height: 1, frameRate: 25, frames: [new Uint16Array(4)] },
        0,
        { copy: false },
      ),
    /byte view/,
  );
});

const image = (alpha) => ({
  width: 5,
  height: 3,
  data: Buffer.alloc(60, Buffer.from([7, 24, 60, alpha])),
});
const movie = (video, format, pixelFormat) =>
  encode({ video }, { format, videoCodec: "png", pixelFormat });

test("AVI reads FFmpeg's MPNG tag and the original PNG tag", () => {
  const video = fromImageData([image(255), image(130)]);
  const clip = movie(video, "avi");
  for (const tag of ["MPNG", "png "]) {
    clip.write(tag, clip.indexOf("strh") + 8 + 4);
    clip.write(tag, clip.indexOf("strf") + 8 + 16);
    assert.equal(probe(clip).streams[0].codec_name, "png");
    assert.deepEqual(decode(clip).video.frames, video.frames);
  }
});

for (const format of ["mov", "avi", "mp4"]) {
  test(
    format +
      " keeps a single PNG layout when transparency first appears after the opening frame",
    () => {
      const images = [255, 0, 0, 120, 255].map(image);
      images[3].data[59] = 1;
      const video = fromImageData(images, 25);
      if (format !== "avi") video.durations = [0.01, 0.04, 0.07, 0.02, 0.06];
      const clip = movie(video, format);
      const info = probe(clip).streams[0];
      assert.equal(info.pix_fmt, "rgba");
      assert.equal(info.nb_frames, "5");
      assert.equal(info.duration, "0.200000");
      const decoded = decode(clip).video;
      assert.deepEqual(decoded.frames, video.frames);
      assert.deepEqual(decoded.durations, video.durations);
      decoded.frames[1].fill(0);
      assert.deepEqual(decoded.frames[2], video.frames[2]);
      if (format !== "avi")
        assert.equal(probe(remuxMp4(clip)).streams[0].pix_fmt, "rgba");
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      let start = -1;
      for (let i = 0; i < video.frames.length; i++) {
        start = clip.indexOf(png, start + 1);
        assert.notEqual(start, -1);
        assert.equal(clip[start + 25], 6);
      }
      assert.equal(clip.indexOf(png, start + 1), -1);
    },
  );
  test(
    format +
      " honors explicit PNG channel layouts and auto-detects opaque images",
    () => {
      const video = fromImageData([image(255), image(255)]);
      assert.equal(probe(movie(video, format)).streams[0].pix_fmt, "rgb24");
      for (const pixelFormat of ["rgba", "rgb24", "gray"]) {
        const clip = movie(video, format, pixelFormat);
        assert.equal(probe(clip).streams[0].pix_fmt, pixelFormat);
        if (pixelFormat !== "gray")
          assert.deepEqual(decode(clip).video.frames, video.frames);
        const entry = clip.indexOf(format === "avi" ? "strf" : "stsd");
        const depth =
          format === "avi"
            ? clip.readUInt16LE(entry + 8 + 14)
            : clip.readUInt16BE(entry + 20 + 74);
        assert.equal(
          depth,
          format === "mp4"
            ? 24
            : { gray: 40, rgb24: 24, rgba: 32 }[pixelFormat],
        );
      }
      assert.throws(() => movie(video, format, "bgr24"), /PNG expects/);
    },
  );
}
