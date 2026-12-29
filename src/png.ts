import { crc32, deflateSync, inflateSync } from "node:zlib";
import {
  bounded,
  bytes,
  check,
  option,
  unsupported,
  videoSize,
  type PixelFormat,
  type Video,
} from "./core.js";
import { pack } from "./pixels.js";

const magic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function chunk(name: string, body: Buffer) {
  const result = Buffer.alloc(12 + body.length);
  result.writeUInt32BE(body.length);
  result.write(name, 4);
  body.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}
function predict(filter: number, a: number, b: number, c: number) {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return a;
    case 2:
      return b;
    case 3:
      return (a + b) >> 1;
    case 4: {
      const p = a + b - c,
        pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    default:
      return unsupported(`Invalid PNG filter ${filter}`);
  }
}
function autoFormat(frames: Uint8Array[]) {
  for (const frame of frames)
    for (let i = 3; i < frame.length; i += 4)
      if (frame[i] !== 255) return "rgba";
  return "rgb24";
}

// Readers negotiate the track layout from its first packet. Keep alpha
// available even if the opening frames happen to be opaque.
export function pngTrack(
  { frames, width, height }: Video,
  format: PixelFormat = autoFormat(frames),
) {
  let previous: Uint8Array | undefined, packet: Buffer;
  return {
    depth: format === "rgba" ? 32 : format === "gray" ? 40 : 24,
    encode(frame: Uint8Array) {
      // Held frames still get their own sample and timestamp in the container.
      if (!previous || Buffer.compare(frame, previous) !== 0) {
        packet = writePng(frame, width, height, format);
        previous = frame;
      }
      return packet;
    },
  };
}

