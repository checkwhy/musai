#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES } from "./package-roles.mjs";
import { commentsIn } from "./source-text.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const scanRoot = process.argv[2] ? resolve(process.argv[2]) : repoRoot;

const PRODUCTION_ROLES = new Set(["kernel-side", "distribution", "surface", "content"]);

const SCANNED_ROOTS = [...ROLES].flatMap(([dir, role]) => (PRODUCTION_ROLES.has(role) ? [`packages/${dir}/src`] : []));

const EXCLUDED_DIRECTORY_NAMES = new Set(["node_modules", "test"]);

// Strings are scanned and columns matched bare, so SQL text, an alias or ORDER BY reads as one.
const READS = [
  { spelled: "seq", pattern: /\bseq\b/g },
  { spelled: "position", pattern: /(?:\.\s*position\b|\bposition\s+(?:ASC|DESC)\b|\bBY\s+position\b)/g },
  { spelled: "commit_sha", pattern: /\bcommit_sha\b/g },
  { spelled: "committed_at", pattern: /\bcommitted_at\b/g },
  { spelled: "committedAt", pattern: /\bcommittedAt\b/g },
  { spelled: "rowid", pattern: /\b(?:_?rowid_?|oid)\b/gi },
  { spelled: "inLandingOrder", pattern: /\binLandingOrder\b/g },
];

/** Each row names a file and the function a read sits in: a new read in an allowed file is not
 * allowed with it. */
const ALLOWLIST = [
  {
    file: "packages/store/src/git.ts",
    in: "ORDER_TRAILER",
    argument: "the store's own record of when it wrote a commit; it writes landing and orders nothing.",
  },
  {
    file: "packages/store/src/git.ts",
    in: "gitLogChanges",
    argument: "the commits git lists for a fold to walk, carried to the fold's bookkeeping, never to a pick.",
  },
  {
    file: "packages/store/src/record-store.ts",
    in: "land",
    argument: "the type of a commit the store lands, naming its time; declaring a field reads nothing.",
  },
  {
    file: "packages/store/src/store.ts",
    in: "swapRef",
    argument: "the store writing a commit and its time; it writes landing and orders nothing.",
  },
  {
    file: "packages/fold/src/apply-commit.ts",
    in: "(top level)",
    argument: "the type of the commit the fold applies; declaring a field reads nothing.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "resetSchema",
    argument: "the fold's watermark, where its own walk stands, which no verdict reads.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "snapshotTo",
    argument: "the fold's watermark, where its own walk stands, which no verdict reads.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "watermark",
    argument: "the fold's watermark, where its own walk stands, which no verdict reads.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "walked",
    argument: "the fold's watermark, where its own walk stands, which no verdict reads.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "walk",
    argument: "the one walk that records where each commit landed, which orders no pick.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "commitOf",
    argument: "the commit a record landed in, which a test reads to see two writes land as one.",
  },
  {
    file: "packages/fold/src/rows.ts",
    in: "(top level)",
    argument: "the type of a commit row the fold records; declaring a field reads nothing.",
  },
  {
    file: "packages/fold/src/schema.ts",
    in: "KERNEL_INDEX_TABLES",
    argument: "the table the fold records landing in; declaring a column reads nothing.",
  },
  {
    file: "packages/fold/src/apply-commit.ts",
    in: "applyCommit",
    argument: "the one writer of landing order, which records where each commit landed and orders nothing.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "landedBy",
    argument:
      "whether a record was held as of the tip a verb read before it wrote, which tells its own hint whether a " +
      "run is new.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "refusalFor",
    argument:
      "which path's reason a refused id is shown with; whether an id is refused, the only thing a reading tests, " +
      "rests on no order.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "refusals",
    argument: "a listing of the paths git refused, for a person to read; no verdict reads its order.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "latestCommitTimeOf",
    argument: "the time a view prints beside what it shows, never compared or minted into a record.",
  },
  {
    file: "packages/fold/src/index-db.ts",
    in: "eventsAfter",
    argument: "the event feed is this workspace's own log of what landed, read by a cursor into that log.",
  },
];

