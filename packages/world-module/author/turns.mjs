#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

// A marker stands on a line of its own or before a colon, so a line of dialogue is never one.
const PROMPT = /^\s*(?:user prompt|you said|you|human|prompt|user)\s*(?::\s*(.*))?$/i;
const ANSWER = /^\s*(?:response|gemini said|chatgpt said|gemini|chatgpt|assistant|claude|model)\s*(?::\s*(.*))?$/i;

function usage() {
  return [
    "usage: node packages/world-module/author/turns.mjs <export> [--out <folder>] [--force]",
    "",
    "Splits a chat export (a PDF printed from the browser, saved HTML, or text) into turns, a",
    "prompt and its answer each, and writes the turn index skeleton of from-a-draft.md: with",
    "--out, <folder>/index.md and one <folder>/turns/NN.md per turn; without it, the index on",
    "stdout. A PDF needs pdftotext (poppler) on PATH. Lines every page repeats, such as a",
    "browser's header and footer, are dropped.",
  ].join("\n");
}

function argsOf(argv) {
  let file = null;
  let named = null;
  let out = null;
  let force = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--out" && argv[index + 1] !== undefined) {
      out = resolve(argv[++index]);
    } else if (arg === "--force") {
      force = true;
    } else if (!arg.startsWith("-") && file === null) {
      file = resolve(arg);
      named = arg;
    } else {
      console.error(usage());
      process.exit(arg === "--help" || arg === "-h" ? 0 : 2);
    }
  }
  if (file === null) {
    console.error(usage());
    process.exit(2);
  }
  return { file, named, out, force };
}

function textOf(file) {
  const suffix = extname(file).toLowerCase();
  if (suffix === ".pdf") {
    const result = spawnSync("pdftotext", [file, "-"], { encoding: "utf8", maxBuffer: 1 << 28 });
    if (result.error !== undefined) {
      console.error(
        "reading a PDF needs pdftotext on PATH (brew install poppler, apt install poppler-utils), " +
          "or save the export as text or HTML and pass that",
      );
      process.exit(2);
    }
    if (result.status !== 0) {
      console.error("pdftotext exited " + result.status + ":\n" + result.stderr);
      process.exit(1);
    }
    return result.stdout;
  }
  const text = readFileSync(file, "utf8");
  if (suffix === ".html" || suffix === ".htm") {
    return text
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|pre|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }
  return text;
}

/** Each line with the page it sits on; a form feed starts a page, as pdftotext writes them. */
function pagedLines(text) {
  const pages = text.split("\f");
  const shape = (line) => line.trim().replace(/\d+/g, "#");
  const seen = new Map();
  for (const page of pages) {
    for (const line of new Set(page.split("\n").map(shape))) {
      seen.set(line, (seen.get(line) ?? 0) + 1);
    }
  }
  // A line on most pages is the print's header or footer, not the chat.
  const repeated = (line) => pages.length > 2 && line !== "" && (seen.get(shape(line)) ?? 0) > pages.length / 2;
  return pages.flatMap((page, index) =>
    page
      .split("\n")
      .filter((line) => !repeated(line))
      .map((line) => ({ line, page: index + 1 })),
  );
}

function turnsOf(lines) {
  const turns = [];
  let part = null;
  for (const { line, page } of lines) {
    const prompt = PROMPT.exec(line);
    const answer = prompt === null ? ANSWER.exec(line) : null;
    if (prompt !== null && (part === null || part === "answer")) {
      turns.push({ page, prompt: [prompt[1] ?? ""], answer: [] });
      part = "prompt";
    } else if (answer !== null && part === "prompt") {
      turns[turns.length - 1].answer.push(answer[1] ?? "");
      part = "answer";
    } else if (part !== null) {
      turns[turns.length - 1][part].push(line);
    }
  }
  return turns.map((turn) => ({
    page: turn.page,
    prompt: turn.prompt.join("\n").trim(),
    answer: turn.answer.join("\n").trim(),
  }));
}

function clipped(text, length) {
  const flat = text.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
  return flat.length > length ? flat.slice(0, length - 1) + "…" : flat;
}

function indexOf(file, turns) {
  return [
    "# The draft, turn by turn",
    "",
    "From `" + file + "`: " + turns.length + " turns, a prompt and its answer each, in order.",
    "Fill in `kind` (direction, question, options, scene, redo, aside), what each turn settles or",
    "changes, and which earlier turn it revises. The prompt column is its opening words, a hint only.",
    "",
    "| Turn | p | Kind | Prompt opens with | Settles or changes | Revises |",
    "| --- | --- | --- | --- | --- | --- |",
    ...turns.map(
      (turn, index) => "| " + (index + 1) + " | " + turn.page + " |  | " + clipped(turn.prompt, 90) + " |  |  |",
    ),
    "",
  ].join("\n");
}

const { file, named, out, force } = argsOf(process.argv.slice(2));
const turns = turnsOf(pagedLines(textOf(file)));
if (turns.length === 0) {
  console.error("found no turn: no line opens with a prompt marker such as 'User prompt:', 'You said:' or 'Human:'");
  process.exit(1);
}
const index = indexOf(named, turns);
if (out === null) {
  process.stdout.write(index);
  process.exit(0);
}
const indexPath = join(out, "index.md");
if (existsSync(indexPath) && !force) {
  console.error(indexPath + " exists: pass --force to write over it");
  process.exit(2);
}
mkdirSync(join(out, "turns"), { recursive: true });
const width = String(turns.length).length;
turns.forEach((turn, index) => {
  const number = String(index + 1).padStart(Math.max(2, width), "0");
  writeFileSync(
    join(out, "turns", number + ".md"),
    "# Turn " +
      (index + 1) +
      ", page " +
      turn.page +
      "\n\n## Prompt\n\n" +
      turn.prompt +
      "\n\n## Answer\n\n" +
      turn.answer +
      "\n",
  );
});
writeFileSync(indexPath, index);
console.log("wrote " + indexPath + " and " + turns.length + " turn file(s) under " + join(out, "turns"));
