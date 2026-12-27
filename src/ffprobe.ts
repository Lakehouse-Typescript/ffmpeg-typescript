#!/usr/bin/env node
import { inspectCommand } from "./probe-command.js";
import { main } from "./files.js";
main("ffprobe-ts", (io) =>
  process.stdout.write(inspectCommand(process.argv.slice(2), io)),
);
