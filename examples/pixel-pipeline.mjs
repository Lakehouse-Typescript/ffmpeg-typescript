import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decode, encode, fromImageData, toImageData } from "ffmpeg-typescript";
import { Image as Magick } from "imagemagick-typescript";
import cv from "opencv-typescript";
import { Image as Skia } from "browser-typescript/skia";

// A 3×2 interlaced PNG with a two-bit palette and partial transparency.
const source = process.argv[2]
  ? readFileSync(process.argv[2])
  : Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAgMAAAGXHb4fAAAADFBMVEUAAAAAVamqAAAAAP9vmYGMAAAAAnRSTlMAVW2SaEMAAAAQSURBVAjXY2hgOMDgwKACAAgsAaVFgoB7AAAAAElFTkSuQmCC",
      "base64",
    );
const first = toImageData(decode(source).video);
const matrix = cv.fromImageData(first);
const rotated = cv.rotate(matrix, cv.ROTATE_90_CLOCKWISE);
const transposed = Magick.fromImageData(cv.toImageData(rotated)).flop();
const png = Skia.fromImageData(transposed.toImageData()).encodeToBytes();
const snapshot = toImageData(decode(png).video);
assert.equal(snapshot.width, first.height);
assert.equal(snapshot.height, first.width);
assert.deepEqual(snapshot.data, cv.toImageData(cv.transpose(matrix)).data);

const video = fromImageData([snapshot, transposed.flip().toImageData()], 24);
const bytes = encode({ video }, { format: "rawvideo", pixelFormat: "rgba" });
assert.equal(bytes.length, 2 * first.data.length);
console.log(
  `${video.width}×${video.height}, ${video.frames.length} frames, ${bytes.length} RGBA bytes`,
);
