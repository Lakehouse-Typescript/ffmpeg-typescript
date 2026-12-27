import {
  byte,
  check,
  option,
  pixelFormats,
  rate,
  ratio,
  unsupported,
  videoSize,
  type InputOptions,
  type PixelFormat,
  type Video,
} from "./core.js";

export function pixel(value: string): PixelFormat {
  if (!(pixelFormats as readonly string[]).includes(value))
    unsupported(`Unsupported pixel format ${value}`);
  return value as PixelFormat;
}
const packed: Partial<Record<PixelFormat, number>> = {
  rgba: 4,
  bgra: 4,
  rgb24: 3,
  bgr24: 3,
  gray: 1,
};
function layout(width: number, height: number, fmt: PixelFormat) {
  videoSize(width, height);
  const dx = fmt === "yuv444p" ? 1 : 2,
    dy = fmt === "yuv420p" ? 2 : 1;
  const stride = Math.ceil(width / dx),
    plane = stride * Math.ceil(height / dy);
  const bpp = packed[pixel(fmt)] ?? 0,
    y = width * height;
  return { dx, dy, stride, plane, bpp, y, size: bpp ? y * bpp : y + 2 * plane };
}
export function unpack(
  data: Uint8Array,
  width: number,
  height: number,
  fmt: PixelFormat,
) {
  const { dx, dy, stride, plane, bpp, y, size } = layout(width, height, fmt);
  check(data.length === size, "Invalid pixel buffer length");
  if (fmt === "rgba") return new Uint8Array(data);
  const out = new Uint8Array(y * 4),
    bgr = fmt.startsWith("bgr");
  for (let i = 0; i < y; i++) {
    const p = i * 4,
      q = i * bpp;
    if (bpp === 1) out[p] = out[p + 1] = out[p + 2] = data[q];
    else if (bpp) {
      out[p] = data[q + (bgr ? 2 : 0)];
      out[p + 1] = data[q + 1];
      out[p + 2] = data[q + (bgr ? 0 : 2)];
    } else {
      const uv =
        y + Math.floor(i / width / dy) * stride + Math.floor((i % width) / dx);
      const l = 1.16438356 * (data[i] - 16),
        u = data[uv] - 128,
        v = data[uv + plane] - 128;
      out[p] = byte(l + 1.596027 * v);
      out[p + 1] = byte(l - 0.391762 * u - 0.812968 * v);
      out[p + 2] = byte(l + 2.017232 * u);
    }
    out[p + 3] = bpp === 4 ? data[q + 3] : 255;
  }
  return out;
}
export function pack(
  frame: Uint8Array,
  width: number,
  height: number,
  fmt: PixelFormat,
) {
  const target = layout(width, height, fmt);
  check(frame.length === target.y * 4, "Invalid RGBA buffer length");
  if (fmt === "rgba") return Buffer.from(frame);
  const out = Buffer.alloc(target.size);
  packInto(frame, width, height, fmt, target, out);
  return out;
}

