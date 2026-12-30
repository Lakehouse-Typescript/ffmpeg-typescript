#!/usr/bin/env node
import { execute } from "./command.js";
import { main } from "./files.js";

const invokedName = process.argv[1]?.split(/[\\/]/).pop();
const cliName = invokedName === "ffmpeg-typescript" ? invokedName : "ffmpeg-ts";

main(cliName, (io) => {
  const { files, overwrite } = execute(process.argv.slice(2), io, cliName);
  io.write(files, overwrite);
});
