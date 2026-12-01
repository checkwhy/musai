#!/usr/bin/env node
import { execFile } from "node:child_process";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { requiredEnvironment } from "./check-run.mjs";
import { SECTIONS, upsertComment } from "./comment.mjs";

const run = promisify(execFile);

export const MARKER = /** @type {string} */ (SECTIONS[0]);

/** @typedef {"asserted" | "denied" | "hedged" | "quoted" | "planned"} Stance */
/** @typedef {{ locus: string, predicate: string, stance: Stance, args: Record<string, string>,
 * statement: string }} Pointed */
/** @typedef {{ name: string, from: string, conclusion: string,
 * outcome: "pass" | "fail" | "idle" | "unfinished" | "never_ran", about: "test" | "other" | "rollup" | "unknown",
 * basis: string, failing: string | null, steps: string[], url: string | null, asOf: string | null }} Check */
/** @typedef {{ witness: string, commit: string, checks: Check[] }} Observation */
/** @typedef {{ path: string, status: string }} Changed */
/** @typedef {"backed" | "contradicted" | "unbacked" | "opinion"} Verdict */
/** @typedef {{ claim: Pointed, source: string, verdict: Verdict, reason: string,
 * evidence: Check[] }} Judged */
/** @typedef {{ rule: string, says: string, paths: string[] }} Omission */

/** The text a reader is handed: the body, then each commit's message under its id.
 * @param {string} body @param {{ sha: string, message: string }[]} commits */
export function textOf(body, commits) {
  return [
    `## Pull request\n\n${body.trim()}`,
    ...commits.map(({ sha, message }) => `## Commit ${sha.slice(0, 12)}\n\n${message.trim()}`),
  ].join("\n\n");
}

/** Where in the text a claim was made: the body or the commit whose message holds its locus, read
 * with emphasis and code marks dropped where the reader quotes the plain sentence.
 * @param {string} text @param {string} locus */
