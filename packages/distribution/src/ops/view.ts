import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type OperationDescriptor, OperationError, openWorkspace, runHandler, storageOf } from "@musai/api-core";
import { versionString } from "@musai/records";
import { commandLine } from "@musai/run";
import { gatesFromConfig, loosenedGates } from "../gates.js";
import { renderMarkdown } from "./render.js";
import { worldReview } from "./scribe.js";
import { type ClaimWhyOutput, claimWhy } from "./why.js";

export interface ViewInput {
  readonly out?: string;
  readonly by?: string;
  readonly world?: string;
}

/** A world as the page shows it: its overview and how much of it no person has accepted. */
interface WorldSection {
  readonly world: string;
  readonly overview: string;
  readonly statements: number;
  readonly unreviewed: number;
}

export interface ViewOutput {
  /** The world's statements no person has accepted, where a world was asked for. */
  readonly unreviewed?: number;
  readonly file: string;
  readonly claims: number;
  readonly holds: number;
  readonly loosened: readonly string[];
}

/** One claim as the page shows it: who said it, what backs it, and what moved under it. */
interface Row {
  readonly statement: string;
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  readonly short: string;
  readonly who: string;
  readonly at: string;
  readonly why: ClaimWhyOutput | undefined;
}

const VIEW_FILE = "view.html";

const LABEL_ORDER = ["fails", "open", "holds"] as const;

