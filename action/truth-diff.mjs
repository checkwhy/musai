#!/usr/bin/env node
import { execFile } from "node:child_process";
import { appendFile, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { requiredEnvironment } from "./check-run.mjs";
import { docsOf, knownOf } from "./docs-check.mjs";

const run = promisify(execFile);

/** The hidden line a pull request's truth-diff comment is found by, so each push edits it. */
export const MARKER = "<!-- musai truth diff -->";
const RANK = { holds: 2, open: 1, fails: 0 };
const MARK = { holds: "✓", open: "◌", fails: "✗" };

/** @typedef {"holds" | "fails" | "open"} State */
/** @typedef {{ sentence: string, state: State, reason: string | null, where: string | null,
 * said: string[], rerun: string | null, why: string | null, changed: string[] }} Claim */
/** @typedef {{ rerun?: string, changed?: { files?: { path: string }[] } }} Why */
/** @typedef {Map<string, Claim>} Claims */
/** @typedef {{ claim: Claim, before: Claim }} Moved */
/** @typedef {(url: string, init: { method: string, headers: Record<string, string>, body?: string })
 * => Promise<Response>} Fetcher */

/** The claims `musai status --json` answers for, by sentence, each with what its `why` says.
 * @param {{ members?: { label: State, reason: string | null, short: string, target: string }[] }} status
 * @param {Map<string, Why>} whys @returns {Claims} */
export function claimsOfStatus(status, whys = new Map()) {
  return new Map(
    (status.members ?? []).map((member) => {
      const why = whys.get(member.short);
      return [
        member.target,
        {
          sentence: member.target,
          state: member.label,
          reason: member.reason,
          where: null,
          said: [],
          rerun: why?.rerun ?? null,
          why: `musai why ${member.short}`,
          changed: (why?.changed?.files ?? []).map(({ path }) => path),
        },
      ];
    }),
  );
}

/** Each docs example on each target as one claim, less those a known file names.
 * @param {import("./docs-check.mjs").Docs} docs @param {Set<string>} known @returns {Claims} */
export function claimsOfDocs(docs, known) {
  return new Map(
    docs.examples
      .filter((row) => !known.has(row.statement))
      .flatMap((row) =>
        row.checks.map((check) => {
          const sentence = check.target === undefined ? row.statement : `${row.statement} on ${check.target}`;
          return /** @type {const} */ ([
            sentence,
            {
              sentence,
              state: /** @type {State} */ (check.state),
              reason: null,
              where: `${row.file}:${row.line}`,
              said: check.said ?? [],
              rerun: check.rerun ?? null,
              why: null,
              changed: [],
            },
          ]);
        }),
      ),
  );
}

/** What a change did to the truth: what it made worse or better, added, dropped, or left unheld.
 * @param {Claims} base @param {Claims} head */
export function truthDiff(base, head) {
  /** @type {Moved[]} */ const worse = [];
  /** @type {Moved[]} */ const better = [];
  /** @type {Claim[]} */ const added = [];
  /** @type {Claim[]} */ const unheld = [];
  for (const [key, claim] of head) {
    const before = base.get(key);
    if (before === undefined) {
      added.push(claim);
    } else if (RANK[claim.state] < RANK[before.state]) {
      worse.push({ claim, before });
    } else if (RANK[claim.state] > RANK[before.state]) {
      better.push({ claim, before });
    } else if (claim.state !== "holds") {
      unheld.push(claim);
    }
  }
  const dropped = [...base].filter(([key]) => !head.has(key)).map(([, claim]) => claim);
  return { head: [...head.values()], worse, better, added, dropped, unheld };
}

/** A change harms the truth where it makes a claim worse or adds one that does not hold.
 * @param {ReturnType<typeof truthDiff>} diff */
export function harms(diff) {
  return diff.worse.length > 0 || diff.added.some((claim) => claim.state !== "holds");
}

/** @param {number} count @param {string} one @param {string} many */
function counted(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/** @param {Claim} claim */
function stateOf(claim) {
  return claim.reason === null ? claim.state : `${claim.state} (${claim.reason})`;
}

/** The one sentence a reviewer reads first: what this change made false or left unsettled.
 * @param {ReturnType<typeof truthDiff>} diff */
export function headlineOf(diff) {
  const harmed = [...diff.worse.map(({ claim }) => claim), ...diff.added.filter((claim) => claim.state !== "holds")];
  const falsified = harmed.filter((claim) => claim.state === "fails").length;
  const unsettled = harmed.length - falsified;
  if (harmed.length === 0) {
    const holding = diff.head.filter((claim) => claim.state === "holds").length;
    return `This change makes nothing false: ${holding} of ${counted(diff.head.length, "claim", "claims")} hold.`;
  }
  const parts = [
    ...(falsified > 0 ? [`makes ${counted(falsified, "sentence", "sentences")} false`] : []),
    ...(unsettled > 0 ? [`leaves ${counted(unsettled, "claim", "claims")} open`] : []),
  ];
  return `This change ${parts.join(" and ")}.`;
}

/** A claim's line, with what moved under it, what its run printed and how to run it again.
 * @param {Claim} claim @param {string} change */
function itemOf(claim, change) {
  const where = claim.where === null ? "" : ` · \`${claim.where}\``;
  const moved =
    claim.changed.length === 0 ? "" : `; since then ${claim.changed.map((path) => `\`${path}\``).join(", ")} changed`;
  const line = `- ${MARK[claim.state]} **${stateOf(claim)}**${where} · ${claim.sentence} — ${change}${moved}`;
  if (claim.said.length === 0) {
    const commands = [
      ...(claim.rerun === null ? [] : [`rerun \`${claim.rerun}\``]),
      ...(claim.why === null ? [] : [`\`${claim.why}\``]),
    ];
    return commands.length === 0 ? [line] : [line, `  ${commands.join(" · ")}`];
  }
  const rerun = claim.rerun === null ? [] : ["", "  To run it again:", "", "  ```sh", `  ${claim.rerun}`, "  ```"];
  return [
    line,
    "  <details><summary>what it printed</summary>",
    "",
    "  ```text",
    ...claim.said.map((said) => `  ${said}`),
    "  ```",
    ...rerun,
    "",
    "  </details>",
  ];
}

