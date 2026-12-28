import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import {
  decode,
  encode,
  fromImageData,
  pixelFormats,
  probe,
} from "ffmpeg-typescript";

// ImageMagick 3x2 Adam7 palette fixture. Each pass row starts a new packed byte.
const indexed = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAgMAAAGXHb4fAAAADFBMVEUAAAAAVamqAAAAAP9vmYGMAAAAAnRSTlMAVW2SaEMAAAAQSURBVAjXY2hgOMDgwKACAAgsAaVFgoB7AAAAAElFTkSuQmCC",
  "base64",
);
test("Adam7 scatters packed indices and transparent pixels across short rows", () => {
  const { video } = decode(indexed);
  assert.deepEqual(
    [...video.frames[0]],
    [
      170, 0, 0, 255, 0, 85, 169, 85, 0, 0, 255, 255, 0, 0, 0, 0, 170, 0, 0,
      255, 0, 85, 169, 85,
    ],
  );
  assert.equal(probe(indexed).streams[0].pix_fmt, "pal8");
});
test("PNG Up and Sub rows reconstruct wrapped deltas and reset at the left edge", () => {
  // Two RGBA pixels per scanline, filtered Up, Sub, Up.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAIklEQVR4nGNiZGJmYWVj52D8r8AZCuIw/bv3ZfXfe19WAwA8MQimv5lNiQAAAABJRU5ErkJggg==",
    "base64",
  );
  assert.deepEqual(
    [...decode(png).video.frames[0]],
    [
      1, 2, 3, 4, 5, 6, 7, 8, 255, 32, 9, 85, 0, 34, 12, 89, 253, 254, 253, 0,
      253, 0, 0, 4,
    ],
  );
});
test("single-pixel Adam7 omits empty passes and checks the interlace method", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAFNeavDAAAACklEQVQI12P4DwABAQEAG7buVgAAAABJRU5ErkJggg==",
    "base64",
  );
  assert.deepEqual([...decode(png).video.frames[0]], [255, 255, 255, 255]);
  png[28] = 2;
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  assert.throws(() => decode(png), { code: "INVALID_DATA" });
});
test("raw output keeps distinct odd-sized frames, offsets and channel order", () => {
  const images = Array.from({ length: 3 }, (_, n) => ({
    width: 5,
    height: 3,
    data: Uint8ClampedArray.from(
      { length: 64 },
      (_, i) => (n * 47 + i * 17) & 255,
    ).subarray(2, -2),
  }));
  const video = fromImageData(images, 12);
  for (const pixelFormat of pixelFormats) {
    const options = { format: "rawvideo", pixelFormat };
    const raw = encode({ video }, options);
    const parts = images.map((image) =>
      encode({ video: fromImageData(image) }, options),
    );
    assert.deepEqual(raw, Buffer.concat(parts), pixelFormat);
    if (pixelFormat.startsWith("yuv") || pixelFormat === "gray") {
      const y4m = encode({ video }, { format: "yuv4mpegpipe", pixelFormat });
      assert.deepEqual(
        y4m.subarray(y4m.indexOf(10) + 1),
        Buffer.concat(parts.flatMap((part) => [Buffer.from("FRAME\n"), part])),
      );
    }
    raw.fill(0);
    assert.deepEqual([...video.frames[0]], [...images[0].data]);
  }
});
