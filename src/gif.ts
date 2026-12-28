import {
  check,
  FrameClock,
  integer,
  option,
  videoSize,
  type Video,
} from "./core.js";

function decompress(data: Buffer, min: number, count: number) {
  check(min >= 2 && min <= 8, "Invalid GIF LZW code size");
  const clear = 1 << min,
    end = clear + 1;
  let width = min + 1,
    next = end + 1,
    previous = -1,
    first = 0,
    p = 0,
    bits = 0,
    cache = 0,
    i = 0;
  const parent = new Uint16Array(4096),
    suffix = new Uint8Array(4096),
    stack = new Uint8Array(4097),
    out = new Uint8Array(count);
  for (;;) {
    while (bits < width) {
      check(p < data.length, "Truncated GIF LZW stream");
      cache |= data[p++] << bits;
      bits += 8;
    }
    const code = cache & ((1 << width) - 1);
    cache >>>= width;
    bits -= width;
    if (code === clear) {
      width = min + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end) break;
    check(
      code < next || (code === next && previous !== -1),
      "Invalid GIF LZW reference",
    );
    let current = code,
      top = 0;
    if (current === next) {
      stack[top++] = first;
      current = previous;
    }
    while (current >= clear) {
      stack[top++] = suffix[current];
      current = parent[current];
    }
    first = current;
    stack[top++] = current;
    check(i + top <= count, "Excess GIF image data");
    while (top) out[i++] = stack[--top];
    if (previous !== -1 && next < 4096) {
      parent[next] = previous;
      suffix[next++] = first;
      if (next === 1 << width && width < 12) width++;
    }
    previous = code;
  }
  check(i === count, "Missing GIF image data");
  return out;
}
export function readGif(data: Buffer, decodeFrames = true): Video {
  check(
    data.length >= 13 && /^GIF8[79]a$/.test(data.toString("latin1", 0, 6)),
    "Invalid GIF header",
  );
  const width = data.readUInt16LE(6),
    height = data.readUInt16LE(8),
    size = videoSize(width, height);
  let p = 13;
  function take(n: number) {
    check(p + n <= data.length, "Truncated GIF");
    p += n;
    return data.subarray(p - n, p);
  }
  function table(flags: number) {
    return flags & 128 ? take(3 * (2 << (flags & 7))) : undefined;
  }
  function blocks() {
    const parts: Buffer[] = [];
    for (let n = take(1)[0]; n; n = take(1)[0]) parts.push(take(n));
    return Buffer.concat(parts);
  }
  const global = table(data[10]),
    bg = data[11] * 3,
    background =
      global && bg + 3 <= global.length
        ? Buffer.from([global[bg], global[bg + 1], global[bg + 2], 255])
        : undefined,
    frames: Uint8Array[] = [],
    durations: number[] = [];
  let canvas = new Uint8Array(decodeFrames ? size : 0),
    delay = 10,
    disposal = 0,
    transparent = -1,
    total = 0;
  function clearRect(x: number, y: number, w: number, h: number) {
    const fill = transparent === -1 && background ? background : 0;
    const pixels = Buffer.from(canvas.buffer, canvas.byteOffset, canvas.length);
    for (let row = y; row < y + h; row++) {
      const start = (row * width + x) * 4;
      pixels.fill(fill, start, start + w * 4);
    }
  }
  while (true) {
    const type = take(1)[0];
    if (type === 59) break;
    if (type === 33) {
      const label = take(1)[0],
        body = blocks();
      if (label === 249) {
        check(body.length === 4, "Invalid GIF control extension");
        disposal = (body[0] >> 2) & 7;
        delay = body.readUInt16LE(1) || 10;
        transparent = body[0] & 1 ? body[3] : -1;
      }
      continue;
    }
    check(type === 44, "Invalid GIF block");
    const desc = take(9),
      x0 = desc.readUInt16LE(),
      y0 = desc.readUInt16LE(2),
      w = desc.readUInt16LE(4),
      h = desc.readUInt16LE(6);
    check(
      w && h && x0 + w <= width && y0 + h <= height,
      "GIF image exceeds canvas",
    );
    if (decodeFrames) videoSize(width, height, frames.length + 1);
    const colors = table(desc[8]) ?? global;
    check(colors, "Missing GIF color table");
    const min = take(1)[0];
    durations.push(delay / 100);
    total += delay;
    if (!decodeFrames) {
      for (let n = take(1)[0]; n; n = take(1)[0]) take(n);
      delay = 10;
      continue;
    }
    const indices = decompress(blocks(), min, w * h);
    if (!frames.length && background && transparent === -1)
      clearRect(0, 0, width, height);
    const frame = canvas.slice();
    let i = 0;
    const passes =
      desc[8] & 64
        ? [
            [0, 8],
            [4, 8],
            [2, 4],
            [1, 2],
          ]
        : [[0, 1]];
    for (const [start, step] of passes)
      for (let y = start; y < h; y += step)
        for (let x = 0; x < w; x++) {
          const c = indices[i++];
          if (c === transparent) continue;
          check(c * 3 + 2 < colors.length, "Invalid GIF color index");
          const j = ((y + y0) * width + x + x0) * 4;
          frame[j] = colors[c * 3];
          frame[j + 1] = colors[c * 3 + 1];
          frame[j + 2] = colors[c * 3 + 2];
          frame[j + 3] = 255;
        }
    frames.push(frame);
    if (disposal === 2) {
      canvas = frame.slice();
      clearRect(x0, y0, w, h);
    } else if (disposal !== 3) canvas = frame;
    delay = 10;
    disposal = 0;
    transparent = -1;
  }
  check(durations.length > 0, "Empty GIF");
  return {
    width,
    height,
    frameRate: (durations.length * 100) / total,
    frames,
    durations,
  };
}
function compress(indices: Uint8Array, min: number) {
  const clear = 1 << min,
    end = clear + 1,
    dict = new Map<number, number>();
  let next = end + 1,
    width = min + 1,
    cache = 0,
    bits = 0;
  const bytes: number[] = [];
  function emit(code: number) {
    cache |= code << bits;
    bits += width;
    while (bits >= 8) {
      bytes.push(cache & 255);
      cache >>>= 8;
      bits -= 8;
    }
    if (next === 1 << width && width < 12) width++;
  }
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const key = prefix * 256 + indices[i],
      found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next < 4096) dict.set(key, next++);
    else {
      emit(clear);
      dict.clear();
      next = end + 1;
      width = min + 1;
    }
    prefix = indices[i];
  }
  emit(prefix);
  emit(end);
  if (bits) bytes.push(cache & 255);
  const data = Buffer.alloc(2 + bytes.length + Math.ceil(bytes.length / 255));
  data[0] = min;
  for (let i = 0, p = 1; i < bytes.length; i += 255) {
    data[p++] = Math.min(255, bytes.length - i);
    data.set(bytes.slice(i, i + 255), p);
    p += 255;
  }
  return data;
}
function indexed(frame: Uint8Array) {
  const colors = new Map<number, number>(),
    indices = new Uint8Array(frame.length / 4);
  const key = (i: number) =>
    (frame[i] << 16) | (frame[i + 1] << 8) | frame[i + 2];
  const transparent = frame.some((x, i) => i % 4 === 3 && x < 128);
  if (transparent) colors.set(-1, 0);
  for (let i = 0; i < frame.length && colors.size <= 256; i += 4) {
    const k = frame[i + 3] < 128 ? -1 : key(i);
    if (!colors.has(k)) colors.set(k, colors.size);
  }
  const min = Math.max(2, Math.min(8, Math.ceil(Math.log2(colors.size))));
  const palette = Buffer.alloc(3 << min);
  if (colors.size <= 256) {
    for (const [rgb, index] of colors)
      if (rgb !== -1) palette.writeUIntBE(rgb, index * 3, 3);
    for (let i = 0; i < indices.length; i++)
      indices[i] = colors.get(frame[4 * i + 3] < 128 ? -1 : key(i * 4))!;
  } else {
    for (let i = 0; i < 256; i++) {
      palette[i * 3] = Math.round((255 * (i >> 5)) / 7);
      palette[i * 3 + 1] = Math.round((255 * ((i >> 2) & 7)) / 7);
      palette[i * 3 + 2] = (i & 3) * 85;
    }
    for (let i = 0; i < indices.length; i++) {
      const p = i * 4;
      const c =
        (Math.round((frame[p] * 7) / 255) << 5) |
        (Math.round((frame[p + 1] * 7) / 255) << 2) |
        Math.round((frame[p + 2] * 3) / 255);
      indices[i] = frame[p + 3] < 128 ? 0 : transparent && c === 0 ? 4 : c;
    }
  }
  return { palette, indices, transparent, min };
}
export function writeGif(v: Video, loop = 0) {
  integer(loop, "GIF loop count", 65535, -1);
  const head = Buffer.alloc(13);
  head.write("GIF89a");
  head.writeUInt16LE(v.width, 6);
  head.writeUInt16LE(v.height, 8);
  const parts = [head];
  if (loop >= 0)
    parts.push(
      Buffer.from([33, 255, 11]),
      Buffer.from("NETSCAPE2.0"),
      Buffer.from([3, 1, loop & 255, loop >> 8, 0]),
    );
  const clock = new FrameClock();
  let written = 0;
  for (let i = 0; i < v.frames.length; i++) {
    const { palette, indices, transparent, min } = indexed(v.frames[i]);
    const elapsed = clock.advance(100 * (v.durations?.[i] ?? 1 / v.frameRate));
    const delay = Math.max(1, Math.round(elapsed + 1e-9) - written);
    option(delay <= 65535, "GIF frame duration exceeds 655.35 seconds");
    written += delay;
    const control = Buffer.from([
      33,
      249,
      4,
      8 + Number(transparent),
      delay & 255,
      delay >> 8,
      0,
      0,
    ]);
    const desc = Buffer.alloc(10);
    desc[0] = 44;
    desc.writeUInt16LE(v.width, 5);
    desc.writeUInt16LE(v.height, 7);
    desc[9] = 128 + min - 1;
    parts.push(control, desc, palette, compress(indices, min));
  }
  parts.push(Buffer.from([59]));
  return Buffer.concat(parts);
}