/** The pull request comment: the headline, each claim the change moved, then what it did not touch.
 * @param {ReturnType<typeof truthDiff>} diff @param {{ base: string, head: string }} commits */
export function commentOf(diff, { base, head }) {
  const tally = ["holds", "fails", "open"]
    .map((state) => [state, diff.head.filter((claim) => claim.state === state).length])
    .filter(([, count]) => count !== 0)
    .map(([state, count]) => `${count} ${state}`);
  const lines = [MARKER, `### ${headlineOf(diff)}`, ""];
  /** @param {string} title @param {string[][]} items */
  const section = (title, items) => {
    if (items.length > 0) {
      lines.push(`**${title}**`, "", ...items.flat(), "");
    }
  };
  section(
    "Made worse by this change",
    diff.worse.map(({ claim, before }) => itemOf(claim, `${stateOf(before)} on the base`)),
  );
  section(
    "Added by this change",
    diff.added.map((claim) => itemOf(claim, "new")),
  );
  section(
    "Made true by this change",
    diff.better.map(({ claim, before }) => itemOf(claim, `${stateOf(before)} on the base`)),
  );
  section(
    "Dropped by this change",
    diff.dropped.map((claim) => [`- ${claim.sentence} — ${stateOf(claim)} on the base, gone here`]),
  );
  if (diff.unheld.length > 0) {
    lines.push(
      `<details><summary>${counted(diff.unheld.length, "claim", "claims")} already not holding on the base, not counted against this change</summary>`,
      "",
      ...diff.unheld.map((claim) => `- ${MARK[claim.state]} ${stateOf(claim)} · ${claim.sentence}`),
      "",
      "</details>",
      "",
    );
  }
  lines.push(
    `<sub>${counted(diff.head.length, "claim", "claims")} on \`${head.slice(0, 12)}\`${tally.length > 0 ? `: ${tally.join(", ")}` : ""}, each checked again against the base \`${base.slice(0, 12)}\` by [musai](https://www.npmjs.com/package/checkwhy).</sub>`,
  );
  return `${lines.join("\n")}\n`;
}

