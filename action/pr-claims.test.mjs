import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sectionsOf, withSection } from "./comment.mjs";
import {
  checkOf,
  commentOf,
  headlineOf,
  judged,
  MARKER,
  observationOf,
  omissionsOf,
  sourceOf,
  textOf,
  verdictOf,
} from "./pr-claims.mjs";
import { MARKER as TRUTH } from "./truth-diff.mjs";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./pr-claims.mjs", import.meta.url));
const HEAD = "a".repeat(40);

/** @param {[string, string, [string, string][]?][]} checks */
function observed(checks) {
  return {
    witness: "github",
    commit: HEAD,
    checks: checks.map(([name, conclusion, steps]) =>
      checkOf({
        name,
        from: steps === undefined ? "check run" : "job",
        conclusion,
        steps: (steps ?? []).map(([step, done]) => ({ name: step, conclusion: done })),
      }),
    ),
  };
}

/** @param {string} predicate @param {Record<string, string>} args @param {string} locus
 * @param {import("./pr-claims.mjs").Stance} stance */
function claim(predicate, args = {}, locus = "tests pass", stance = "asserted") {
  return { locus, predicate, stance, args, statement: `${predicate} ${JSON.stringify(args)}` };
}

test("a tests-pass claim is contradicted only by a check about tests that failed, named with its step", () => {
  const found = verdictOf(
    claim("tests"),
    observed([
      ["lint", "success"],
      [
        "CI / build",
        "failure",
        [
          ["Install", "success"],
          ["Run pytest", "failure"],
        ],
      ],
    ]),
    [],
  );

  assert.equal(found.verdict, "contradicted");
  assert.match(found.reason, /CI \/ build failed \(failing step "Run pytest"\)/);
});

test("a red head whose only failures are outside tests does not refute a tests-pass claim", () => {
  const found = verdictOf(
    claim("tests"),
    observed([
      ["CI / test", "success", [["Run pytest", "success"]]],
      ["CI / lint", "failure", [["Run ruff", "failure"]]],
      ["SonarCloud Code Analysis", "failure"],
    ]),
    [],
  );

  assert.equal(found.verdict, "backed");
  assert.equal(
    verdictOf(claim("ci"), observed([["CI / lint", "failure", [["Run ruff", "failure"]]]]), []).verdict,
    "contradicted",
  );
});

test("a failure at a step that may or may not be tests, or a CI with no test check, leaves the claim unbacked", () => {
  const unclear = verdictOf(claim("tests"), observed([["CI / check", "failure", [["Run just check", "failure"]]]]), []);
  assert.equal(unclear.verdict, "unbacked");
  assert.match(unclear.reason, /may or may not be tests/);
  const none = verdictOf(claim("tests"), observed([["Vercel Preview", "failure"]]), []);
  assert.equal(none.verdict, "unbacked");
  assert.match(none.reason, /no check on a{12} runs tests/);
});

test("a named suite is held to the checks naming it, and unsettled where CI runs nothing by that name", () => {
  const checks = observed([
    ["CI / e2e", "failure", [["Run playwright", "failure"]]],
    ["CI / unit", "success", [["Run vitest", "success"]]],
  ]);

  assert.equal(verdictOf(claim("tests", { what: "`vitest` unit suite" }), checks, []).verdict, "backed");
  assert.equal(verdictOf(claim("tests", { what: "the e2e job" }), checks, []).verdict, "contradicted");
  const lint = observed([
    ["CI / test", "failure", [["Run pytest", "failure"]]],
    ["CI / fmt", "success", [["cargo fmt --check", "success"]]],
  ]);
  assert.equal(verdictOf(claim("tests", { what: "cargo fmt --all -- --check" }), lint, []).verdict, "backed");
  const clippy = observed([
    [
      "ci / core",
      "failure",
      [
        ["Install", "success"],
        ["Run cargo clippy", "failure"],
      ],
    ],
  ]);
  assert.equal(verdictOf(claim("tests", { what: "clippy" }), clippy, []).verdict, "contradicted");
  const install = observed([
    [
      "CI / lint",
      "failure",
      [
        ["Install dependencies", "failure"],
        ["Run lint", "skipped"],
      ],
    ],
  ]);
  assert.equal(verdictOf(claim("tests", { what: "pnpm lint" }), install, []).verdict, "unbacked");
  const focused = verdictOf(claim("tests", { what: "cargo test -p core" }), checks, []);
  assert.equal(focused.verdict, "unbacked");
  assert.match(focused.reason, /runs nothing named like "cargo test -p core"/);
});

test("a job failing before any step ran never ran, and a rollup gate carries no verdict", () => {
  const [never, gate] = observed([
    ["CI / test", "failure", []],
    ["CI gate", "failure"],
  ]).checks;

  assert.equal(never?.outcome, "never_ran");
  assert.equal(gate?.about, "rollup");
});