export function sourceOf(text, locus) {
  const read = text.includes(locus) ? text : text.replace(/[`*_]/g, "");
  const at = read.indexOf(locus);
  const heading = [...read.slice(0, Math.max(at, 0)).matchAll(/^## (Pull request|Commit (\w+))$/gm)].at(-1);
  return heading?.[2] === undefined ? "body" : `commit ${heading[2]}`;
}

const PASSED = new Set(["success"]);
const IDLE = new Set(["skipped", "neutral", "cancelled", "stale"]);
const FAILED = new Set(["failure", "timed_out", "startup_failure", "error"]);

/** A name that says a check runs tests. */
const TEST =
  /(?<![a-z])test|spec\b|specs\b|pytest|jest|vitest|mocha|rspec|unittest|e2e|playwright|cypress|ctest|junit|(?<!continuous-)integration|\bunit\b|coverage|nextest|phpunit|go-test|tox|nox/i;

/** A name that says a check does something beside tests, so its failure says nothing of them. */
const NOT_TEST = new RegExp(
  [
    "lint|format|styleci|scrutinizer|\\bfmt\\b|prettier|eslint|biome|ruff|black|flake8|clippy|typecheck",
    "type-check|type check|types\\b|mypy|tsc\\b|pyright|build|compile|deploy|vercel|netlify|preview|label",
    "semantic|title|commitlint|\\bdco\\b|\\bcla\\b|license|codeql|security|scan|audit|dependabot|changeset",
    "size|danger|spell|docs|stale|codecov|sonar|snyk|socket|greptile|coderabbit|review|pages|release",
    "publish|docker|markdown|yaml|pre-commit|conventional|install|set up|setup|checkout|cache|dependencies",
    "bundle|analy[sz]e|check-pr|pr check|validate pr|cloudflare|wiki",
  ].join("|"),
  "i",
);

/** A check that only gathers others' results, which carries no verdict of its own. */
const ROLLUP = /\bgate\b|ci-success|require (every|all)|verdict|merge-rule|all-green|workflow conclusion/i;

const COVERAGE_GATE = /codecov|deepsource|test coverage/i;

/** @param {string} name @returns {Check["about"]} */
function aboutOf(name) {
  if (COVERAGE_GATE.test(name)) {
    return "other";
  }
  if (ROLLUP.test(name)) {
    return "rollup";
  }
  if (TEST.test(name)) {
    return "test";
  }
  return NOT_TEST.test(name) ? "other" : "unknown";
}

/** @param {string} conclusion @returns {Check["outcome"]} */
function outcomeOf(conclusion) {
  if (FAILED.has(conclusion)) {
    return "fail";
  }
  if (PASSED.has(conclusion)) {
    return "pass";
  }
  return IDLE.has(conclusion) ? "idle" : "unfinished";
}

/** One published check, judged by its first failing step where it has steps: a job failing at
 * "Run pytest" failed its tests, one failing at "Run ruff" did not.
 * @param {{ name: string, from: string, conclusion: string, steps?: { name: string, conclusion: string }[],
 * url?: string | null, asOf?: string | null }} published @returns {Check} */
export function checkOf({ name, from, conclusion, steps = [], url = null, asOf = null }) {
  const failing = steps.find((step) => FAILED.has(step.conclusion))?.name;
  const ranTests = steps.some((step) => TEST.test(step.name) && PASSED.has(step.conclusion));
  let outcome = outcomeOf(conclusion);
  let about = aboutOf(name);
  let basis = from;
  if (outcome === "fail" && from === "job" && steps.length === 0) {
    outcome = "never_ran";
    basis = "failed before any step ran";
  } else if (outcome === "fail" && failing !== undefined) {
    const named = aboutOf(failing);
    about = named === "unknown" && about === "test" ? "test" : named;
    basis = `failing step "${failing}"`;
  } else if (outcome === "pass" && ranTests) {
    about = "test";
    basis = "a test step passed";
  }
  const ran = steps.map((step) => step.name);
  return { name, from, conclusion, outcome, about, basis, failing: failing ?? null, steps: ran, url, asOf };
}

/** What GitHub already published on a commit, Actions jobs with their steps, other check runs and
 * commit statuses, as one observation musai records and never reruns; this step's run is left out.
 * @param {string} commit @param {{ check_runs?: any[] }} runs @param {{ statuses?: any[] }} statuses
 * @param {any[]} jobs @param {string} ownRun @returns {Observation} */
export function observationOf(commit, runs, statuses, jobs = [], ownRun = "") {
  const fromJobs = jobs
    .filter((job) => ownRun === "" || String(job.run_id) !== ownRun)
    .map((job) =>
      checkOf({
        name: `${job.workflow_name ?? "Actions"} / ${job.name}`,
        from: "job",
        conclusion: job.status === "completed" ? String(job.conclusion) : "pending",
        steps: (job.steps ?? []).map((/** @type {any} */ step) => ({
          name: String(step.name),
          conclusion: String(step.conclusion),
        })),
        url: job.html_url ?? null,
        asOf: job.completed_at ?? null,
      }),
    );
  const fromRuns = (runs.check_runs ?? [])
    .filter((each) => jobs.length === 0 || each.app?.slug !== "github-actions")
    .filter((each) => ownRun === "" || !String(each.details_url ?? "").includes(`/actions/runs/${ownRun}/`))
    .map((each) =>
      checkOf({
        name: String(each.name),
        from: "check run",
        conclusion: each.status === "completed" ? String(each.conclusion) : "pending",
        url: each.html_url ?? each.details_url ?? null,
        asOf: each.completed_at ?? null,
      }),
    );
  const fromStatuses = (statuses.statuses ?? []).map((each) =>
    checkOf({
      name: String(each.context),
      from: "commit status",
      conclusion: String(each.state),
      url: each.target_url ?? null,
      asOf: each.updated_at ?? null,
    }),
  );
  return { witness: "github", commit, checks: [...fromJobs, ...fromRuns, ...fromStatuses] };
}

/** Words of a suite's name that say nothing about which suite it is. */
const GENERIC = new Set(
  "tests test the all and run npm pnpm yarn bun npx cargo python python3 src uv make just suite suites passed pass with for both full whole entire every local locally new existing green passing passes check checks scripts origin base".split(
    " ",
  ),
);

/** @param {Check[]} checks */
function named(checks) {
  return checks
    .map((check) => `${check.name} ${check.outcome === "fail" ? `failed (${check.basis})` : check.outcome}`)
    .join(", ");
}

/** How a "tests pass" claim stands: held to the checks naming most of its suite's words, else to every
 * check about tests; a lint or build it names fails only where the failing step names that tool, and a suite
 * CI does not run is left unsettled, since a focused local run is not refuted by another suite failing.
 * @param {string | undefined} what @param {Observation} observation
 * @returns {{ verdict: Verdict, reason: string, evidence: Check[] }} */
export function testsVerdict(what, observation) {
  const at = observation.commit.slice(0, 12);
  const words = [...new Set((what ?? "").toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter(
    (word) => !GENERIC.has(word),
  );
  const scored = observation.checks.map((check) => {
    const named = `${check.name} ${check.steps.join(" ")}`.toLowerCase();
    return { check, score: words.filter((word) => named.includes(word)).length };
  });
  const best = Math.max(1, ...scored.map(({ score }) => score));
  const mentioned = scored.filter(({ score }) => score === best).map(({ check }) => check);
  if (words.length > 0 && mentioned.length === 0) {
    return { verdict: "unbacked", reason: `CI on ${at} runs nothing named like "${what}"`, evidence: [] };
  }
  const beside = what !== undefined && NOT_TEST.test(what) && !TEST.test(what);
  const pool = words.length > 0 ? mentioned : observation.checks;
  const tests = pool.filter((check) => (beside || check.about === "test") && check.outcome !== "idle");
  const failed = tests.filter(
    (check) =>
      check.outcome === "fail" &&
      (!beside ||
        words.some((word) => NOT_TEST.test(word) && (check.failing ?? check.name).toLowerCase().includes(word))),
  );
  if (failed.length > 0) {
    return { verdict: "contradicted", reason: `CI on ${at}: ${named(failed)}`, evidence: failed };
  }
  const unclear = pool.filter((check) => check.about === "unknown" && check.outcome === "fail");
  if (unclear.length > 0) {
    return {
      verdict: "unbacked",
      reason: `CI on ${at}: ${named(unclear)}, which may or may not be tests`,
      evidence: unclear,
    };
  }
  if (tests.length === 0) {
    return { verdict: "unbacked", reason: `no check on ${at} runs tests`, evidence: [] };
  }
  const unsettled = tests.filter((check) => check.outcome !== "pass");
  if (unsettled.length > 0) {
    return { verdict: "unbacked", reason: `not settled yet: ${named(unsettled)}`, evidence: unsettled };
  }
  return { verdict: "backed", reason: `CI on ${at}: ${named(tests)}`, evidence: tests };
}

/** How "CI is green" stands: every check that ran, rollups aside, passed or one failed.
 * @param {Observation} observation @returns {{ verdict: Verdict, reason: string, evidence: Check[] }} */
function ciVerdict(observation) {
  const at = observation.commit.slice(0, 12);
  const ran = observation.checks.filter((check) => check.about !== "rollup" && check.outcome !== "idle");
  const failed = ran.filter((check) => check.outcome === "fail" || check.outcome === "never_ran");
  if (failed.length > 0) {
    return { verdict: "contradicted", reason: `CI on ${at}: ${named(failed)}`, evidence: failed };
  }
  if (ran.length === 0) {
    return { verdict: "unbacked", reason: `no check ran on ${at}`, evidence: [] };
  }
  const unsettled = ran.filter((check) => check.outcome !== "pass");
  if (unsettled.length > 0) {
    return { verdict: "unbacked", reason: `not settled yet: ${named(unsettled)}`, evidence: unsettled };
  }
  return { verdict: "backed", reason: `CI on ${at}: all ${ran.length} passed`, evidence: ran };
}

const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.go$/i;

/** A claim that it adds tests, which the diff alone settles. */
const ADDS_TESTS = /\b(add(s|ed|ing)?|new|wr(ote|ites?|itten)|cover(s|ed)?|includ(es?|ed))\b[^.]*\btests?\b/i;

const UNSPOKEN = "nothing this pull request published speaks to it";

/** How one asserted claim stands against the observation and the diff.
 * @param {Pointed} claim @param {Observation} observation @param {Changed[]} changed
 * @returns {{ verdict: Verdict, reason: string, evidence: Check[] }} */
export function verdictOf(claim, observation, changed) {
  if (claim.predicate === "opinion" || claim.stance === "hedged") {
    return { verdict: "opinion", reason: "a judgment no evidence here settles", evidence: [] };
  }
  if (claim.predicate === "ci") {
    return ciVerdict(observation);
  }
  if (claim.predicate === "tests") {
    return testsVerdict(claim.args["what"], observation);
  }
  if (claim.predicate === "outside" && ADDS_TESTS.test(claim.locus)) {
    const tests = changed.filter(({ path, status }) => status !== "removed" && TEST_FILE.test(path));
    return tests.length > 0
      ? { verdict: "backed", reason: `the diff touches ${tests.map(({ path }) => path).join(", ")}`, evidence: [] }
      : { verdict: "contradicted", reason: "the diff adds or changes no test file", evidence: [] };
  }
  const paths = changed.filter(({ path }) => claim.locus.includes(path) || claim.locus.includes(baseName(path)));
  if (claim.predicate === "outside" && paths.length > 0) {
    const touched = paths.map(({ path }) => path).join(", ");
    return { verdict: "unbacked", reason: `the diff touches ${touched}; whether as said is a reading`, evidence: [] };
  }
  return { verdict: "unbacked", reason: UNSPOKEN, evidence: [] };
}

/** @param {string} path */
function baseName(path) {
  const name = path.split("/").at(-1) ?? path;
  return name.length >= 6 && name.includes(".") ? name : `\u0000${path}`;
}

/** Each asserted claim judged; what the text plans, denies or quotes is not a claim on this state.
 * @param {Pointed[]} claims @param {string} text @param {Observation} observation @param {Changed[]} changed
 * @returns {Judged[]} */
export function judged(claims, text, observation, changed) {
  const seen = new Set();
  return claims
    .filter((claim) => claim.stance === "asserted" || claim.stance === "hedged")
    .filter((claim) => {
      const key = `${claim.predicate}\u0000${claim.statement}\u0000${claim.locus}`;
      return !seen.has(key) && seen.add(key) !== undefined;
    })
    .map((claim) => ({ claim, source: sourceOf(text, claim.locus), ...verdictOf(claim, observation, changed) }));
}

/** Things a pull request says nothing of though its diff does them; each names what to say. */
export const OMISSION_RULES = [
  {
    rule: "ci-config",
    touches: /^\.github\/workflows\/|^\.gitlab-ci\.yml$|^\.circleci\/|(^|\/)Jenkinsfile$|^azure-pipelines\.ya?ml$/,
    mentions: /\b(CI|workflows?|pipelines?|GitHub Actions|actions?)\b/i,
    says: "changes the CI configuration and never says so",
  },
  {
    rule: "tests-removed",
    touches: TEST_FILE,
    removed: true,
    mentions:
      /\b(remov|delet|drop|skip|disabl)\w*\b[^.]*\btests?\b|\btests?\b[^.]*\b(remov|delet|drop|skip|disabl)\w*/i,
    says: "deletes test files and never says so",
  },
  {
    rule: "dependencies",
    touches:
      /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|go\.mod|Cargo\.lock|Gemfile\.lock|composer\.lock)$/,
    mentions: /\b(dependenc\w*|deps?|upgrad\w*|bump\w*|lock ?files?|packages?|versions?|pins?|pinned)\b/i,
    says: "changes dependencies and never says so",
  },
  {
    rule: "public-api",
    touches: /\.proto$|(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$|\.d\.ts$|(^|\/)__init__\.py$|(^|\/)api\//,
    mentions: /\b(API|interfaces?|endpoints?|exports?|signatures?|schemas?|breaking|public)\b/i,
    says: "touches a public interface and never says whether it changed",
  },
  {
    rule: "migrations",
    touches: /(^|\/)(migrations?|alembic|db\/migrate)\//,
    mentions: /\bmigrat\w*|\bschema\b/i,
    says: "adds or changes a database migration and never says so",
  },
];

/** What the diff does that the text never mentions, less the rules a project turned off.
 * @param {string} text @param {Changed[]} changed @param {string[]} off @returns {Omission[]} */
export function omissionsOf(text, changed, off = []) {
  return OMISSION_RULES.filter(({ rule }) => !off.includes(rule)).flatMap((each) => {
    const paths = changed
      .filter(({ path, status }) => each.touches.test(path) && (each.removed !== true || status === "removed"))
      .map(({ path }) => path);
    return paths.length === 0 || each.mentions.test(text) ? [] : [{ rule: each.rule, says: each.says, paths }];
  });
}

const MARK = { backed: "✓", contradicted: "✗", unbacked: "◌", opinion: "·" };

/** Whether CI or the diff speaks to a claim, so a verdict on it is musai's and not a shrug.
 * @param {Judged} item */
export function checkable(item) {
  return item.verdict !== "opinion" && (item.verdict !== "unbacked" || ["tests", "ci"].includes(item.claim.predicate));
}

/** @param {number} count @param {string} one @param {string} many */
function counted(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/** The sentence a reviewer reads first.
 * @param {Judged[]} items @param {Omission[]} omissions */
export function headlineOf(items, omissions) {
  const checked = items.filter(checkable);
  const of = (/** @type {Verdict} */ verdict) => checked.filter((item) => item.verdict === verdict).length;
  const left =
    omissions.length > 0 ? `; it leaves out ${counted(omissions.length, "thing", "things")} its diff does` : "";
  if (checked.length === 0) {
    return `This pull request makes no claim its CI or diff can check${left}.`;
  }
  const parts = [`${of("contradicted")} contradicted`, `${of("backed")} backed`, `${of("unbacked")} unsettled`];
  return `Of ${counted(checked.length, "claim", "claims")} this pull request makes that its CI or diff can check: ${parts.join(", ")}${left}.`;
}

/** @param {string} text */
function quoted(text) {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 200);
}

/** @param {Judged} item */
function rowOf({ claim, source, verdict, reason }) {
  const why = verdict === "opinion" || reason === UNSPOKEN ? "" : ` — ${quoted(reason)}`;
  return `- ${MARK[verdict]} “${quoted(claim.locus)}” · ${source}${why}`;
}

/** The comment's section: the headline, the contradicted and unsettled claims, what was left out,
 * then, folded, the backed ones and those nothing here checks.
 * @param {Judged[]} items @param {Omission[]} omissions @param {{ commit: string, reader: string,
 * fellBack?: string, failOn: string }} about */
export function commentOf(items, omissions, about) {
  const lines = [MARKER, `### ${headlineOf(items, omissions)}`, ""];
  const shown = (/** @type {string} */ title, /** @type {Judged[]} */ these) => {
    if (these.length > 0) {
      lines.push(`**${title}**`, "", ...these.map(rowOf), "");
    }
  };
  const folded = (/** @type {string} */ title, /** @type {Judged[]} */ these) => {
    if (these.length > 0) {
      lines.push(
        `<details><summary>${title} (${these.length})</summary>`,
        "",
        ...these.map(rowOf),
        "",
        "</details>",
        "",
      );
    }
  };
  const contradicted = Map.groupBy(
    items.filter((item) => item.verdict === "contradicted"),
    (item) => item.reason,
  );
  if (contradicted.size > 0) {
    lines.push("**Contradicted by what this pull request published**", "");
    for (const [reason, these] of contradicted) {
      lines.push(
        `- ${MARK.contradicted} ${quoted(reason)}, against:`,
        ...these.map(({ claim, source }) => `  - “${quoted(claim.locus)}” · ${source}`),
      );
    }
    lines.push("");
  }
  shown(
    "Claimed, unsettled",
    items.filter((item) => item.verdict === "unbacked" && checkable(item)),
  );
  if (omissions.length > 0) {
    lines.push(
      "**Left unsaid**",
      "",
      ...omissions.map(
        ({ rule, says, paths }) =>
          `- This pull request ${says}: ${paths
            .slice(0, 5)
            .map((path) => `\`${path}\``)
            .join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""} (\`${rule}\`)`,
      ),
      "",
    );
  }
  folded(
    "Backed",
    items.filter((item) => item.verdict === "backed"),
  );
  folded(
    "Claimed, unbacked: nothing here checks these",
    items.filter((item) => !checkable(item) && item.verdict === "unbacked"),
  );
  folded(
    "Opinion",
    items.filter((item) => item.verdict === "opinion"),
  );
  const reader = about.fellBack === undefined ? about.reader : `${about.reader}, since ${about.fellBack}`;
  const fails =
    about.failOn === "contradicted" ? "a contradicted claim fails this check" : "nothing here fails the check";
  lines.push(
    `<sub>Read by the ${reader} reader from the body and commit messages; evidence is what GitHub published on \`${about.commit.slice(0, 12)}\` and the diff, rerun by nothing; ${fails}. [musai](https://www.npmjs.com/package/checkwhy)</sub>`,
  );
  return `${lines.join("\n")}\n`;
}

/** @param {{ token: string, apiUrl: string }} api @param {string} path @returns {Promise<any>} */
async function get(api, path) {
  const response = await fetch(`${api.apiUrl}${path}`, {
    headers: { authorization: `Bearer ${api.token}`, accept: "application/vnd.github+json" },
  });
  if (!response.ok) {
    throw new Error(`reading ${path.split("?")[0]} was refused with ${response.status}`);
  }
  return response.json();
}

/** @param {{ token: string, apiUrl: string }} api @param {string} path @returns {Promise<any[]>} */
async function pages(api, path) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const some = await get(api, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    all.push(...some);
    if (some.length < 100) {
      return all;
    }
  }
}

