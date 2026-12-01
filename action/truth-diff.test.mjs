import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { upsertComment } from "./comment.mjs";
import { claimsOfDocs, claimsOfStatus, commentOf, harms, headlineOf, MARKER, truthDiff } from "./truth-diff.mjs";

const run = promisify(execFile);
const CLI = fileURLToPath(new URL("../packages/distribution/dist/bin/cli.js", import.meta.url));
const SCRIPT = fileURLToPath(new URL("./truth-diff.mjs", import.meta.url));
const COMMITTER = {
  GIT_AUTHOR_NAME: "musai",
  GIT_AUTHOR_EMAIL: "musai@example.invalid",
  GIT_COMMITTER_NAME: "musai",
  GIT_COMMITTER_EMAIL: "musai@example.invalid",
};

/** @param {string} target @param {"holds" | "fails" | "open"} label @param {string | null} reason */
function member(target, label, reason = null) {
  return { target, label, reason, short: `${target.length}`.padStart(12, "0") };
}

/** @param {ReturnType<typeof member>[]} members */
const claims = (members) => claimsOfStatus({ members });

test("blames a change only for what it made worse or added unheld, never for what the base already broke", () => {
  const diff = truthDiff(
    claims([member("tests pass", "holds"), member("lint passes", "fails"), member("docs build", "holds")]),
    claims([
      member("tests pass", "fails"),
      member("lint passes", "fails"),
      member("docs build", "open", "stale"),
      member("types check", "open", "undecided"),
    ]),
  );

  assert.deepEqual(
    diff.worse.map(({ claim, before }) => [claim.sentence, before.state, claim.state]),
    [
      ["tests pass", "holds", "fails"],
      ["docs build", "holds", "open"],
    ],
  );
  assert.deepEqual(
    diff.added.map((claim) => claim.sentence),
    ["types check"],
  );
  assert.deepEqual(
    diff.unheld.map((claim) => claim.sentence),
    ["lint passes"],
  );
  assert.equal(harms(diff), true);
  assert.equal(headlineOf(diff), "This change makes 1 sentence false and leaves 2 claims open.");
});

test("a change that fixes a claim and drops another harms nothing, and the comment names both", () => {
  const diff = truthDiff(
    claims([member("tests pass", "fails"), member("lint passes", "fails"), member("docs build", "holds")]),
    claims([member("tests pass", "holds"), member("docs build", "holds")]),
  );

  assert.equal(harms(diff), false);
  assert.equal(headlineOf(diff), "This change makes nothing false: 2 of 2 claims hold.");
  const comment = commentOf(diff, { base: "b".repeat(40), head: "h".repeat(40) });
  assert.ok(comment.startsWith(`${MARKER}\n`));
  assert.match(comment, /\*\*Made true by this change\*\*\n\n- ✓ \*\*holds\*\* · tests pass — fails on the base/);
  assert.match(comment, /\*\*Dropped by this change\*\*\n\n- lint passes — fails on the base, gone here/);
  assert.match(comment, /2 claims on `hhhhhhhhhhhh`: 2 holds, each checked again against the base `bbbbbbbbbbbb`/);
});