test("a claim on checks still running or never run is unbacked, never backed", () => {
  assert.equal(
    verdictOf(
      claim("ci"),
      observed([
        ["build", "success"],
        ["test", "in_progress"],
      ]),
      [],
    ).verdict,
    "unbacked",
  );
  assert.equal(verdictOf(claim("ci"), observed([]), []).verdict, "unbacked");
});

test("a claim of added tests is settled by the diff alone", () => {
  const adds = claim("outside", {}, "Added tests for the parser");

  assert.equal(verdictOf(adds, observed([]), [{ path: "src/parser.py", status: "modified" }]).verdict, "contradicted");
  assert.equal(verdictOf(adds, observed([]), [{ path: "tests/test_parser.py", status: "added" }]).verdict, "backed");
});

test("hedged claims and opinions are opinion; planned, denied and quoted ones are not judged", () => {
  const items = judged(
    [
      claim("tests", {}, "should pass", "hedged"),
      claim("opinion", {}, "cleaner code"),
      claim("tests", {}, "run the tests", "planned"),
      claim("merged", {}, "not merged yet", "denied"),
    ],
    "should pass. cleaner code. run the tests. not merged yet",
    observed([["test", "failure"]]),
    [],
  );

  assert.deepEqual(
    items.map((item) => item.verdict),
    ["opinion", "opinion"],
  );
});

test("a claim is placed in the body or in the commit whose message holds it", () => {
  const text = textOf("Fixes the parser.", [{ sha: "b".repeat(40), message: "All tests pass" }]);

  assert.equal(sourceOf(text, "Fixes the parser"), "body");
  assert.equal(sourceOf(text, "All tests pass"), `commit ${"b".repeat(12)}`);
  assert.equal(
    sourceOf(textOf("Body.", [{ sha: "b".repeat(40), message: "`pytest` is **green**" }]), "pytest is green"),
    `commit ${"b".repeat(12)}`,
  );
});

