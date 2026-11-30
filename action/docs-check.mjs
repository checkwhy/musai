#!/usr/bin/env node
import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const STATES = ["holds", "fails", "open"];

/** @typedef {{ target?: string, state: string, step: string, claim?: string, said?: string[], rerun?: string }} Checked */
/** @typedef {{ file: string, line: number, lang: string, statement: string, code: string, checks: Checked[] }} Row */
/** @typedef {{ label: string, pages: number, examples: Row[], counts: Record<string, number> }} Docs */

/** The sentences a known-failures file names, one a line; blank lines and `#` comments are skipped.
 * @param {string} text */
export function knownOf(text) {
  return new Set(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#")),
  );
}

/** Each example that fails where its page says it runs, on each target, less those known to.
 * @param {Docs} docs @param {Set<string>} known */
export function breaksOf(docs, known) {
  return docs.examples.flatMap((row) =>
    known.has(row.statement)
      ? []
      : row.checks.filter((check) => check.state === "fails").map((check) => ({ row, check })),
  );
}

/** A workflow command escapes its message's newlines and percent signs, and a property's commas too.
 * @param {string} text @param {boolean} property */
function escaped(text, property) {
  const message = text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return property ? message.replaceAll(":", "%3A").replaceAll(",", "%2C") : message;
}

/** One error annotation per break, on the example's first line, with what the runner said.
 * @param {ReturnType<typeof breaksOf>} breaks */
export function annotationsOf(breaks) {
  return breaks.map(({ row, check }) => {
    const on = check.target === undefined ? "" : ` on ${check.target}`;
    const title = escaped(`${row.lang} example fails${on}`, true);
    const said = (check.said ?? []).join("\n");
    return `::error file=${escaped(row.file, true)},line=${row.line},title=${title}::${escaped(`${said}\n${check.claim === undefined ? `step ${check.step}` : `musai why ${check.claim}`}`, false)}`;
  });
}

/** The job summary: the tally, then each break with the sentence that would mark it known.
 * @param {Docs} docs @param {ReturnType<typeof breaksOf>} breaks @param {Set<string>} known */
export function summaryOf(docs, breaks, known) {
  const knownFailing = docs.examples.filter(
    (row) => known.has(row.statement) && row.checks.some((check) => check.state === "fails"),
  ).length;
  const lines = [
    "## Documentation examples",
    "",
    `${docs.examples.length} examples on ${docs.pages} pages: ${STATES.filter((state) => (docs.counts[state] ?? 0) > 0)
      .map((state) => `${docs.counts[state]} ${state}`)
      .join(", ")}.`,
    `${breaks.length === 0 ? "No example breaks" : `${breaks.length} break${breaks.length === 1 ? "" : "s"}`}; ${knownFailing} known to fail; open examples (the runner could not tell) are not reported.`,
  ];
  for (const { row, check } of breaks) {
    const on = check.target === undefined ? "" : ` on ${check.target}`;
    lines.push(
      "",
      `### ${row.file}:${row.line}${on}`,
      "",
      "```text",
      ...(check.said ?? []),
      "```",
      "",
      ...(check.claim !== undefined
        ? [`Receipt: \`musai why ${check.claim}\`.`, ""]
        : check.rerun === undefined
          ? []
          : ["To see it again, run:", "", "```sh", check.rerun, "```", ""]),
      "Known noise? Add this line to the known file:",
      "",
      "```text",
      row.statement,
      "```",
    );
  }
  return `${lines.join("\n")}\n`;
}

/** @param {string} name */
function listed(name) {
  const value = process.env[name];
  return value === undefined || value.trim() === "" ? [] : /** @type {string[]} */ (JSON.parse(value));
}

/** The docs tree's examples as `musai docs` answers them, each run only where the workspace holds
 * no step for it as it stands; the action's inputs arrive as environment variables.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @returns {Promise<Docs>} */
export async function docsOf(cwd, env = process.env) {
  const runner = listed("RUNNER");
  if (runner.length === 0) {
    throw new Error("refusing to check the docs: RUNNER, the runner's command as a JSON array, is unset");
  }
  await run("musai", ["init", "."], { cwd, env }).catch(() => undefined);
  const flags = [
    ...listed("DOCS").flatMap((path) => ["--in", path]),
    ...listed("LANGS").flatMap((lang) => ["--lang", lang]),
    ...listed("TARGETS").flatMap((target) => ["--targets", target]),
    ...listed("INPUTS").flatMap((input) => ["--input", input]),
    ...listed("TOOLS").flatMap((tool) => ["--tool", tool]),
    ...listed("READS").flatMap((read) => ["--reads", read]),
  ];
  return JSON.parse(
    await run("musai", ["docs", ...flags, "--json", "--", ...runner], { cwd, env, maxBuffer: 256 * 1024 * 1024 }).then(
      ({ stdout }) => stdout,
      (failed) => failed.stdout,
    ),
  );
}

async function main() {
  const cwd = resolve(process.env.WORKSPACE ?? ".");
  const docs = await docsOf(cwd);
  const knownFile = process.env.KNOWN;
  const known = knownOf(knownFile ? await readFile(resolve(cwd, knownFile), "utf8").catch(() => "") : "");
  const breaks = breaksOf(docs, known);
  process.stdout.write(`${annotationsOf(breaks).join("\n")}${breaks.length === 0 ? "" : "\n"}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryOf(docs, breaks, known));
  }
  process.exitCode = breaks.length === 0 ? 0 : 7;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