/** @param {{ token: string, repository: string, apiUrl: string }} api */
function headersOf(api) {
  return {
    authorization: `Bearer ${api.token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  };
}

/** Edits the pull request's truth-diff comment, or posts it where none is; a refusal names the
 * status alone, since a body may echo the request and its token.
 * @param {string} body @param {{ token: string, repository: string, apiUrl: string, issue: string }} api
 * @param {Fetcher} fetcher @returns {Promise<string>} */
export async function upsertComment(body, api, fetcher = fetch) {
  const issue = `${api.apiUrl}/repos/${api.repository}/issues/${api.issue}/comments`;
  /** @param {Response} response @param {string} doing */
  const refused = (response, doing) => {
    if (!response.ok) {
      throw new Error(`${doing} the truth-diff comment was refused with ${response.status}`);
    }
  };
  for (let page = 1; ; page += 1) {
    const listed = await fetcher(`${issue}?per_page=100&page=${page}`, { method: "GET", headers: headersOf(api) });
    refused(listed, "finding");
    const comments = /** @type {{ id: number, body?: string }[]} */ (await listed.json());
    const ours = comments.find((comment) => comment.body?.startsWith(MARKER));
    if (ours !== undefined) {
      const edited = await fetcher(`${api.apiUrl}/repos/${api.repository}/issues/comments/${ours.id}`, {
        method: "PATCH",
        headers: headersOf(api),
        body: JSON.stringify({ body }),
      });
      refused(edited, "editing");
      return "edited";
    }
    if (comments.length < 100) {
      break;
    }
  }
  const posted = await fetcher(issue, { method: "POST", headers: headersOf(api), body: JSON.stringify({ body }) });
  refused(posted, "posting");
  return "posted";
}

/** @param {string[]} args @param {string} cwd */
async function git(args, cwd) {
  return (await run("git", args, { cwd })).stdout.trim();
}

/** The claims a tree answers for, its setup run first, every check run where the workspace holds
 * none for what it reads as it stands.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @returns {Promise<Claims>} */
async function claimsAt(cwd, env) {
  const setup = process.env.SETUP ?? "";
  if (setup.trim() !== "") {
    await run("sh", ["-c", setup], { cwd, env, maxBuffer: 256 * 1024 * 1024 });
  }
  if ((process.env.DOCS ?? "").trim() !== "") {
    const knownFile = process.env.KNOWN;
    const known = knownOf(knownFile ? await readFile(resolve(cwd, knownFile), "utf8").catch(() => "") : "");
    return claimsOfDocs(await docsOf(cwd, env), known);
  }
  const { stdout } = await run("musai", ["status", "--workspace", cwd, "--json"], {
    cwd,
    env,
    maxBuffer: 256 * 1024 * 1024,
  }).catch((failed) => failed);
  const status = JSON.parse(stdout);
  /** @type {Map<string, Why>} */
  const whys = new Map();
  for (const { label, short } of status.members ?? []) {
    if (label !== "holds") {
      const why = await run("musai", ["why", short, "--workspace", cwd, "--json"], { cwd, env }).catch(
        (failed) => failed,
      );
      whys.set(short, JSON.parse(why.stdout || "{}"));
    }
  }
  return claimsOfStatus(status, whys);
}

/** A `musai` first on PATH that runs the tree's own build, so each side is checked by its own code.
 * @param {string} root @param {string} cli */
async function treeMusai(root, cli) {
  const bin = join(process.env.RUNNER_TEMP ?? tmpdir(), "musai-truth-diff-bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "musai"), `#!/bin/sh\nexec node "${join(root, cli)}" "$@"\n`);
  await chmod(join(bin, "musai"), 0o755);
  return bin;
}

/** Both sides are checked out in turn in the one folder, so the head reuses each check the base ran
 * over what the change left alone; a checkout is forced since a check writes into a committed
 * workspace, which alone may differ from the commit, as a cache restores its runs into it. */
async function main() {
  const [token, repository, issue, against] = requiredEnvironment(
    ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "PULL_REQUEST", "AGAINST"],
    "comment a truth diff",
  );
  const cwd = resolve(process.env.WORKSPACE ?? ".");
  const root = await git(["rev-parse", "--show-toplevel"], cwd);
  const head = await git(["rev-parse", "HEAD"], root);
  const store = relative(root, join(cwd, ".musai")) || ".musai";
  const changed = await git(["status", "--porcelain", "--untracked-files=no", "--", ".", `:(exclude)${store}`], root);
  if (changed !== "") {
    throw new Error(
      "refusing to diff the truth: the tree has uncommitted changes, which checking out the base would lose",
    );
  }
  await git(["cat-file", "-e", `${against}^{commit}`], root).catch(() =>
    git(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", against], root),
  );
  const base = await git(["rev-parse", `${against}^{commit}`], root);
  const cli = process.env.MUSAI_CLI ?? "";
  /** @type {Claims[]} */
  const sides = [];
  try {
    for (const commit of [base, head]) {
      await git(["checkout", "--quiet", "--force", "--detach", commit], root);
      const path = cli === "" ? process.env.PATH : `${await treeMusai(root, cli)}${delimiter}${process.env.PATH}`;
      sides.push(await claimsAt(cwd, { ...process.env, PATH: path }));
    }
  } finally {
    await git(["checkout", "--quiet", "--force", "--detach", head], root);
  }
  const diff = truthDiff(/** @type {Claims} */ (sides[0]), /** @type {Claims} */ (sides[1]));
  const body = commentOf(diff, { base, head });
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, body);
  }
  const done = await upsertComment(body, {
    token,
    repository,
    issue,
    apiUrl: process.env.GITHUB_API_URL ?? "https://api.github.com",
  }).catch((error) => {
    process.stdout.write(`::warning::${error.message}; the job summary holds the diff\n`);
    return "summarised";
  });
  process.stdout.write(`${headlineOf(diff)} (${done})\n`);
  process.exitCode = harms(diff) ? 7 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
