import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
const cwd = mkdtempSync(join(tmpdir(), "ffmpeg-typescript-install-"));
function run(file, args, options = {}) {
  return execFileSync(file, args, { cwd, encoding: "utf8", ...options });
}
try {
  const archive = execFileSync(
    "npm",
    ["pack", "--silent", "--pack-destination", cwd],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .at(-1);
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-fund",
    "--no-audit",
    "--offline",
    join(cwd, archive),
    "@types/node@>=22.15",
  ]);
  const root = join(cwd, "node_modules/ffmpeg-typescript");
  assert.equal(
    readFileSync(join(root, "GUIDE.md"), "utf8"),
    readFileSync("GUIDE.md", "utf8"),
  );
  const cli = (name) => join(cwd, "node_modules/.bin", name);
  const env = {
    ...process.env,
    PATH:
      join(cwd, "node_modules/.bin") + ":" + resolve(process.execPath, ".."),
  };
  const source = readFileSync("test/types.ts", "utf8").replace(
    "../src/index.js",
    "ffmpeg-typescript",
  );
  writeFileSync(join(cwd, "consumer.ts"), source);
  writeFileSync(
    join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2023",
        module: "NodeNext",
        types: ["node"],
        noEmit: true,
      },
      files: ["consumer.ts"],
    }),
  );
  run(resolve("node_modules/.bin/tsc"), ["-p", "tsconfig.json"]);
  const demo = run(
    process.execPath,
    [join(root, "examples/convert.mjs"), "media"],
    { env },
  );
  assert.match(demo, /bars.mp4 +h264\+pcm_s16le +2.000000/);
  assert.match(
    run(cli("ffmpeg-typescript"), ["-version"], { env }),
    /ffmpeg-typescript/,
  );
  run(
    cli("ffmpeg-ts"),
    ["-i", "media/bars.mp4", "-vf", "scale=80:-2", "-frames:v", "1", "one.png"],
    { env },
  );
  const result = JSON.parse(
    run(cli("ffprobe-ts"), ["-of", "json", "-show_streams", "one.png"], {
      env,
    }),
  );
  assert.equal(result.streams[0].width, 80);
  assert.equal(result.streams[0].height, 46);
  console.log(
    "Installed " +
      archive +
      " offline. Public types, example and all three executable names passed.",
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
