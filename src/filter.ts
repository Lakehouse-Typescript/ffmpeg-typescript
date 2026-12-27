import { integer, option, unsupported } from "./core.js";

export function number(value: string | number, label = "Value") {
  const n = Number(value);
  option(
    String(value).trim() !== "" && Number.isFinite(n),
    `${label} must be a number`,
  );
  return n;
}
export function dimensions(value: string): [number, number] {
  const presets: Record<string, string> = {
    vga: "640x480",
    qvga: "320x240",
    hd720: "1280x720",
    hd1080: "1920x1080",
    uhd2160: "3840x2160",
  };
  const m = /^(\d+)[xX](\d+)$/.exec(presets[value] ?? value);
  option(m, `Invalid video size ${value}`);
  return [integer(+m[1], "Width", 65535), integer(+m[2], "Height", 65535)];
}
export class Filter {
  readonly name: string;
  private args = new Map<string, string>();
  constructor(text: string) {
    const eq = text.indexOf("=");
    this.name = (eq < 0 ? text : text.slice(0, eq)).trim();
    if (eq < 0) return;
    let pos = 0;
    for (const token of text.slice(eq + 1).split(":")) {
      const split = token.indexOf("=");
      const key = split < 0 ? String(pos++) : token.slice(0, split).trim();
      const value = (split < 0 ? token : token.slice(split + 1)).trim();
      option(
        key && value && !this.args.has(key),
        `Invalid argument ${token} for ${this.name}`,
      );
      this.args.set(key, value);
    }
  }
  get(keys: string, fallback = "") {
    for (const key of keys.split("|")) {
      const item = this.args.get(key);
      if (item !== undefined) {
        this.args.delete(key);
        return item;
      }
    }
    return fallback;
  }
  num(keys: string, fallback?: number) {
    const value = this.get(keys);
    if (!value && fallback !== undefined) return fallback;
    return number(value, this.name + " " + keys.split("|")[0]);
  }
  finish() {
    if (this.args.size)
      unsupported(
        `Unsupported option ${this.args.keys().next().value} for ${this.name}`,
      );
  }
}
export function chain<T>(
  source: T,
  filters: string,
  apply: (data: T, filter: Filter) => T,
): T {
  let result = source;
  for (const text of filters.split(",")) {
    const filter = new Filter(text.trim());
    result = apply(result, filter);
    filter.finish();
  }
  return result;
}
