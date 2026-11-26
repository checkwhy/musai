#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { keepFresh, musai, readConfig } from "./fresh.mjs";

function input() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return {};
  }
}

function answer(hookEventName, additionalContext) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }));
}

const event = input();
const root = process.env.CLAUDE_PROJECT_DIR ?? event.cwd ?? process.cwd();
const config = readConfig(root);
if (config === null) {
  process.exit(0);
}
if (event.hook_event_name === "SessionStart") {
  const notes = keepFresh(root);
  if (notes.length > 0) {
    answer("SessionStart", notes.join("\n"));
  }
  process.exit(0);
}
const edited = event.tool_input?.file_path ?? event.tool_input?.notebook_path;
if (typeof edited !== "string") {
  process.exit(0);
}
const path = relative(root, isAbsolute(edited) ? edited : join(root, edited));
const top = path.split(sep)[0];
const canonFile = path.endsWith(".canon") || (path.endsWith(".md") && top === "canon");
const proposal = path.endsWith(".md") && top === "proposed";
if (!canonFile && !proposal) {
  process.exit(0);
}
const notes = keepFresh(root);
const { world } = readConfig(root);
// A proposal builds on the ones numbered before it, as they will land in that order.
const before = proposal
  ? readdirSync(join(root, "proposed"))
      .filter((name) => name.endsWith(".md") && join("proposed", name) < path)
      .sort()
      .map((name) => join("proposed", name))
  : [];
const added = proposal || top !== "canon" ? [...before, path] : [];
const sources = ["--sources", "canon", ...added.flatMap((each) => ["--sources", each])];
const built = musai(root, ["musai.world", "build", "--world", world, ...sources]);
const context =
  "musai built the world " +
  world +
  " after this edit (" +
  ["build", ...sources].join(" ") +
  ", exit " +
  built.status +
  "):\n" +
  built.output;
answer("PostToolUse", [...notes, context].join("\n"));
