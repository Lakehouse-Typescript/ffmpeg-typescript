import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { MediaError, option } from "./core.js";
import type { OutputFiles } from "./command.js";

export class LocalFiles {
  private sources = new Set<string>();
  private stdin?: Buffer;
  read(name: string) {
    if (name === "-") return (this.stdin ??= readFileSync(0));
    if (!existsSync(name)) return undefined;
    const stat = statSync(name);
    this.sources.add(stat.dev + ":" + stat.ino);
    return readFileSync(name);
  }
  write(outputs: OutputFiles, overwrite: boolean) {
    const paths = new Set<string>();
    for (const name of Object.keys(outputs)) {
      if (name === "-") continue;
      let target = join(realpathSync(dirname(name)), basename(name));
      if (existsSync(name)) {
        const stat = statSync(name);
        target = stat.dev + ":" + stat.ino;
        option(
          !this.sources.has(target),
          `Output would overwrite an input: ${name}`,
        );
        option(stat.isFile(), `Expected a regular output file: ${name}`);
        if (!overwrite)
          throw new MediaError(
            "EXISTS",
            `File exists: ${name}. Use -y to overwrite.`,
          );
      }
      option(!paths.has(target), `Duplicate output path: ${name}`);
      paths.add(target);
    }
    for (const [name, data] of Object.entries(outputs)) {
      if (name === "-") process.stdout.write(data);
      else writeFileSync(name, data, { flag: overwrite ? "w" : "wx" });
    }
  }
}
export function main(tool: string, run: (io: LocalFiles) => void) {
  try {
    run(new LocalFiles());
  } catch (error) {
    console.error(
      tool + ": " + (error instanceof Error ? error.message : String(error)),
    );
    if (
      error instanceof MediaError &&
      (error.code === "INVALID_ARGUMENT" || error.code === "UNSUPPORTED") &&
      !error.message.includes("for help")
    ) {
      console.error(`Run ${tool} --help for usage.`);
    }
    process.exitCode = 1;
  }
}
