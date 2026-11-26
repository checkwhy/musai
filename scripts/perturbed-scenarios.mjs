#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Each perturbation appends its bytes to a copy of `node`, so every receipt id changes. */
const perturbations = process.argv.length > 2 ? process.argv.slice(2) : ["a", "bc"];
const suites = [
  ["--filter", "@musai/scenarios", "test"],
  ["--filter", "@musai/distribution", "exec", "vitest", "run", "test/brief.test.ts"],
];
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scratch = mkdtempSync(join(tmpdir(), "musai-perturbed-"));
let status = 0;
try {
  for (const [at, bytes] of perturbations.entries()) {
    const bin = join(scratch, String(at));
    mkdirSync(bin);
    const copy = join(bin, process.platform === "win32" ? "node.exe" : "node");
    copyFileSync(process.execPath, copy);
    appendFileSync(copy, bytes);
    for (const name of readdirSync(dirname(process.execPath))) {
      if (join(dirname(process.execPath), name) !== process.execPath) {
        symlinkSync(join(dirname(process.execPath), name), join(bin, name));
      }
    }
    for (const command of suites) {
      const run = spawnSync("pnpm", command, {
        cwd: root,
        stdio: "inherit",
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env["PATH"]}` },
      });
      process.stdout.write(`perturbation ${JSON.stringify(bytes)} ${command.join(" ")}: exit ${run.status}\n`);
      status ||= run.status ?? 1;
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(status);