test("a docs example is one claim per target, placed on its line, with what it printed and its rerun", () => {
  const row = {
    file: "docs/a.md",
    line: 3,
    lang: "sql",
    statement: 'the sql example "SELECT 1" in docs/a.md runs as the page shows',
    code: "SELECT 1",
    checks: [
      { target: "5.10", state: "holds", step: "aaaaaaaaaaaa" },
      { target: "6.5", state: "fails", step: "bbbbbbbbbbbb", said: ["  -> broken"], rerun: "python3 run.py 6.5" },
    ],
  };
  const known = { ...row, statement: "a known one", checks: [{ state: "fails", step: "cccccccccccc" }] };
  const docs = { label: "fails", pages: 1, examples: [row, known], counts: { holds: 1, fails: 2, open: 0 } };

  const head = claimsOfDocs(docs, new Set(["a known one"]));
  const diff = truthDiff(
    claimsOfDocs(
      { ...docs, examples: [{ ...row, checks: [row.checks[0], { ...row.checks[0], target: "6.5" }] }] },
      new Set(),
    ),
    head,
  );

  assert.deepEqual([...head.keys()], [`${row.statement} on 5.10`, `${row.statement} on 6.5`]);
  const comment = commentOf(diff, { base: "b".repeat(40), head: "h".repeat(40) });
  assert.match(
    comment,
    /- ✗ \*\*fails\*\* · `docs\/a\.md:3` · the sql example "SELECT 1" in docs\/a\.md runs as the page shows on 6\.5 — holds on the base/,
  );
  assert.match(
    comment,
    /```text\n {4}-> broken\n {2}```\n\n {2}To run it again:\n\n {2}```sh\n {2}python3 run\.py 6\.5\n/,
  );
});

/** A fetcher answering from a list of comments, keeping what was sent. */
function commentsApi(/** @type {{ id: number, body: string }[]} */ comments) {
  /** @type {{ url: string, method: string, body?: string }[]} */
  const sent = [];
  /** @type {import("./comment.mjs").Fetcher} */
  const fetcher = async (url, init) => {
    sent.push({ url, method: init.method, body: init.body });
    if (init.method === "GET") {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json(comments.slice((page - 1) * 100, page * 100));
    }
    return Response.json({});
  };
  return { sent, fetcher };
}

const API = { token: "ghs_secret", repository: "owner/repo", apiUrl: "https://api.github.test", issue: "7" };

test("edits the comment it posted before, found past the first page, instead of posting another", async () => {
  const others = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, body: "looks good" }));
  const { sent, fetcher } = commentsApi([...others, { id: 555, body: `${MARKER}\nold` }]);

  assert.equal(await upsertComment(`${MARKER}\nnew`, API, fetcher), "edited");

  assert.deepEqual(
    sent.map(({ method, url }) => `${method} ${url}`),
    [
      "GET https://api.github.test/repos/owner/repo/issues/7/comments?per_page=100&page=1",
      "GET https://api.github.test/repos/owner/repo/issues/7/comments?per_page=100&page=2",
      "PATCH https://api.github.test/repos/owner/repo/issues/comments/555",
    ],
  );
  assert.equal(JSON.parse(/** @type {string} */ (sent[2].body)).body, `${MARKER}\nnew\n`);
});

test("posts the comment where the pull request holds none", async () => {
  const { sent, fetcher } = commentsApi([{ id: 1, body: "a quote of <!-- musai truth diff --> mid-text" }]);

  assert.equal(await upsertComment(`${MARKER}\nnew`, API, fetcher), "posted");
  assert.equal(sent.at(-1)?.method, "POST");
});

test("a refused comment names the status alone, never the token", async () => {
  /** @type {import("./comment.mjs").Fetcher} */
  const fetcher = async () => new Response(`Resource not accessible by integration ${API.token}`, { status: 403 });

  const refusal = await upsertComment("body", API, fetcher).then(
    () => assert.fail("a refused comment resolved"),
    (error) => error,
  );

  assert.equal(refusal.message, "finding the musai comment was refused with 403");
});

test("checks the base and the head in turn, its workspace's own writes aside, and comments what the change made false", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "musai-truth-diff-"));
  const home = await mkdtemp(join(tmpdir(), "musai-truth-diff-home-"));
  const bin = await mkdtemp(join(tmpdir(), "musai-truth-diff-bin-"));
  t.after(() => Promise.all([dir, home, bin].map((path) => rm(path, { recursive: true, force: true }))));
  const { MUSAI_WORKSPACE: _named, ...inherited } = process.env;
  await writeFile(join(bin, "musai"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
  await chmod(join(bin, "musai"), 0o755);
  const env = {
    ...inherited,
    ...COMMITTER,
    HOME: home,
    USERPROFILE: home,
    PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${inherited.PATH}`,
  };
  /** @param {string} program @param {string[]} args */
  const at = (program, args) => run(program, args, { cwd: dir, env });
  await writeFile(join(dir, "fare.txt"), "20\n");
  await writeFile(join(dir, "lint.txt"), "dirty\n");
  await at("git", ["init", "--quiet", "."]);
  await at("git", ["add", "."]);
  await at("git", ["commit", "--quiet", "--message", "fares"]);
  await at("musai", ["init", "."]);
  await at("musai", ["check", "a crossing costs 20", "--", "grep", "-qx", "20", "fare.txt"]);
  await at("musai", ["check", "lint is clean", "--", "grep", "-qx", "clean", "lint.txt"]).catch(() => undefined);
  await at("git", ["add", "."]);
  await at("git", ["commit", "--quiet", "--message", "claims"]);
  const { stdout: base } = await at("git", ["rev-parse", "HEAD"]);
  await writeFile(join(dir, "fare.txt"), "25\n");
  await at("git", ["commit", "--quiet", "--all", "--message", "dearer"]);
  await writeFile(join(dir, ".musai", "description"), "restored from a cache\n");
  /** @type {string[]} */
  const bodies = [];
  const api = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (request.method === "POST") {
        bodies.push(JSON.parse(body).body);
      }
      response.writeHead(200, { "content-type": "application/json" }).end("[]");
    });
  });
  await new Promise((listening) => api.listen(0, "127.0.0.1", () => listening(undefined)));
  t.after(() => api.close());
  const { port } = /** @type {import("node:net").AddressInfo} */ (api.address());

  const outcome = await run(process.execPath, [SCRIPT], {
    cwd: dir,
    env: {
      ...env,
      GITHUB_TOKEN: "ghs_secret",
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      PULL_REQUEST: "7",
      AGAINST: base.trim(),
    },
  }).then(
    () => assert.fail("a change making a claim false exited 0"),
    (error) => error,
  );

  assert.equal(outcome.code, 7);
  assert.equal(outcome.stdout, "This change makes 1 sentence false. (posted)\n");
  assert.equal(bodies.length, 1);
  assert.match(
    bodies[0],
    /- ✗ \*\*fails\*\* · a crossing costs 20 — holds on the base; since then `fare\.txt` changed\n {2}rerun `grep -qx 20 fare\.txt` · `musai why [0-9a-f]{12}`/,
  );
  assert.match(bodies[0], /1 claim already not holding on the base[^\n]*\n\n- ✗ fails · lint is clean/);
  assert.equal(await readFile(join(dir, "fare.txt"), "utf8"), "25\n");
  assert.equal((await at("git", ["status", "--porcelain", "--untracked-files=no", "--", "fare.txt"])).stdout, "");
});

test("refuses before checking anything out when the tree holds uncommitted changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "musai-truth-diff-dirty-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { ...process.env, ...COMMITTER };
  await writeFile(join(dir, "a.txt"), "one\n");
  await run("git", ["init", "--quiet", "."], { cwd: dir, env });
  await run("git", ["add", "."], { cwd: dir, env });
  await run("git", ["commit", "--quiet", "--message", "one"], { cwd: dir, env });
  await writeFile(join(dir, "a.txt"), "two\n");

  const refusal = await run(process.execPath, [SCRIPT], {
    cwd: dir,
    env: { ...env, GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", PULL_REQUEST: "1", AGAINST: "HEAD" },
  }).then(
    () => assert.fail("a dirty tree resolved"),
    (error) => error,
  );

  assert.equal(refusal.code, 1);
  assert.match(refusal.stderr, /^refusing to diff the truth: the tree has uncommitted changes/);
  assert.equal(await readFile(join(dir, "a.txt"), "utf8"), "two\n");
});
