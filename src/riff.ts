import { check } from "./core.js";
export function chunk(id: string, data: Buffer, big = false) {
  const head = Buffer.alloc(8);
  head.write(id, 0, 4, "latin1");
  if (big) head.writeUInt32BE(data.length, 4);
  else head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}
export function list(type: string, ...chunks: Buffer[]) {
  return chunk("LIST", Buffer.concat([Buffer.from(type), ...chunks]));
}
export function* chunks(data: Buffer, start = 0, big = false) {
  for (let i = start; i < data.length;) {
    check(i + 8 <= data.length, "Incomplete chunk header");
    const id = data.toString("latin1", i, i + 4);
    let size = big ? data.readUInt32BE(i + 4) : data.readUInt32LE(i + 4);
    i += 8;
    if (id === "data" && size === 0xffffffff) size = data.length - i;
    check(i + size <= data.length, `Truncated ${id} chunk`);
    yield { id, body: data.subarray(i, i + size) };
    i += size + (size & 1);
  }
}
export function container(data: Buffer, type: string, big = false) {
  check(
    data.length >= 12 &&
      data.toString("latin1", 0, 4) === (big ? "FORM" : "RIFF") &&
      data.toString("latin1", 8, 12) === type,
    `Expected ${type} file`,
  );
  const size = big ? data.readUInt32BE(4) : data.readUInt32LE(4);
  if (size === 0xffffffff) return data.subarray(12);
  check(size >= 4 && size + 8 <= data.length, `Truncated ${type} file`);
  return data.subarray(12, size + 8);
}
const keys: Record<string, string> = {
  INAM: "title",
  IART: "artist",
  IPRD: "album",
  ICMT: "comment",
  ICRD: "date",
  IGNR: "genre",
  ITRK: "track",
  ISFT: "encoder",
  ICOP: "copyright",
};
export function readInfo(body: Buffer, tags: Record<string, string>) {
  if (body.toString("latin1", 0, 4) !== "INFO") return;
  for (const { id, body: value } of chunks(body, 4))
    tags[keys[id] ?? id] = value.toString().replace(/\0+$/, "");
}
export function writeInfo(metadata: Record<string, string> = {}) {
  const parts = Object.entries(metadata).flatMap(([key, value]) => {
    const id =
      Object.keys(keys).find((k) => keys[k] === key.toLowerCase()) ??
      (/^[A-Z0-9]{4}$/.test(key) ? key : undefined);
    return id && value ? [chunk(id, Buffer.from(value + "\0"))] : [];
  });
  return parts.length ? list("INFO", ...parts) : Buffer.alloc(0);
}
