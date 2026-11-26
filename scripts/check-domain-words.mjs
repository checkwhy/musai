#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES } from "./package-roles.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const scanRoot = process.argv[2] ? resolve(process.argv[2]) : repoRoot;

// The kernel and the surfaces are generic over every domain; a distribution and a module are not.
const GENERIC_ROLES = new Set(["kernel-side", "surface"]);

/** One domain's words, each a whole word in a comment, a string or an identifier's parts. */
export const DOMAIN_WORDS = new Map([
  [
    "fiction",
    [
      "world",
      "worlds",
      "scene",
      "scenes",
      "canon",
      "story",
      "stories",
      "plot",
      "novel",
      "chapter",
      "chapters",
      "narrator",
      "fiction",
      "fictional",
      "manuscript",
      "moment",
      "moments",
      "knower",
      "knowers",
    ],
  ],
  ["forge", ["github", "gitlab", "bitbucket", "jira", "pull request", "pull requests"]],
]);

/** A word a kernel file may hold, with the reason it is no domain's. */
const ALLOWLIST = [
  {
    file: "packages/run/src/credentials.ts",
    word: "github",
    why: "a credential's shape is scrubbed from every receipt, whichever service issued it",
  },
];

const EXCLUDED_DIRECTORY_NAMES = new Set(["node_modules", "test", "dist"]);
const SOURCE_EXTENSIONS = [".ts", ".mts", ".mjs"];

/** The words of a text, with each identifier split at its case and its underscores.
 * @param {string} text */
export function wordsOf(text) {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word !== "");
}

/** Each domain word a line holds, as `domain: word`.
 * @param {string} line */
export function domainWordsIn(line) {
  const words = wordsOf(line);
  const joined = " " + words.join(" ") + " ";
  const found = [];
  for (const [domain, list] of DOMAIN_WORDS) {
    for (const word of list) {
      if (joined.includes(" " + word + " ")) {
        found.push({ domain, word });
      }
    }
  }
  return found;
}

/** @param {string} dir */
async function sourceFiles(dir) {
  /** @type {string[]} */
  const files = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !EXCLUDED_DIRECTORY_NAMES.has(entry.name)) {
      files.push(...(await sourceFiles(path)));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      if (!entry.name.includes(".test.")) {
        files.push(path);
      }
    }
  }
  return files;
}

async function main() {
  const roots = [...ROLES].filter(([, role]) => GENERIC_ROLES.has(role)).map(([dir]) => `packages/${dir}/src`);
  /** @type {string[]} */
  const findings = [];
  for (const root of roots) {
    for (const path of await sourceFiles(join(scanRoot, root))) {
      const file = relative(scanRoot, path).split(sep).join("/");
      const lines = (await readFile(path, "utf8")).split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const { domain, word } of domainWordsIn(line)) {
          if (!ALLOWLIST.some((allowed) => allowed.file === file && allowed.word === word)) {
            findings.push(`${file}:${index + 1}: "${word}" is ${domain} vocabulary`);
          }
        }
      });
    }
  }
  if (findings.length > 0) {
    console.error(findings.join("\n"));
    console.error(
      `\n${findings.length} domain word(s) in kernel or surface code. The kernel names no domain: ` +
        "a domain's thing is a module's contribution, and a kernel mechanism is named for what it " +
        "does in every domain. Run `musai map` for where a thing belongs.",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