function packInto(
  frame: Uint8Array,
  width: number,
  height: number,
  fmt: PixelFormat,
  target: ReturnType<typeof layout>,
  out: Buffer,
) {
  const { dx, dy, plane, bpp, y } = target;
  const bgr = fmt.startsWith("bgr");
  for (let i = 0; i < y; i++) {
    const p = i * 4,
      q = i * bpp,
      r = frame[p],
      g = frame[p + 1],
      b = frame[p + 2];
    if (bpp === 1) out[i] = byte(0.299 * r + 0.587 * g + 0.114 * b);
    else if (bpp) {
      out[q] = bgr ? b : r;
      out[q + 1] = g;
      out[q + 2] = bgr ? r : b;
      if (bpp === 4) out[q + 3] = frame[p + 3];
    } else out[i] = byte(16 + 0.256788 * r + 0.504129 * g + 0.097906 * b);
  }
  if (!bpp) {
    let uv = y;
    for (let j = 0; j < height; j += dy)
      for (let i = 0; i < width; i += dx) {
        let u = 0,
          v = 0,
          n = 0;
        for (let row = j; row < Math.min(j + dy, height); row++)
          for (let col = i; col < Math.min(i + dx, width); col++) {
            const p = 4 * (row * width + col),
              r = frame[p],
              g = frame[p + 1],
              b = frame[p + 2];
            u += -0.148223 * r - 0.290993 * g + 0.439216 * b;
            v += 0.439216 * r - 0.367788 * g - 0.071427 * b;
            n++;
          }
        out[uv] = byte(128 + u / n);
        out[uv + plane] = byte(128 + v / n);
        uv++;
      }
  }
}
const y4mNames: Partial<Record<PixelFormat, string>> = {
  gray: "mono",
  yuv420p: "420jpeg",
  yuv422p: "422",
  yuv444p: "444",
};
export function readVideo(
  data: Buffer,
  options: InputOptions,
  header: boolean,
  decodeFrames = true,
) {
  let { width, height, frameRate = 25, pixelFormat = "yuv420p" } = options;
  let pos = 0;
  function line() {
    const end = data.indexOf(10, pos);
    check(end >= pos && end - pos < 4096, "Invalid Y4M header");
    const text = data.toString("ascii", pos, end).trim();
    pos = end + 1;
    return text;
  }
  if (header) {
    const [magic, ...args] = line().split(/ +/);
    check(magic === "YUV4MPEG2", "Invalid Y4M signature");
    for (const arg of args) {
      const value = arg.slice(1);
      switch (arg[0]) {
        case "W":
          width = Number(value);
          break;
        case "H":
          height = Number(value);
          break;
        case "F":
          frameRate = rate(value.replace(":", "/"));
          break;
        case "C":
          if (/^420(jpeg|mpeg2|paldv)?$/.test(value)) pixelFormat = "yuv420p";
          else if (value === "422" || value === "444")
            pixelFormat = pixel("yuv" + value + "p");
          else if (value === "mono") pixelFormat = "gray";
          else unsupported(`Unsupported Y4M chroma ${value}`);
      }
    }
  }
  option(width && height, "Provide a video size");
  rate(frameRate);
  const { size } = layout(width, height, pixelFormat);
  const frames: Uint8Array[] = [];
  let count = 0;
  if (!header && !decodeFrames) {
    count = data.length / size;
    check(count > 0 && Number.isInteger(count), "Incomplete raw video frame");
    return { video: { width, height, frameRate, frames }, pixelFormat, count };
  }
  while (pos < data.length) {
    if (header) check(/^FRAME( |$)/.test(line()), "Invalid Y4M frame marker");
    check(pos + size <= data.length, "Incomplete video frame");
    count++;
    if (decodeFrames) {
      videoSize(width, height, count);
      frames.push(
        unpack(data.subarray(pos, pos + size), width, height, pixelFormat),
      );
    }
    pos += size;
  }
  check(count, "Empty video");
  return { video: { width, height, frameRate, frames }, pixelFormat, count };
}
export function writeVideo(v: Video, fmt: PixelFormat, header: boolean) {
  if (!header && fmt === "rgba") return Buffer.concat(v.frames);
  const target = layout(v.width, v.height, fmt);
  let prefix = "";
  if (header) {
    const chroma = y4mNames[fmt];
    option(chroma, "Y4M expects planar YUV or gray");
    prefix = `YUV4MPEG2 W${v.width} H${v.height} F${ratio(v.frameRate).join(":")} Ip A1:1 C${chroma}\n`;
  }
  const marker = header ? "FRAME\n" : "";
  const out = Buffer.alloc(
    prefix.length + (target.size + marker.length) * v.frames.length,
  );
  let offset = out.write(prefix);
  for (const frame of v.frames) {
    if (header) offset += out.write(marker, offset);
    packInto(
      frame,
      v.width,
      v.height,
      fmt,
      target,
      out.subarray(offset, offset + target.size),
    );
    offset += target.size;
  }
  return out;
}
