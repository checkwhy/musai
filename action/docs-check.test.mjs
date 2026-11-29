import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { annotationsOf, breaksOf, knownOf, summaryOf } from "./docs-check.mjs";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("../packages/distribution/dist/bin/cli.js", import.meta.url));
const SAMPLE = fileURLToPath(new URL("./docs-sample", import.meta.url));
const COMMITTER = {
  GIT_AUTHOR_NAME: "musai",
  GIT_AUTHOR_EMAIL: "musai@example.invalid",
  GIT_COMMITTER_NAME: "musai",
  GIT_COMMITTER_EMAIL: "musai@example.invalid",
};

const ROW = {
  file: "docs/a.md",
  line: 3,
  lang: "sql",
  statement: 'the sql example "SELECT 1" in docs/a.md runs as the page shows',
  code: "SELECT 1",
  checks: [
    { target: "5.10", state: "holds", step: "aaaaaaaaaaaa" },
    {
      target: "6.5",
      state: "fails",
      step: "bbbbbbbbbbbb",
      claim: "cccccccccccc",
      said: ["SELECT 1", "  -> 100% broken, here"],
      rerun: "python3 run.py 6.5 '{}'",
    },
  ],
};
const DOCS = { label: "fails", pages: 1, examples: [ROW], counts: { holds: 1, fails: 1, open: 0 } };

test("a known-failures file names sentences one a line, skipping blank lines and comments", () => {
  assert.deepEqual([...knownOf("# noise\n\n  one  \ntwo\n")], ["one", "two"]);
});

test("each failing target of an example is one break, and a known sentence is none", () => {
  assert.deepEqual(
    breaksOf(DOCS, new Set()).map(({ check }) => check.target),
    ["6.5"],
  );
  assert.deepEqual(breaksOf(DOCS, new Set([ROW.statement])), []);
});

test("a break is an error annotation on the example's line, its message escaped for a workflow command", () => {
  assert.deepEqual(annotationsOf(breaksOf(DOCS, new Set())), [
    "::error file=docs/a.md,line=3,title=sql example fails on 6.5::SELECT 1%0A  -> 100%25 broken, here%0Amusai why cccccccccccc",
  ]);
});

test("the summary tallies the examples and gives each break the line that would mark it known", () => {
  const summary = summaryOf(DOCS, breaksOf(DOCS, new Set()), new Set());
  assert.match(summary, /^1 examples on 1 pages: 1 holds, 1 fails\.$/m);
  assert.match(summary, /^1 break; 0 known to fail;/m);
  assert.match(summary, /^Receipt: `musai why cccccccccccc`\.$/m);
  assert.match(summary, new RegExp(`^${ROW.statement.replaceAll("(", "\\(").replaceAll(")", "\\)")}$`, "m"));
});

test("checks the sample docs end to end: annotates the page that lies, and passes over the known and the open", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "musai-docs-check-"));
  const home = await mkdtemp(join(tmpdir(), "musai-docs-check-home-"));
  const bin = await mkdtemp(join(tmpdir(), "musai-docs-check-bin-"));
  for (const made of [dir, home, bin]) {
    t.after(() => rm(made, { recursive: true, force: true }));
  }
  await cp(SAMPLE, dir, { recursive: true });
  await writeFile(
    join(bin, "musai"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} "$@"\n`,
  );
  await chmod(join(bin, "musai"), 0o755);
  const { MUSAI_WORKSPACE: _named, ...inherited } = process.env;
  const env = {
    ...inherited,
    ...COMMITTER,
    HOME: home,
    USERPROFILE: home,
    PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${inherited.PATH ?? ""}`,
  };
  await run("git", ["init", "--quiet", dir], { env });
  await run("git", ["-C", dir, "add", "-A"], { env });
  await run("git", ["-C", dir, "commit", "--quiet", "--message", "sample docs"], { env });
  const summary = join(home, "summary.md");
  const script = fileURLToPath(new URL("./docs-check.mjs", import.meta.url));
  const checked = {
    ...env,
    WORKSPACE: dir,
    DOCS: '["docs"]',
    LANGS: '["js"]',
    RUNNER: '["node", "run-js.mjs"]',
    TOOLS: '["node"]',
    READS: '["run-js.mjs"]',
    KNOWN: "known.txt",
    GITHUB_STEP_SUMMARY: summary,
  };

  const failed = await run(process.execPath, [script], { cwd: dir, env: checked }).then(
    () => assert.fail("a docs tree with a lying page passed"),
    (error) => error,
  );

  assert.equal(failed.code, 7);
  assert.match(failed.stdout, /^::error file=docs\/arrays\.md,line=15,title=js example fails::the page shows/);
  assert.equal(failed.stdout.trim().split("\n").length, 1);
  assert.match(await readFile(summary, "utf8"), /^4 examples on 1 pages: 1 holds, 2 fails, 1 open\.$/m);
  assert.match(await readFile(summary, "utf8"), /^1 break; 1 known to fail;/m);
});
