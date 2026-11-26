#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBehindSource,
  checkout,
  cli,
  commitsBehind,
  install,
  musai,
  quoted,
  readConfig,
  setupScript,
} from "./fresh.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const hook = join(here, "hook.mjs");

function usage() {
  return [
    "usage: node packages/world-module/author/setup.mjs <folder> [--world <name>] [--pull] [--no-build]",
    "",
    "Makes <folder> a world a Claude Code session builds with musai: a workspace holding this build's",
    "world and story modules, the musai-world skill, a CLAUDE.md, hooks that keep the folder on this",
    "build and build the world after each canon edit, and the folders canon/, proposed/, draft/ and",
    "notes/. --world names the world the first time; after that the folder remembers it.",
    "",
    "Run it again to update: with --pull it first fast-forwards musai's checkout, then it builds musai",
    "wherever the build is behind the checkout (never, with --no-build), and installs that build. It",
    "leaves your CLAUDE.md and canon as they are.",
  ].join("\n");
}

/** Instructions for a newer setup reach older checkouts, so a refusal says how to update. */
function refuse(why) {
  console.error(why + "\n\n" + usage());
  console.error(
    "\nIf the instructions you follow name a flag this setup lacks, pull musai first: git -C " +
      quoted(checkout) +
      " pull",
  );
  process.exit(2);
}

function argsOf(argv) {
  let folder = null;
  let world = null;
  let pull = false;
  let build = true;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--world" && argv[index + 1] !== undefined) {
      world = argv[++index];
    } else if (arg === "--pull") {
      pull = true;
    } else if (arg === "--no-build") {
      build = false;
    } else if (!arg.startsWith("-") && folder === null) {
      folder = resolve(arg);
    } else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    } else {
      refuse(arg.startsWith("-") ? "this setup knows no " + arg : "one folder only, and " + arg + " is a second");
    }
  }
  world ??= folder === null ? null : (readConfig(folder)?.world ?? null);
  if (folder === null) {
    refuse("name the world's folder");
  }
  if (world === null || !/^[\w-]+$/.test(world)) {
    refuse(
      world === null ? "this folder holds no world yet: name it with --world <name>" : world + " is no world name",
    );
  }
  return { folder, world, pull, build };
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Runs a step in musai's checkout with its output shown, failing setup where the step fails. */
function inCheckout(command, args) {
  console.log("$ " + [command, ...args].join(" ") + "   (in " + checkout + ")");
  // pnpm is a .cmd on Windows, which only a shell runs.
  const result = spawnSync(command, args, { cwd: checkout, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) {
    fail(command + " " + args.join(" ") + " exited " + (result.status ?? result.error?.message));
  }
}

function writeOnce(path, text, made) {
  if (!existsSync(path)) {
    writeFileSync(path, text);
    made.push(path);
  }
}

/** Adds the hooks and the musai permission to a settings file, keeping all else it holds. */
function settingsWith(path, command, allow) {
  const settings = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  settings.permissions ??= {};
  settings.permissions.allow ??= [];
  if (!settings.permissions.allow.includes(allow)) {
    settings.permissions.allow.push(allow);
  }
  settings.hooks ??= {};
  const ours = (entry) => entry.hooks?.some((each) => each.command?.includes("world-module/author/hook.mjs"));
  for (const [event, matcher] of [
    ["SessionStart", "startup|resume|clear|compact"],
    ["PostToolUse", "Edit|Write|MultiEdit"],
  ]) {
    settings.hooks[event] = [
      ...(settings.hooks[event] ?? []).filter((entry) => !ours(entry)),
      { matcher, hooks: [{ type: "command", command, timeout: 120 }] },
    ];
  }
  return JSON.stringify(settings, null, 2) + "\n";
}

const { folder, world, pull, build } = argsOf(process.argv.slice(2));

if (pull) {
  inCheckout("git", ["pull", "--ff-only"]);
} else if (commitsBehind() > 0) {
  console.log("musai's checkout is " + commitsBehind() + " commits behind its upstream; --pull updates it.");
}
const behind = existsSync(cli) ? buildBehindSource() : "musai in " + checkout + " is not built";
if (behind !== null && !build) {
  console.log(behind + "; installing the build as it stands.");
} else if (behind !== null) {
  console.log(behind + ": building it.");
  inCheckout("pnpm", ["install", "--frozen-lockfile"]);
  inCheckout("pnpm", ["build"]);
}

mkdirSync(folder, { recursive: true });
const installed = install(folder, world);
if (!installed.ok) {
  fail("musai init in " + folder + " failed:\n" + installed.said);
}
const command = "node " + quoted(cli);
const settings = join(folder, ".claude", "settings.json");
writeFileSync(settings, settingsWith(settings, "node " + quoted(hook), "Bash(" + command + ":*)"));

const made = [];
for (const dir of ["canon", "proposed", "draft", "notes"]) {
  mkdirSync(join(folder, dir), { recursive: true });
}
const template = readFileSync(join(here, "template", "CLAUDE.md"), "utf8")
  .replaceAll("{{world}}", world)
  .replaceAll("{{musai}}", command)
  .replaceAll("{{setup}}", "node " + quoted(setupScript) + " . --pull")
  .replaceAll("{{turns}}", "node " + quoted(join(here, "turns.mjs")));
writeOnce(join(folder, "CLAUDE.md"), template, made);
writeOnce(
  join(folder, "canon", world + ".canon"),
  "world " + world + "\n\n# Declared and agreed. Proposals wait in proposed/ until the author says yes.\n",
  made,
);
writeOnce(join(folder, "notes", "questions.md"), "# Open questions\n\nWhat the sources say two ways.\n", made);

const built = musai(folder, ["musai.world", "build", "--world", world, "--sources", "canon"]);
console.log("The world " + world + " is ready in " + folder);
for (const path of made) {
  console.log("  made " + path);
}
console.log("  on the build of " + checkout + (installed.said === "" ? "" : "; " + installed.said));
console.log("");
console.log(built.output.split("\n")[0]);
console.log("");
console.log(
  "Next: put the draft in " + join(folder, "draft") + ", then run claude in " + folder + ", the world's folder.",
);