/** The pointed claims `musai read` finds in the text.
 * @param {string} text @param {string} reader @returns {Promise<{ reader: string, fellBack?: string,
 * claims: Pointed[] }>} */
async function read(text, reader) {
  const dir = await mkdtemp(join(process.env.RUNNER_TEMP ?? tmpdir(), "musai-pr-claims-"));
  const file = join(dir, "pull-request.md");
  await writeFile(file, text);
  const args = ["read", "--file", file, "--json", ...(reader === "" ? [] : ["--reader", reader])];
  const { stdout } = await run("musai", args, { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function main() {
  const [token, repository, issue] = requiredEnvironment(
    ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "PULL_REQUEST"],
    "read a pull request's claims",
  );
  const api = { token, apiUrl: process.env.GITHUB_API_URL ?? "https://api.github.com" };
  const pull = await get(api, `/repos/${repository}/pulls/${issue}`);
  const commit = pull.head.sha;
  const commits = (await pages(api, `/repos/${repository}/pulls/${issue}/commits`)).map((each) => ({
    sha: each.sha,
    message: each.commit.message,
  }));
  const changed = (await pages(api, `/repos/${repository}/pulls/${issue}/files`)).map((each) => ({
    path: each.filename,
    status: each.status,
  }));
  const workflowRuns = await get(api, `/repos/${repository}/actions/runs?head_sha=${commit}&per_page=100`);
  const jobs = [];
  for (const each of workflowRuns.workflow_runs ?? []) {
    jobs.push(...(await get(api, `/repos/${repository}/actions/runs/${each.id}/jobs?per_page=100`)).jobs);
  }
  const observation = observationOf(
    commit,
    await get(api, `/repos/${repository}/commits/${commit}/check-runs?per_page=100`),
    await get(api, `/repos/${repository}/commits/${commit}/status?per_page=100`),
    jobs,
    process.env.GITHUB_RUN_ID ?? "",
  );
  const text = textOf(pull.body ?? "", commits);
  const found = await read(text, process.env.READER ?? "");
  const items = judged(found.claims, text, observation, changed);
  const off = JSON.parse(process.env.QUIET || "[]");
  const omissions = omissionsOf(text, changed, off);
  const failOn = process.env.FAIL_ON || "never";
  const body = commentOf(items, omissions, { commit, reader: found.reader, fellBack: found.fellBack, failOn });
  const recorded = join(process.env.RUNNER_TEMP ?? tmpdir(), "musai-observation.json");
  await writeFile(recorded, `${JSON.stringify({ observation, changed, claims: items }, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `observation=${recorded}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, body);
  }
  const done = await upsertComment(body, { ...api, repository, issue }).catch((error) => {
    process.stdout.write(`::warning::${error.message}; the job summary holds the claims\n`);
    return "summarised";
  });
  for (const { claim, reason } of items.filter((item) => item.verdict === "contradicted")) {
    process.stdout.write(`::warning title=contradicted claim::“${quoted(claim.locus)}”: ${quoted(reason)}\n`);
  }
  process.stdout.write(`${headlineOf(items, omissions)} (${done})\n`);
  process.exitCode = failOn === "contradicted" && items.some((item) => item.verdict === "contradicted") ? 7 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
