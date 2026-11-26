import { readFile } from "node:fs/promises";
import { type OperationDescriptor, OperationError, openWorkspace, tooWide, type Workspace } from "@musai/api-core";
import {
  REFERENCE_PATTERN,
  type RecordId,
  repositoryNamedBy,
  splitReceiptsSection,
  versionString,
} from "@musai/records";
import { parseAnchors } from "../anchor/markdown.js";
import { ASSERTERS_SCHEMA, type Asserter, assertedBy, assertersOf } from "../asserted.js";
import { isReadClaim, readSourcesOf } from "../cite.js";
import { decidingRun, labelledClaim } from "../claim.js";
import { CHECK_CLAIM_TYPE, claimSlotNamed, elsewhereAt, elsewhereText, namesHere, shortIdOf } from "../claim-ref.js";
import { normalisedSentence } from "../near-claims.js";
import { RENDER_MARKDOWN_OPERATION } from "../operation-ids.js";
import { markdownCommand, markdownText, markOf, UNCHECKED_MARK } from "../text.js";

export interface RenderMarkdownInput {
  /** A markdown file whose footnotes resolve to claims in its receipts section. */
  readonly file?: string;
  /** Only the claims a principal or session asserted: `session` for the caller's own. */
  readonly by?: string;
}

/** One checklist line, as a reader that is not a person takes it. */
export interface RenderedClaim {
  readonly statement: string;
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  readonly short: string;
  readonly decidedOnStaleEvidence?: true;
  /** The repository or folder a claim a rendered file's line holds stands in, where it is not the
   * caller's. */
  readonly elsewhere?: string;
  /** Each principal that signed making or asserting the claim, earliest first. */
  readonly assertedBy?: readonly Asserter[];
}

export interface RenderMarkdownOutput {
  readonly markdown: string;
  /** The checklist's claims in its order, or those whose sentences a rendered file holds. */
  readonly claims?: readonly RenderedClaim[];
  /** How many check claims the workspace holds over other repositories, where it holds any. */
  readonly elsewhere?: number;
}

/** What backs a checklist line: the command its run ran, or the sources it was read from. */
type Backing = { readonly command: readonly string[] } | { readonly readFrom: readonly string[] } | null;

function checklistLine(claim: RenderedClaim, backing: Backing, unread: string | undefined): string {
  const { statement, label, reason, short, decidedOnStaleEvidence } = claim;
  const box = label === "holds" ? "x" : " ";
  const why = reason !== null ? ` (${reason})` : decidedOnStaleEvidence ? " (decided on stale evidence)" : "";
  const ran =
    backing === null
      ? ""
      : "command" in backing
        ? ` · ${markdownCommand(backing.command)}`
        : ` · read from ${backing.readFrom.map((source) => `\`${source}\``).join(", ")}, not run`;
  const since = unread === undefined ? "" : `\n  ${markdownText(unread)}`;
  return `- [${box}] ${markOf(label)} ${markdownText(statement)}${why}${ran} — \`musai why ${short}\`${since}`;
}

function elsewhereLine(elsewhere: number): string {
  const claims = elsewhere === 1 ? "1 claim over another repository" : `${elsewhere} claims over other repositories`;
  return `${claims} left out: \`musai render\` in a checkout of one lists its own.`;
}

/** Every name the repository or folder the call stands in answers to, as a check claim names it. */
async function standingNames(opened: Workspace): Promise<readonly string[]> {
  const repository = await opened.repository();
  if (repository === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: [opened.checkout],
      detail: `refusing to render: ${opened.checkout} is ${tooWide(opened.checkout)}, and the checklist is the check claims of the folder it is run in`,
    });
  }
  return namesHere(opened);
}

/** Each of the repository's check claims as one checklist line, read from its latest receipts,
 * counting those over the other repositories the workspace holds claims of. */