export function writePng(
  frame: Uint8Array,
  width: number,
  height: number,
  fmt: PixelFormat = autoFormat([frame]),
) {
  option(
    fmt === "gray" || fmt === "rgb24" || fmt === "rgba",
    "PNG expects gray, rgb24 or rgba",
  );
  const info = Buffer.alloc(13);
  info.writeUInt32BE(width);
  info.writeUInt32BE(height, 4);
  info[8] = 8;
  info[9] = fmt === "gray" ? 0 : fmt === "rgb24" ? 2 : 6;
  const pixels =
      fmt === "rgba" ? bytes(frame) : pack(frame, width, height, fmt),
    stride = pixels.length / height,
    bpp = stride / width;
  const rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1),
      row = y * stride;
    // Up on a repeated row has a zero residual, already supplied by alloc.
    if (
      y &&
      pixels[row] === pixels[row - stride] &&
      pixels.compare(pixels, row - stride, row, row, row + stride) === 0
    ) {
      rows[start] = 2;
      continue;
    }
    rows[start] = 4;
    for (let x = 0; x < stride; x++) {
      const i = row + x;
      rows[start + 1 + x] =
        pixels[i] -
        predict(
          4,
          x < bpp ? 0 : pixels[i - bpp],
          y ? pixels[i - stride] : 0,
          y && x >= bpp ? pixels[i - stride - bpp] : 0,
        );
    }
  }
  return Buffer.concat([
    magic,
    chunk("IHDR", info),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Read the first PNG packet's layout without expanding its pixel data. */
export function pngPixelFormat(packet: Buffer | undefined) {
  if (
    !packet ||
    packet.length < 33 ||
    !packet.subarray(0, 8).equals(magic) ||
    packet.readUInt32BE(8) !== 13 ||
    packet.toString("latin1", 12, 16) !== "IHDR" ||
    crc32(packet.subarray(12, 29)) !== packet.readUInt32BE(29)
  )
    return undefined;
  return sampleFormat(packet[24], packet[25]);
}
function sampleFormat(depth: number, type: number) {
  if (depth === 16)
    return ["gray16be", "", "rgb48be", "", "ya16be", "", "rgba64be"][type];
  if (type === 0 && depth === 1) return "monob";
  return ["gray", "", "rgb24", "pal8", "ya8", "", "rgba"][type];
}
// Each Adam7 pass has its own packed rows and filter history.
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

export function readPng(data: Buffer) {
  check(data.subarray(0, 8).equals(magic), "Invalid PNG signature");
  const parts: Buffer[] = [];
  let info: Buffer | undefined,
    palette: Buffer | undefined,
    alpha: Buffer | undefined,
    end = false;
  for (let p = 8; p + 12 <= data.length;) {
    const n = data.readUInt32BE(p),
      name = data.toString("latin1", p + 4, p + 8);
    check(p + 12 + n <= data.length, "Truncated PNG chunk");
    const body = data.subarray(p + 8, p + 8 + n);
    check(
      crc32(data.subarray(p + 4, p + 8 + n)) === data.readUInt32BE(p + 8 + n),
      "PNG CRC mismatch",
    );
    if (name === "IHDR") {
      check(!info && n === 13 && p === 8, "Invalid PNG IHDR");
      info = body;
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") alpha = body;
    else if (name === "IDAT") parts.push(body);
    else if (name === "IEND") {
      end = true;
      break;
    } else if (name === "acTL") unsupported("Animated PNG input");
    else if (!(data[p + 4] & 32)) unsupported(`Unknown PNG chunk ${name}`);
    p += n + 12;
  }
  check(info && end && parts.length, "Incomplete PNG");
  const width = info.readUInt32BE(),
    height = info.readUInt32BE(4),
    depth = info[8],
    type = info[9];
  const channels = [1, 0, 3, 1, 2, 0, 4][type];
  check(
    channels &&
      [1, 2, 4, 8, 16].includes(depth) &&
      (type === 0 || type === 3 || depth >= 8) &&
      !(type === 3 && depth === 16),
    "Invalid PNG color type or depth",
  );
  check(info[10] === 0 && info[11] === 0, "Invalid PNG compression method");
  check(info[12] <= 1, "Invalid PNG interlace method");
  const frame = new Uint8Array(videoSize(width, height));
  const bpp = Math.ceil((channels * depth) / 8);
  const passes = (info[12] ? adam7 : [[0, 0, 1, 1]])
    .filter(([x, y]) => x < width && y < height)
    .map(([x, y, dx, dy]) => {
      const cols = Math.ceil((width - x) / dx);
      const stride = Math.ceil((cols * channels * depth) / 8);
      return { x, y, dx, dy, cols, stride };
    });
  const expected = bounded(
    passes.reduce(
      (size, p) => size + (p.stride + 1) * Math.ceil((height - p.y) / p.dy),
      0,
    ),
    512 * 1024 * 1024,
    "PNG scanlines",
  );
  let rows: Buffer;
  try {
    rows = inflateSync(parts.length === 1 ? parts[0] : Buffer.concat(parts), {
      maxOutputLength: expected,
    });
  } catch {
    check(false, "Invalid compressed PNG data");
  }
  check(rows.length === expected, "Invalid PNG scanline count");
  let offset = 0;
  for (const pass of passes) {
    const { dx, dy, cols, stride } = pass;
    for (let y = pass.y; y < height; y += dy) {
      const filter = rows[offset++];
      const start = offset;
      offset += stride;
      const hasPrevious = y !== pass.y;
      // Sub and Up each depend on just one neighbor. The first pixel or
      // first pass row respectively uses zero for the missing neighbor.
      if (filter === 1) {
        for (let i = start + bpp; i < offset; i++) rows[i] += rows[i - bpp];
      } else if (filter === 2) {
        if (hasPrevious)
          for (let i = start; i < offset; i++) rows[i] += rows[i - stride - 1];
      } else if (filter !== 0) {
        for (let x = 0; x < stride; x++) {
          const i = start + x;
          rows[i] += predict(
            filter,
            x < bpp ? 0 : rows[i - bpp],
            hasPrevious ? rows[i - stride - 1] : 0,
            hasPrevious && x >= bpp ? rows[i - stride - 1 - bpp] : 0,
          );
        }
      }
      if (type === 6 && depth === 8 && dx === 1) {
        frame.set(rows.subarray(start, offset), 4 * y * width);
        continue;
      }
      const sample = (i: number) => {
        if (depth === 16) return rows.readUInt16BE(start + 2 * i);
        if (depth === 8) return rows[start + i];
        return (
          (rows[start + Math.floor((i * depth) / 8)] >>
            (8 - depth - ((i * depth) % 8))) &
          ((1 << depth) - 1)
        );
      };
      const scale = (n: number) =>
        depth === 16 ? n >> 8 : (n * 255) / (2 ** depth - 1);
      for (let x = 0; x < cols; x++) {
        const p = 4 * (y * width + pass.x + x * dx),
          s = x * channels,
          v = sample(s);
        if (type === 3) {
          check(
            palette && 3 * v + 3 <= palette.length,
            "Missing PNG palette entry",
          );
          frame[p] = palette[v * 3];
          frame[p + 1] = palette[v * 3 + 1];
          frame[p + 2] = palette[v * 3 + 2];
          frame[p + 3] = alpha?.[v] ?? 255;
        } else {
          const rgb = type === 2 || type === 6;
          const g = rgb ? sample(s + 1) : v,
            b = rgb ? sample(s + 2) : v;
          frame[p] = scale(v);
          frame[p + 1] = scale(g);
          frame[p + 2] = scale(b);
          const transparent =
            alpha &&
            alpha.length === (rgb ? 6 : 2) &&
            alpha.readUInt16BE() === v &&
            (!rgb ||
              (alpha.readUInt16BE(2) === g && alpha.readUInt16BE(4) === b));
          frame[p + 3] =
            type >= 4 ? scale(sample(s + channels - 1)) : transparent ? 0 : 255;
        }
      }
    }
  }
  return {
    width,
    height,
    frame,
    pixelFormat: sampleFormat(depth, type),
  };
}
