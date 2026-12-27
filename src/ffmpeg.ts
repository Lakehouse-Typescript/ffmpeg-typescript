#!/usr/bin/env node
import { execute } from "./command.js";
import { main } from "./files.js";
main("ffmpeg-ts", (io) => {
  const { files, overwrite } = execute(process.argv.slice(2), io);
  io.write(files, overwrite);
});