async function checklist(
  opened: Workspace,
  by: string | undefined,
  own: string | undefined,
): Promise<RenderMarkdownOutput> {
  const names = await standingNames(opened);
  const claims: RenderedClaim[] = [];
  const lines: string[] = [];
  let elsewhere = 0;
  for (const slot of opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE)) {
    const claim = opened.index.claimAtSlot(slot);
    if (claim?.record.kind !== "claim") {
      continue;
    }
    if (!names.includes(repositoryNamedBy(claim.record.conditions) ?? "")) {
      elsewhere += 1;
      continue;
    }
    const asserters = await assertersOf(opened, claim.id);
    if (by !== undefined && !assertedBy(asserters, by, own === undefined ? {} : { session: own })) {
      continue;
    }
    const labelled = await labelledClaim(opened, slot, "recorded");
    const { status } = labelled;
    const rendered: RenderedClaim = {
      statement: String(claim.record.conditions["statement"]),
      label: status.label,
      reason: status.label === "open" ? status.reason : null,
      short: shortIdOf(slot),
      ...(status.label !== "open" && status.decidedOnStaleEvidence ? { decidedOnStaleEvidence: true } : {}),
      ...(asserters.length === 0 ? {} : { assertedBy: asserters }),
    };
    claims.push(rendered);
    const run = decidingRun(labelled);
    // A render runs nothing, so a moving input says when it was read rather than reading holds.
    const unread = status.label === "open" && status.reason === "unmeasured" ? labelled.detail : undefined;
    const backing: Backing = isReadClaim(claim.record)
      ? { readFrom: readSourcesOf(claim.record) }
      : run === null
        ? null
        : { command: run.record.recipe.command };
    lines.push(checklistLine(rendered, backing, unread));
  }
  const none =
    by === undefined
      ? 'No checked claims here yet: `musai check "tests pass" -- <command>` makes one.'
      : `No checked claim here was asserted by ${by === "session" ? "this session" : by}.`;
  const listed = lines.length > 0 ? lines : [none];
  return {
    markdown: [...listed, ...(elsewhere === 0 ? [] : [elsewhereLine(elsewhere)])].join("\n"),
    claims,
    ...(elsewhere === 0 ? {} : { elsewhere }),
  };
}

/** How short a claim's sentence may be and still mark a line holding it. */
const MARKED_FLOOR = 12;

/** A claim whose sentence a line holds, or the sentence it was made over targets from. */
interface LineMatch {
  readonly slot: string;
  readonly target: string | null;
}

/** A check claim's sentence normalised, the part before a closing " on <target>", and where the
 * claim stands when that is not the caller's repository or folder. */
interface SentenceToMark {
  readonly slot: string;
  readonly whole: string;
  readonly before?: { readonly text: string; readonly target: string };
  readonly elsewhere?: string;
}

function sentencesToMark(opened: Workspace, names: readonly string[]): SentenceToMark[] {
  return opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE).flatMap((slot) => {
    const held = opened.index.claimAtSlot(slot)?.record;
    if (held?.kind !== "claim") {
      return [];
    }
    const statement = String(held.conditions["statement"]);
    const whole = normalisedSentence(statement);
    const at = statement.toLowerCase().lastIndexOf(" on ");
    const text = at === -1 ? "" : normalisedSentence(statement.slice(0, at));
    const target = at === -1 ? "" : statement.slice(at + " on ".length).replace(/[\s.!?;:,]+$/, "");
    const elsewhere = elsewhereAt(opened.index, slot, names);
    return whole.length < MARKED_FLOOR
      ? []
      : [
          {
            slot,
            whole,
            ...(text.length >= MARKED_FLOOR && target !== "" ? { before: { text, target } } : {}),
            ...(elsewhere === undefined ? {} : { elsewhere }),
          },
        ];
  });
}

/** The claims a line holds the sentence of, those over the caller's repository where any is,
 * else those over other places. */
function lineMatches(line: string, sentences: readonly SentenceToMark[]): LineMatch[] {
  const here = matchesAmong(
    line,
    sentences.filter(({ elsewhere }) => elsewhere === undefined),
  );
  return here.length > 0
    ? here
    : matchesAmong(
        line,
        sentences.filter(({ elsewhere }) => elsewhere !== undefined),
      );
}

/** The claims a line holds the sentence of, whole where any is, else by the sentence before a
 * target. */
function matchesAmong(line: string, sentences: readonly SentenceToMark[]): LineMatch[] {
  const normal = normalisedSentence(line);
  const whole = sentences.filter(({ whole }) => normal.includes(whole));
  if (whole.length > 0) {
    return whole.map(({ slot }) => ({ slot, target: null }));
  }
  return sentences.flatMap(({ slot, before }) =>
    before !== undefined && normal.includes(before.text) ? [{ slot, target: before.target }] : [],
  );
}

/** The file with each footnote and each line holding a claim's sentence marked with the claim's
 * state, an unchecked footnote with the unchecked mark, the rest as written. */
