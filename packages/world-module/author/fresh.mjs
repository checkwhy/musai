import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const checkout = resolve(here, "..", "..", "..");
export const cli = join(checkout, "packages", "distribution", "dist", "bin", "cli.js");
export const setupScript = join(here, "setup.mjs");
const artefacts = join(checkout, "packages", "distribution", "dist", "artefacts");
const WORLD_MODULES = ["musai.world", "musai.story"];

/** The distribution's own reading of what a build would read from the checkout. */
function sourceStamp() {
  const script = join(checkout, "packages", "distribution", "scripts", "source-stamp.mjs");
  const result = spawnSync(process.execPath, [script, checkout], { encoding: "utf8" });
  return result.status === 0 ? JSON.parse(result.stdout) : null;
}

export function quoted(path) {
  return /^[\w./:@+-]+$/.test(path) ? path : '"' + path.replace(/(["\\$`])/g, "\\$1") + '"';
}

export function configPath(folder) {
  return join(folder, ".claude", "musai-world.json");
}

export function readConfig(folder) {
  const path = configPath(folder);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** Runs the CLI in a world folder, under the folder's own workspace whatever the shell names. */
export function musai(folder, args) {
  const env = { ...process.env };
  delete env.MUSAI_WORKSPACE;
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: folder, env, encoding: "utf8" });
  return { status: result.status, output: ((result.stdout ?? "") + (result.stderr ?? "")).trim() };
}

/** What the built modules and skill a folder installs amount to: it moves whenever a build does. */
export function buildStamp() {
  const hash = createHash("sha256");
  for (const dir of ["", "world", "story"]) {
    for (const file of ["install.json", "manifest.json"]) {
      const path = join(artefacts, dir, file);
      hash.update(existsSync(path) ? readFileSync(path) : "absent");
    }
  }
  return hash.digest("hex");
}

/** Whether the build in `dist/` is behind the checkout it was built from, and by how much. */
export function buildBehindSource() {
  const live = sourceStamp();
  if (live === null) {
    return null;
  }
  const builtPath = join(artefacts, "source.json");
  const built = existsSync(builtPath) ? JSON.parse(readFileSync(builtPath, "utf8")) : null;
  if (built !== null && built.stamp === live.stamp) {
    return null;
  }
  const at =
    live.commit.slice(0, 9) + (live.uncommitted > 0 ? " with " + live.uncommitted + " uncommitted changes" : "");
  return built === null || built.commit === undefined
    ? "musai in " + checkout + " is not built from its checkout (" + at + ")"
    : "musai in " + checkout + " is built from " + built.commit.slice(0, 9) + ", and its checkout reads " + at;
}

/** How many commits the checkout's branch is behind its upstream, as last fetched. */
export function commitsBehind() {
  const result = spawnSync("git", ["-C", checkout, "rev-list", "--count", "HEAD..@{upstream}"], { encoding: "utf8" });
  return result.status === 0 ? Number(result.stdout.trim()) : 0;
}

/** Installs this build's modules and skill into a world folder and records which build that was. */
export function install(folder, world) {
  const installed = musai(folder, ["init", ".", ...WORLD_MODULES.flatMap((name) => ["--modules", name])]);
  if (installed.status !== 0) {
    return { ok: false, said: installed.output };
  }
  const skill = join(folder, ".claude", "skills", "musai-world");
  rmSync(skill, { recursive: true, force: true });
  mkdirSync(skill, { recursive: true });
  cpSync(join(here, "skill"), skill, { recursive: true });
  const config = { world, cli, checkout, build: buildStamp() };
  writeFileSync(configPath(folder), JSON.stringify(config, null, 2) + "\n");
  const line = installed.output.split("\n").find((each) => each.startsWith("installed this build's"));
  return { ok: true, said: line ?? "" };
}

/** Brings a world folder to the build it runs, and names every way what runs lags the checkout. */
export function keepFresh(folder) {
  const config = readConfig(folder);
  const notes = [];
  const update = "node " + quoted(setupScript) + " " + quoted(folder) + " --pull";
  const behindSource = buildBehindSource();
  if (behindSource !== null) {
    notes.push("STALE: " + behindSource + ", so what runs here is not what the checkout holds. Run `" + update + "`.");
  }
  const behind = commitsBehind();
  if (behind > 0) {
    notes.push(
      "musai's checkout is " + behind + " commits behind its upstream as last fetched; `" + update + "` updates it.",
    );
  }
  if (config !== null && config.build !== buildStamp()) {
    const done = install(folder, config.world);
    notes.push(
      done.ok
        ? "musai here was brought to the build in " + checkout + (done.said === "" ? "" : ": " + done.said) + "."
        : "STALE: musai here could not be brought to the build in " + checkout + ":\n" + done.said,
    );
  }
  return notes;
}
