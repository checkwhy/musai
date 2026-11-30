#!/usr/bin/env node
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLONE_CLI = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "packages",
  "distribution",
  "dist",
  "bin",
  "cli.js",
);

const INSTALL = "npm install -g checkwhy";

function reachable(path, mode = constants.R_OK) {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

/** The musai to run: one named by MUSAI_CLI, the clone this plugin sits in, else the one on PATH. */
function musai() {
  const named = process.env.MUSAI_CLI;
  if (named !== undefined && named !== "") {
    return named.endsWith(".js") ? [process.execPath, named] : [named];
  }
  if (reachable(CLONE_CLI)) {
    return [process.execPath, CLONE_CLI];
  }
  const names = process.platform === "win32" ? ["musai.cmd", "musai.exe"] : ["musai"];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const name of names) {
      if (reachable(join(dir, name), constants.X_OK)) {
        return [join(dir, name)];
      }
    }
  }
  return undefined;
}

const args = process.argv.slice(2);
const found = musai();
if (found === undefined) {
  // A hook that finds no musai lets the session go on, and says so once, where it starts.
  if (args[0] === "lab" && args[1] === "hook") {
    const message = `musai is not installed on this machine, so its hooks check nothing: ${INSTALL}`;
    process.stdout.write(args[2] === "session-start" ? `${JSON.stringify({ systemMessage: message })}\n` : "{}\n");
    process.exit(0);
  }
  process.stderr.write(`musai is not installed on this machine: ${INSTALL}\n`);
  process.exit(127);
}
const [program, ...leading] = found;
const child = spawn(program, [...leading, ...args], {
  stdio: "inherit",
  shell: process.platform === "win32" && program.endsWith(".cmd"),
});
child.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 1 : 128)));