async function markedFile(
  opened: Workspace,
  file: string,
): Promise<{ readonly markdown: string; readonly claims: RenderedClaim[] }> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(file);
  } catch (error) {
    throw new OperationError({
      reason: "invalid-input",
      about: [file],
      detail: `refusing to render ${file}: it could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`,
    });
  }
  const marks = new Map<string, string>();
  for (const anchor of parseAnchors(bytes).anchors) {
    if (anchor.fullId === null) {
      continue;
    }
    if (!anchor.checked) {
      marks.set(anchor.label, UNCHECKED_MARK);
      continue;
    }
    const slot = claimSlotNamed(opened.index, anchor.fullId as RecordId);
    if (opened.index.claimAtSlot(slot) === undefined) {
      continue;
    }
    const { status } = await labelledClaim(opened, slot, "recorded");
    marks.set(anchor.label, markOf(status.label));
  }
  const text = new TextDecoder().decode(bytes);
  const { body } = splitReceiptsSection(text);
  const footnoted = body.replace(REFERENCE_PATTERN, (reference: string, label: string) => {
    const mark = marks.get(label);
    return mark === undefined ? reference : `${mark}${reference}`;
  });
  const names = await namesHere(opened);
  const sentences = sentencesToMark(opened, names);
  const states = new Map<string, RenderedClaim>();
  const claims: RenderedClaim[] = [];
  const lines: string[] = [];
  for (const line of footnoted.split("\n")) {
    // A line a footnote already binds to its claim is marked by that footnote alone.
    const matches = REFERENCE_PATTERN.test(line) ? [] : lineMatches(line, sentences);
    REFERENCE_PATTERN.lastIndex = 0;
    if (matches.length === 0) {
      lines.push(line);
      continue;
    }
    const shown: string[] = [];
    for (const { slot, target } of matches.sort((a, b) => ((a.target ?? "") < (b.target ?? "") ? -1 : 1))) {
      let rendered = states.get(slot);
      if (rendered === undefined) {
        const { status, indexed, runs } = await labelledClaim(opened, slot, "recorded");
        // A render reads no moving input again, so an unmeasured claim says what it last answered.
        const last = [...runs.values()][0]?.observation.exitCode;
        const answered = last === 0 ? ", last answered holds" : last === 1 ? ", last answered fails" : "";
        const elsewhere = elsewhereAt(opened.index, slot, names);
        rendered = {
          statement: String((indexed.record as { conditions: Record<string, unknown> }).conditions["statement"]),
          label: status.label,
          reason: status.label === "open" ? `${status.reason}${status.reason === "unmeasured" ? answered : ""}` : null,
          short: shortIdOf(slot),
          ...(elsewhere === undefined ? {} : { elsewhere }),
        };
        states.set(slot, rendered);
        claims.push(rendered);
      }
      const why = rendered.reason === null ? "" : `, ${rendered.reason}`;
      const over = rendered.elsewhere === undefined ? "" : `, ${elsewhereText(rendered.elsewhere)}`;
      shown.push(
        `${markOf(rendered.label)} ${rendered.label}${target === null ? "" : ` on ${target}`}${why} · ${rendered.short}${over}`,
      );
    }
    // Inside a table's first cell or after a bullet, so the line keeps its markdown shape.
    lines.push(line.replace(/^(\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|\|\s*)?)/, `$1(${shown.join(", ")}) `));
  }
  return { markdown: lines.join("\n") + text.slice(body.length), claims };
}

/** `render.markdown@2`: the repository's check claims as a checklist, or a markdown file with each
 * anchored claim marked, read from the latest receipts and never performed. */
export const renderMarkdown: OperationDescriptor<RenderMarkdownInput, RenderMarkdownOutput> = {
  id: RENDER_MARKDOWN_OPERATION,
  version: versionString("2"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      file: { type: "string", minLength: 1 },
      by: {
        type: "string",
        minLength: 1,
        description:
          "list only the claims this one asserted: session for the claims made in this session, or a key, an alias, or a session as <harness>:<id>",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["markdown"],
    properties: {
      markdown: { type: "string" },
      claims: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["statement", "label", "reason", "short"],
          properties: {
            statement: { type: "string" },
            label: { enum: ["holds", "fails", "open"] },
            reason: { type: ["string", "null"] },
            short: { type: "string" },
            decidedOnStaleEvidence: { const: true },
            elsewhere: { type: "string" },
            assertedBy: ASSERTERS_SCHEMA,
          },
        },
      },
      elsewhere: { type: "integer", minimum: 1 },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  readsClaims: true,
  reasons: ["invalid-input", "no-such-record", "workspace-incomplete"],
  documentation:
    "For when you arrive in a folder, or the user mentions a bug, statement or result that may have been checked before: lists every claim already checked here as a markdown checklist, each marked holds, fails or stale, running nothing. Look here before checking again; given a markdown file, marks the claims that file anchors instead. A file such as a NOTES.md table pairing each sentence with its evidence is what the file form is for: each line holding a claimed sentence, or the sentence a claim per target was made from, is marked with each claim's state and short id, the rest returned as written. Each claim names who asserted it, an agent or a person, under which key and in which session; pass by: session to list only what this session asserted.",
  paths: ["file"],
  cli: {
    verb: "render",
    positional: [],
    flags: ["file", "by"],
    describe:
      "print the checked claims of this folder or repository as a checklist, or mark a markdown file's anchored claims",
  },
  renderText: (output) => output.markdown,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    if (input.file === undefined) {
      const own = context.session === undefined ? undefined : `${context.session.harness}:${context.session.id}`;
      return checklist(opened, input.by, own);
    }
    const { markdown, claims } = await markedFile(opened, input.file);
    return claims.length === 0 ? { markdown } : { markdown, claims };
  },
};