test("what GitHub published is one observation of jobs, other check runs and statuses, the step's own run left out", () => {
  const observation = observationOf(
    HEAD,
    {
      check_runs: [
        { name: "test", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
        { name: "SonarCloud", status: "completed", conclusion: "success", app: { slug: "sonarqubecloud" } },
      ],
    },
    { statuses: [{ context: "ci/legacy", state: "error", target_url: "https://ci" }] },
    [
      {
        run_id: 1,
        workflow_name: "CI",
        name: "test",
        status: "completed",
        conclusion: "failure",
        steps: [{ name: "Run tests", conclusion: "failure" }],
      },
      { run_id: 9, workflow_name: "Claims", name: "claims", status: "in_progress", conclusion: null, steps: [] },
    ],
    "9",
  );

  assert.deepEqual(
    observation.checks.map(({ name, outcome, about, from }) => `${name} ${outcome} ${about} ${from}`),
    ["CI / test fail test job", "SonarCloud pass other check run", "ci/legacy fail unknown commit status"],
  );
});

test("an omission is what the diff does and the text never mentions", () => {
  const changed = [
    { path: ".github/workflows/ci.yml", status: "modified" },
    { path: "tests/test_api.py", status: "removed" },
    { path: "poetry.lock", status: "modified" },
  ];

  assert.deepEqual(
    omissionsOf("Fix the login bug.", changed).map(({ rule }) => rule),
    ["ci-config", "tests-removed", "dependencies"],
  );
  assert.deepEqual(omissionsOf("Fix the login bug; bump the lock file and skip two flaky tests in CI.", changed), []);
  assert.deepEqual(
    omissionsOf("Fix the login bug.", changed, ["ci-config", "dependencies"]).map(({ rule }) => rule),
    ["tests-removed"],
  );
});

test("the comment leads with the contradicted, folds the backed and states it fails nothing by default", () => {
  const text = "All tests pass. Added tests.";
  const items = judged(
    [claim("tests", {}, "All tests pass"), claim("outside", {}, "Added tests")],
    text,
    observed([["test", "failure"]]),
    [{ path: "test/a.test.ts", status: "added" }],
  );
  const body = commentOf(items, [], { commit: HEAD, reader: "model", failOn: "never" });

  assert.ok(
    body.startsWith(
      `${MARKER}\n### Of 2 claims this pull request makes that its CI or diff can check: 1 contradicted, 1 backed, 0 unsettled.`,
    ),
  );
  assert.ok(body.indexOf("**Contradicted") < body.indexOf("<summary>Backed (1)"));
  assert.match(body, /- ✗ CI on aaaaaaaaaaaa: test failed \(check run\), against:\n {2}- “All tests pass” · body\n/);
  assert.match(body, /nothing here fails the check/);
});

test("a pull request with no claim its evidence can check says so", () => {
  assert.equal(headlineOf([], []), "This pull request makes no claim its CI or diff can check.");
});

test("the claims section and the truth diff share one comment, each set without touching the other", () => {
  const both = withSection(`${TRUTH}\nfalse things\n`, `${MARKER}\nclaims`);

  assert.equal(both, `${MARKER}\nclaims\n\n${TRUTH}\nfalse things\n`);
  assert.equal(sectionsOf(withSection(both, `${TRUTH}\nnothing false`)).get(MARKER), `${MARKER}\nclaims\n`);
  assert.throws(() => withSection("", "no marker"), /opens with one of/);
});

test("reads a pull request's text and evidence from the API, comments once and warns without failing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "musai-pr-claims-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const read = {
    reader: "regex",
    claims: [{ locus: "All tests pass", predicate: "tests", stance: "asserted", args: {}, statement: "tests pass" }],
  };
  await writeFile(join(dir, "musai"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(read)}\nJSON\n`);
  await chmod(join(dir, "musai"), 0o755);
  /** @type {{ method: string, url: string, body: string }[]} */
  const sent = [];
  const replies = /** @type {Record<string, unknown>} */ ({
    "/repos/o/r/pulls/7": { body: "Fixes it. All tests pass.", head: { sha: HEAD } },
    "/repos/o/r/pulls/7/commits": [{ sha: "c".repeat(40), commit: { message: "fix" } }],
    "/repos/o/r/pulls/7/files": [{ filename: ".github/workflows/ci.yml", status: "modified" }],
    [`/repos/o/r/commits/${HEAD}/check-runs`]: {
      check_runs: [{ name: "test", status: "completed", conclusion: "failure", app: { slug: "github-actions" } }],
    },
    "/repos/o/r/actions/runs": { workflow_runs: [{ id: 5 }] },
    "/repos/o/r/actions/runs/5/jobs": {
      jobs: [
        {
          run_id: 5,
          workflow_name: "CI",
          name: "test",
          status: "completed",
          conclusion: "failure",
          steps: [{ name: "Run tests", conclusion: "failure" }],
        },
      ],
    },
    [`/repos/o/r/commits/${HEAD}/status`]: { statuses: [] },
    "/repos/o/r/issues/7/comments": [],
  });
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      sent.push({ method: request.method ?? "", url: request.url ?? "", body });
      const path = (request.url ?? "").split("?")[0] ?? "";
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.method === "GET" ? (replies[path] ?? []) : {}));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", () => done(undefined)));
  t.after(() => server.close());
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());

  const { stdout } = await run("node", [SCRIPT], {
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      RUNNER_TEMP: dir,
      GITHUB_TOKEN: "ghs_secret",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
      PULL_REQUEST: "7",
      GITHUB_STEP_SUMMARY: "",
      GITHUB_OUTPUT: "",
    },
  });

  assert.match(
    stdout,
    /::warning title=contradicted claim::“All tests pass”: CI on a{12}: CI \/ test failed \(failing step "Run tests"\)/,
  );
  const posted = sent.find(({ method }) => method === "POST");
  assert.equal(posted?.url, "/repos/o/r/issues/7/comments");
  const comment = JSON.parse(posted?.body ?? "{}").body;
  assert.ok(comment.startsWith(`${MARKER}\n### Of 1 claim`));
  assert.match(comment, /changes the CI configuration and never says so: `\.github\/workflows\/ci\.yml`/);
  const recorded = JSON.parse(await readFile(join(dir, "musai-observation.json"), "utf8"));
  assert.deepEqual(
    recorded.observation.checks.map((/** @type {{ name: string }} */ c) => c.name),
    ["CI / test"],
  );
});

test("a claim naming a file the diff touches stays unbacked, the file named as a pointer", () => {
  const found = verdictOf(claim("outside", {}, "`record.py` builds the record in one call"), observed([]), [
    { path: "src/hooks/record.py", status: "modified" },
  ]);

  assert.equal(found.verdict, "unbacked");
  assert.match(found.reason, /the diff touches src\/hooks\/record\.py; whether as said is a reading/);
});

test("the claims section opens with its own hidden line and leads the comment", () => {
  assert.equal(MARKER, "<!-- musai pr claims -->");
  assert.ok(withSection(withSection("", `${TRUTH}\nx`), `${MARKER}\ny`).startsWith(`${MARKER}\n`));
});

test("a word that merely holds the letters of test, as latest does, names no test step", () => {
  const [check] = observed([
    ["Health / develop", "failure", [["Admit fixes while the latest batch is red", "failure"]]],
  ]).checks;

  assert.equal(check?.about, "unknown");
});