/** @param {number} count @param {string} noun */
function counted(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** @param {string} path */
function displayPath(path) {
  return relative(scanRoot, path).split(sep).join("/");
}

/** @param {string} dir @returns {Promise<string[]>} */
async function sourceFilesUnder(dir) {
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
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORY_NAMES.has(entry.name)) {
        files.push(...(await sourceFilesUnder(path)));
      }
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(path);
    }
  }
  return files;
}

/** The text with its comments blanked character for character, its strings kept.
 * @param {string} text */
function withoutComments(text) {
  const out = text.split("");
  for (const { start, end } of commentsIn(text)) {
    for (let i = start; i < end; i += 1) {
      if (out[i] !== "\n") {
        out[i] = " ";
      }
    }
  }
  return out.join("");
}

const DECLARATIONS = [
  /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/,
  /^ {2}(?:(?:private|public|protected|static|async|readonly)\s+)*(\w+)\s*(?:<[^>]*>)?\s*\(/,
  /^(?:export\s+)?(?:const|let)\s+(\w+)/,
];

/** The name of the function, method or top-level binding line `at` (from 0) sits in.
 * @param {string[]} lines @param {number} at */
function enclosingName(lines, at) {
  for (let line = at; line >= 0; line -= 1) {
    for (const pattern of DECLARATIONS) {
      const match = pattern.exec(lines[line]);
      if (match && !["if", "for", "while", "switch", "return", "catch"].includes(match[1])) {
        return match[1];
      }
    }
  }
  return "(top level)";
}

async function scan() {
  const reads = [];
  for (const root of SCANNED_ROOTS) {
    for (const path of (await sourceFilesUnder(join(scanRoot, root))).sort()) {
      const code = withoutComments(await readFile(path, "utf8"));
      const lines = code.split("\n");
      const found = [];
      for (const { spelled, pattern } of READS) {
        for (const match of code.matchAll(pattern)) {
          found.push({ index: match.index, spelled });
        }
      }
      found.sort((a, b) => a.index - b.index);
      for (const { index, spelled } of found) {
        const line = code.slice(0, index).split("\n").length;
        reads.push({ file: displayPath(path), line, spelled, in: enclosingName(lines, line - 1) });
      }
    }
  }
  return reads;
}

const reads = await scan();
const failures = [];

if (reads.length === 0) {
  failures.push({
    name: "the-scan-matched-something",
    comment: `no read of landing order found under ${displayPath(join(scanRoot, "packages"))}; the scan matched nothing and proves nothing.`,
    rows: [],
  });
}

/** @param {{ file: string, in: string }} read */
const allowed = (read) => ALLOWLIST.some((row) => row.file === read.file && row.in === read.in);
const unlisted = reads.filter((read) => !allowed(read));
if (unlisted.length > 0) {
  failures.push({
    name: "nothing-rests-on-landing",
    comment:
      "these read the order records landed in, which a bundle's receiver does not share. Order by what the records carry (`latestFirst`, `latestOf`, or id), or argue the function onto the allowlist in scripts/check-landing-order.mjs as display only.",
    rows: unlisted.map((read) => `${read.file}:${read.line} ${read.spelled} in ${read.in}`),
  });
}

const spent = ALLOWLIST.filter((row) => !reads.some((read) => read.file === row.file && read.in === row.in));
if (spent.length > 0) {
  failures.push({
    name: "every-allowlist-row-still-reads",
    comment:
      "these allowlist rows name a function with no read of landing order left in it. Take the row off; the list grants permission nobody is using.",
    rows: spent.map((row) => `${row.file} ${row.in}\n    argument: ${row.argument}`),
  });
}

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`error ${failure.name}: ${failure.comment}`);
    for (const row of failure.rows) {
      console.error(`  ${row}`);
    }
  }
  process.exit(1);
}

console.log(
  `${counted(reads.length, "read")} of landing order in ${counted(new Set(reads.map((read) => `${read.file} ${read.in}`)).size, "function")}, ` +
    `all on an allowlist of ${counted(ALLOWLIST.length, "row")}`,
);