function escaped(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** The session a claim was said in, else its principal: the page groups by who said what. */
function whoOf(asserted: readonly { principal: string; principalClass: string; session?: string }[]): string {
  const first = asserted[0];
  if (first === undefined) {
    return "unattributed";
  }
  return first.session === undefined ? `${first.principalClass} ${first.principal}` : `session ${first.session}`;
}

function movedLines(why: ClaimWhyOutput | undefined): string[] {
  if (why === undefined) {
    return [];
  }
  const readings = (why.changed?.readings ?? []).map(
    ({ subject, from, to }) => `${subject} moved from ${from.slice(0, 12)} to ${to.slice(0, 12)}`,
  );
  const files = (why.changed?.files ?? []).map(({ path, change }) => `${path} ${change}`);
  const moves = (why.moves ?? []).map(({ subject, cause }) => `${subject} ${cause}`);
  return [...readings, ...files, ...moves];
}

const WORD_SHOWN = 48;

/** A command as one glance reads it, each long word (a jq program, a SHA) cut short. */
function glance(command: readonly string[]): string {
  return commandLine(command.map((word) => (word.length <= WORD_SHOWN ? word : `${word.slice(0, WORD_SHOWN - 1)}…`)));
}

function rowHtml(row: Row): string {
  const run = row.why?.runs[0];
  const said = run?.outputTail?.filter((line) => line.trim() !== "").at(-1);
  const moved = movedLines(row.why);
  const facts = [
    run === undefined
      ? undefined
      : `<details><summary><code>${escaped(glance(run.command))}</code> · exit ${run.exitCode}</summary><code>${escaped(commandLine(run.command))}</code></details>`,
    said === undefined || row.label !== "fails" ? undefined : `said: <code>${escaped(said)}</code>`,
    row.label === "open" && row.reason !== null ? `open: ${escaped(row.why?.detail ?? row.reason)}` : undefined,
    moved.length === 0 ? undefined : `moved: ${moved.map(escaped).join("; ")}`,
    `<code>musai why ${row.short}</code>`,
  ].filter((fact) => fact !== undefined);
  return [
    `<li class="${row.label}"><span class="label">${row.label}</span>`,
    `<span class="sentence">${escaped(row.statement)}</span> <span class="short">${row.short}</span>`,
    `<div class="facts">${facts.map((fact) => `<div>${fact}</div>`).join("")}</div></li>`,
  ].join("");
}

const STYLE = `
:root{--bg:#fbfaf7;--fg:#1d1d1b;--muted:#6b6862;--line:#e4e1da;--holds:#2f7d4f;--fails:#b3362f;--open:#9a6b12}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe6;--muted:#9a978f;--line:#2e2d2a;--holds:#5cbf84;--fails:#ef6f66;--open:#d9a53f}}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:860px;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 8px;color:var(--muted);font-weight:600}
.tally{color:var(--muted)}.gates{border:1px solid var(--open);color:var(--open);padding:8px 12px;border-radius:6px;margin:12px 0}
ul{list-style:none;padding:0;margin:0}li{border-top:1px solid var(--line);padding:10px 0}
.label{display:inline-block;min-width:44px;font-weight:600;margin-right:8px}
.holds .label{color:var(--holds)}.fails .label{color:var(--fails)}.open .label{color:var(--open)}
.short{color:var(--muted);font-size:12px}.facts{color:var(--muted);font-size:13px;margin:4px 0 0 52px;overflow-wrap:anywhere}
code{font:12px ui-monospace,monospace}pre{font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:6px;padding:10px 12px}summary{cursor:pointer}.hint{color:var(--muted);font-size:13px}details>code{display:block;margin:4px 0}
`;

function worldHtml(section: WorldSection): string {
  const accepted = section.statements - section.unreviewed;
  return [
    `<h2>world ${escaped(section.world)} · ${section.statements} statements, ${accepted} attested by a person, ${section.unreviewed} by none</h2>`,
    `<pre>${escaped(section.overview)}</pre>`,
    section.unreviewed === 0
      ? ""
      : `<div class="hint">accept a scribed passage once you have read it: <code>musai scribe &lt;source&gt; --world ${escaped(section.world)} --accept &lt;n&gt;</code></div>`,
  ].join("");
}

function pageHtml(
  rows: readonly Row[],
  loosened: readonly string[],
  where: string,
  world: WorldSection | undefined,
): string {
  const count = (label: string) => rows.filter((row) => row.label === label).length;
  const groups = new Map<string, Row[]>();
  for (const row of [...rows].sort((one, other) => other.at.localeCompare(one.at))) {
    groups.set(row.who, [...(groups.get(row.who) ?? []), row]);
  }
  const sections = [...groups].map(([who, held]) => {
    const ordered = [...held].sort((one, other) => LABEL_ORDER.indexOf(one.label) - LABEL_ORDER.indexOf(other.label));
    return `<h2>${escaped(who)} · ${escaped(held[0]!.at.slice(0, 16).replace("T", " "))}</h2><ul>${ordered.map(rowHtml).join("")}</ul>`;
  });
  return [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>musai ledger</title><style>${STYLE}</style></head><body>`,
    `<h1>What was said here, and whether it still holds</h1>`,
    `<div class="tally">${escaped(where)} · ${rows.length} claims: ${count("holds")} hold, ${count("fails")} fail, ${count("open")} open · read from the receipts, nothing run</div>`,
    loosened.length === 0 ? "" : `<div class="gates">Loosened gates: ${loosened.map(escaped).join(", ")}</div>`,
    world === undefined ? "" : worldHtml(world),
    rows.length === 0 ? (world === undefined ? `<p>No claims here yet.</p>` : "") : sections.join(""),
    `</body></html>`,
  ].join("\n");
}

/** `view@1`: the claims here as a page a person reads, grouped by the session that said them. */
export const view: OperationDescriptor<ViewInput, ViewOutput> = {
  id: "view",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      out: {
        type: "string",
        minLength: 1,
        description: "where to write the page; view.html in .musai/local by default",
      },
      by: {
        type: "string",
        minLength: 1,
        description: "only the claims one asserted: session, a key, an alias, or <harness>:<id>",
      },
      world: {
        type: "string",
        minLength: 1,
        description: "also show this world: its overview and how many statements no person has accepted",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["file", "claims", "holds", "loosened"],
    properties: {
      unreviewed: { type: "integer", minimum: 0 },
      file: { type: "string" },
      claims: { type: "integer", minimum: 0 },
      holds: { type: "integer", minimum: 0 },
      loosened: { type: "array", items: { type: "string" } },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  readsClaims: true,
  reasons: ["invalid-input", "no-such-record", "workspace-incomplete"],
  documentation:
    "For a person who wants to judge what agents said here: writes an HTML page of every claim, grouped by the session that said it, each with the command that backs it, how it ended, what moved under it and the command that checks it again, running nothing. Loosened gates head the page; with world, the world's overview and how many of its statements are a model's reading no person has accepted come first.",
  paths: ["out"],
  cli: {
    verb: "view",
    positional: [],
    flags: ["out", "by", "world"],
    describe: "write the claims here as a page to read: who said each, what backs it, what moved",
  },
  renderText: (output) =>
    `${output.claims} claims, ${output.holds} holding${output.unreviewed === undefined ? "" : `, ${output.unreviewed} world statements unreviewed`}, written to ${output.file}${output.loosened.length === 0 ? "" : `; loosened gates: ${output.loosened.join(", ")}`}`,
  exitCode: () => 0,
  async handler(input, context) {
    const planned = { ...context, mode: "plan" as const };
    const listed = await runHandler(renderMarkdown, input.by === undefined ? {} : { by: input.by }, planned);
    const rows: Row[] = [];
    for (const claim of listed.claims ?? []) {
      const why = await runHandler(claimWhy, { claim: claim.short }, planned).catch(() => undefined);
      const asserted = claim.assertedBy ?? [];
      rows.push({
        statement: claim.statement,
        label: claim.label,
        reason: claim.reason,
        short: claim.short,
        who: whoOf(asserted),
        at: asserted[0]?.at ?? "",
        why,
      });
    }
    const loosened = loosenedGates(gatesFromConfig(await storageOf(context).config()));
    const opened = await openWorkspace(context);
    const file = input.out === undefined ? join(opened.localDir, VIEW_FILE) : resolve(input.out);
    const reviewed = input.world === undefined ? null : await worldReview(opened, input.world);
    if (input.world !== undefined && reviewed === null) {
      throw new OperationError({
        reason: "invalid-input",
        about: ["world"],
        detail: `no world module is installed here to read ${input.world} with; \`musai init --modules musai.world\` installs it`,
      });
    }
    const world = reviewed === null || input.world === undefined ? undefined : { world: input.world, ...reviewed };
    await writeFile(file, pageHtml(rows, loosened, context.checkout ?? context.workspace, world));
    return {
      file,
      claims: rows.length,
      holds: rows.filter((row) => row.label === "holds").length,
      loosened,
      ...(world === undefined ? {} : { unreviewed: world.unreviewed }),
    };
  },
};
