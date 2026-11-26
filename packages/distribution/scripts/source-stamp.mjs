import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** What a build reads from a checkout: every package and the lockfile. */
const BUILT_FROM = ["packages", "pnpm-lock.yaml"];

function git(checkout, args) {
  const result = spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

/** The checkout's commit and a digest of what a build would read from it, uncommitted edits
 * included; `null` outside a git checkout, as in an installed package. */
export function sourceStamp(checkout) {
  const heads = git(checkout, ["rev-parse", "HEAD", ...BUILT_FROM.map((path) => `HEAD:${path}`)]);
  const status = git(checkout, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...BUILT_FROM]);
  if (heads === null || status === null) {
    return null;
  }
  const [commit, ...trees] = heads.trim().split("\n");
  const entries = status.split("\0").filter((entry) => entry.length > 0);
  const changed = [];
  for (let at = 0; at < entries.length; at++) {
    const path = entries[at].slice(3);
    // A rename's entry is followed by the path it was renamed from.
    if (entries[at][0] === "R" || entries[at][0] === "C") {
      at++;
    }
    const file = join(checkout, path);
    const content = existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "gone";
    changed.push([path, content]);
  }
  changed.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const stamp = createHash("sha256").update(JSON.stringify({ trees, changed })).digest("hex");
  return { commit, stamp, uncommitted: changed.length };
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.stdout.write(`${JSON.stringify(sourceStamp(process.argv[2] ?? process.cwd()))}\n`);
}
