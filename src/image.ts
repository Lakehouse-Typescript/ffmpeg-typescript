import jpeg from "jpeg-js";
import {
  check,
  integer,
  option,
  unsupported,
  videoSize,
  type ImageFormat,
  type OutputOptions,
  type Video,
} from "./core.js";
import { pack, unpack } from "./pixels.js";
import { readPng, writePng } from "./png.js";

function pnm(data: Buffer, fmt: "ppm" | "pgm") {
  let pos = 0;
  function token() {
    while (pos < data.length) {
      if (data[pos] === 35) {
        const end = data.indexOf(10, pos);
        check(end !== -1, "Truncated PNM comment");
        pos = end + 1;
      } else if (data[pos] <= 32) pos++;
      else break;
    }
    const start = pos;
    while (pos < data.length && data[pos] > 32 && data[pos] !== 35) pos++;
    return data.toString("ascii", start, pos);
  }
  check(token() === (fmt === "ppm" ? "P6" : "P5"), "Invalid PNM signature");
  const width = Number(token()),
    height = Number(token()),
    max = Number(token());
  videoSize(width, height);
  integer(max, "PNM maximum", 65535);
  check(data[pos] <= 32, "Invalid PNM header");
  pos += data[pos] === 13 && data[pos + 1] === 10 ? 2 : 1;
  const pixelFormat = fmt === "ppm" ? "rgb24" : "gray",
    n = width * height * (fmt === "ppm" ? 3 : 1);
  check(pos + n * (max > 255 ? 2 : 1) <= data.length, "Truncated PNM");
  const pixels = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const value = max > 255 ? data.readUInt16BE(pos + i * 2) : data[pos + i];
    check(value <= max, "Invalid PNM sample");
    pixels[i] = Math.round((value * 255) / max);
  }
  return {
    width,
    height,
    frame: unpack(pixels, width, height, pixelFormat),
    pixelFormat,
  };
}
export function bitmapRows(
  data: Buffer,
  width: number,
  height: number,
  depth: number,
  bottomUp: boolean,
) {
  if (depth !== 24 && depth !== 32)
    unsupported(`Unsupported bitmap depth ${depth}`);
  const stride = Math.ceil((width * depth) / 32) * 4;
  check(data.length >= stride * height, "Truncated bitmap pixels");
  const pixels = Buffer.alloc(videoSize(width, height));
  for (let row = 0; row < height; row++) {
    let i = (bottomUp ? height - row - 1 : row) * stride;
    for (let x = 0; x < width; x++, i += depth / 8) {
      const j = (row * width + x) * 4;
      pixels[j] = data[i + 2];
      pixels[j + 1] = data[i + 1];
      pixels[j + 2] = data[i];
      pixels[j + 3] = depth === 32 ? data[i + 3] : 255;
    }
  }
  return pixels;
}
export function bitmapHeader(width: number, height: number) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(height, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(24, 14);
  header.writeUInt32LE(Math.ceil((width * 3) / 4) * 4 * height, 20);
  return header;
}
export function bitmapData(frame: Uint8Array, width: number, height: number) {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4,
        q = (height - y - 1) * stride + 3 * x;
      pixels[q] = frame[p + 2];
      pixels[q + 1] = frame[p + 1];
      pixels[q + 2] = frame[p];
    }
  return pixels;
}
export function readImage(data: Buffer, fmt: ImageFormat) {
  if (fmt === "png") return readPng(data);
  if (fmt === "jpeg") {
    try {
      const {
        width,
        height,
        data: frame,
      } = jpeg.decode(data, {
        useTArray: true,
        maxResolutionInMP: 64,
        maxMemoryUsageInMB: 512,
        tolerantDecoding: false,
      });
      videoSize(width, height);
      return { width, height, frame, pixelFormat: "yuvj444p" };
    } catch {
      check(false, "Invalid or oversized JPEG");
    }
  }
  if (fmt === "bmp") {
    check(
      data.length >= 54 &&
        data.toString("ascii", 0, 2) === "BM" &&
        data.readUInt32LE(14) >= 40,
      "Invalid BMP header",
    );
    const width = data.readInt32LE(18),
      h = data.readInt32LE(22),
      height = Math.abs(h),
      depth = data.readUInt16LE(28);
    check(
      !data.readUInt32LE(30) && data.readUInt16LE(26) === 1,
      "Expected uncompressed BMP",
    );
    const offset = data.readUInt32LE(10);
    check(offset >= 54, "Invalid BMP offset");
    const frame = bitmapRows(
      data.subarray(offset),
      width,
      height,
      depth,
      h > 0,
    );
    return {
      width,
      height,
      frame,
      pixelFormat: depth === 24 ? "bgr24" : "bgra",
    };
  }
  return pnm(data, fmt);
}
export function writeImage(v: Video, fmt: ImageFormat, options: OutputOptions) {
  const { width, height } = v,
    frame = v.frames[0];
  switch (fmt) {
    case "jpeg":
      return jpeg.encode(
        { data: frame, width, height },
        integer(options.quality ?? 90, "JPEG quality", 100),
      ).data;
    case "png":
      return writePng(frame, width, height, options.pixelFormat);
    case "bmp": {
      const head = Buffer.alloc(14),
        pixels = bitmapData(frame, width, height);
      head.write("BM");
      head.writeUInt32LE(54 + pixels.length, 2);
      head.writeUInt32LE(54, 10);
      return Buffer.concat([head, bitmapHeader(width, height), pixels]);
    }
    case "ppm":
    case "pgm": {
      option(
        !options.pixelFormat ||
          options.pixelFormat === (fmt === "ppm" ? "rgb24" : "gray"),
        "Pixel format does not match PNM type",
      );
      return Buffer.concat([
        Buffer.from(
          `${fmt === "ppm" ? "P6" : "P5"}\n${width} ${height}\n255\n`,
        ),
        pack(frame, width, height, fmt === "ppm" ? "rgb24" : "gray"),
      ]);
    }
  }
}
