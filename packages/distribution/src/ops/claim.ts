import type { OperationContext, OperationDescriptor, Workspace } from "@musai/api-core";
import { checkReceiptsOf, floorAction, openWorkspace } from "@musai/api-core";
import {
  type ClaimRecord,
  exitCodeForLabel,
  type PerformedRunRecord,
  type RecordId,
  versionString,
} from "@musai/records";
import { commandLine } from "@musai/run";
import { allow, type PolicyVerdict } from "@musai/trust";
import type { Narrowing } from "../adoptions.js";
import { ASSERTERS_SCHEMA, type Asserter, assertersLine, assertersOf } from "../asserted.js";
import { isReadClaim, readSourcesOf } from "../cite.js";
import { decidingRun, type LabelledClaim, labelledClaim, type StatusMove } from "../claim.js";
import { elsewhereAt, elsewhereText, namesHere, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE } from "../core.js";
import { DIVERGED_SCHEMA, type DivergedReceipt, divergedLines, divergedReceipts } from "../diverged.js";
import {
  CONTROL_ANSWER_SCHEMA,
  type ControlAnswer,
  familyHeading,
  familyLabel,
  familyNamed,
  memberControl,
} from "../family.js";
import { blindImageLines, newerTagLines } from "../image-notes.js";
import { CLAIM_STATUS_OPERATION } from "../operation-ids.js";
import { markOf } from "../text.js";
import { imagesUnsettled } from "./check.js";

export interface ClaimStatusInput {
  readonly claim: string;
  /** The ref the deciding receipt would count on, such as a pull request's base. */
  readonly ref?: string;
}

/** The record a status's winning node stands on: the run under a receipt or a rule, with the
 * command it ran, or a ruling. */
export type DecidingRecord =
  | { readonly kind: "run"; readonly id: string; readonly command: readonly string[] }
  | { readonly kind: "ruling" | "floor"; readonly id: string };

export interface ClaimStatusOutput {
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  /** The slot's first hex digits, as `check` prints them; absent from a family's output. */
  readonly short: string;
  readonly decidedBy: DecidingRecord | null;
  /** The exit code of the run that decided the claim or could not, `null` where no run answered. */
  readonly exitCode: number | null;
  readonly comparison: {
    readonly winner: string;
    readonly rival: string | null;
    readonly via: string;
    readonly corroborated: readonly string[];
  };
  /** Why the claim reads open, when its own check said why, or which sibling's
   * unrun check the ruling deciding it waits on. */
  readonly detail?: string;
  /** The program the deciding run seems to have missed, where its exit and output say so. */
  readonly hint?: string;
  readonly decidedOnStaleEvidence?: true;
  /** The trust branch's floor at the ref asked for, over the run that decided the claim. */
  readonly floor?: PolicyVerdict;
  /** Per subject, what moved, lapsed or was not read again under a stale, expired, unmeasured or
   * defended claim, so a consumer never reads it from `detail`. */
  readonly moves?: readonly StatusMove[];
  /** A narrowing of its inputs that was adopted, or withdrawn, returning it to the whole tree. */
  readonly narrowing?: Narrowing;
  /** Set where this call ran the claim's command again, the receipt it had no longer matching the
   * files it reads. */
  readonly reran?: true;
  /** A family's sentence, and each member's target. */
  readonly statement?: string;
  readonly target?: string;
  readonly control?: ControlAnswer;
  /** A family's claims, one per target. */
  readonly members?: readonly ClaimStatusOutput[];
  /** What the claim does not see: an image its command runs that it reads no input for, or a
   * newer tag the container engine holds than any it covers. */
  readonly notes?: readonly string[];
  /** The repository or folder the claim, or the family, stands in, where it is not the caller's. */
  readonly elsewhere?: string;
  /** Each principal that signed making or asserting the claim, earliest first. */
  readonly assertedBy?: readonly Asserter[];
  /** The sources a read claim was read from, its word below any run's. */
  readonly readFrom?: readonly string[];
  /** Each other session's latest receipt of the check over other bytes than this tree holds. */
  readonly diverged?: readonly DivergedReceipt[];
}

/** One subject's move as `status` and `why` answer it. */
export const STATUS_MOVES_SCHEMA = {
  type: "array",
  minItems: 1,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["subject", "cause", "cited", "now"],
    properties: {
      subject: { type: "string" },
      cause: { enum: ["moved", "expired", "unmeasured"] },
      cited: { type: ["string", "null"] },
      now: { type: ["string", "null"] },
      defendedBy: { type: "array", minItems: 1, items: { type: "string" } },
    },
  },
} as const;

function decidingRecordText(decidedBy: DecidingRecord): string {
  if (decidedBy.kind === "run") {
    return `run ${shortIdOf(decidedBy.id)} · ${commandLine(decidedBy.command)}`;
  }
  return decidedBy.kind === "floor" ? "the workspace's floor" : `ruling ${shortIdOf(decidedBy.id)}`;
}

function renderFamilyStatusText(output: ClaimStatusOutput): string {
  const members = output.members ?? [];
  const over = output.elsewhere === undefined ? "" : `, ${elsewhereText(output.elsewhere)}`;
  return [
    `${output.statement}, over ${members.length} ${members.length === 1 ? "target" : "targets"}${over}:`,
    ...members.flatMap((member) => {
      const [head, ...rest] = renderClaimStatusText(member).split("\n");
      const placed = head!.replace(` · ${member.short}`, ` on ${member.target} · ${member.short}`);
      return [placed, ...rest.map((line) => `  ${line}`)];
    }),
    ...(output.notes ?? []),
  ].join("\n");
}

function renderClaimStatusText(output: ClaimStatusOutput): string {
  if (output.members !== undefined) {
    return renderFamilyStatusText(output);
  }
  const reasonText = output.label === "open" && output.reason !== null ? ` — ${output.reason}` : "";
  const readText = output.readFrom === undefined ? null : ` · read from ${output.readFrom.join(", ")}, not run`;
  const decidedText = readText ?? (output.decidedBy !== null ? ` · ${decidingRecordText(output.decidedBy)}` : "");
  const exitText = output.exitCode === null || readText !== null ? "" : ` · exit ${output.exitCode}`;
  const agreeing = output.comparison.corroborated.length;
  const agreeingText = agreeing > 0 ? `, with ${agreeing} more agreeing` : "";
  const staleText = output.decidedOnStaleEvidence ? ", decided on stale evidence" : "";
  const controlText = output.control === undefined ? "" : `\n${output.control.sentence}`;
  const detailText = output.detail !== undefined ? `\n${output.detail}` : "";
  const hintText = output.hint !== undefined ? `\n${output.hint}` : "";
  const floorText = output.floor?.ok === false ? `\n${output.floor.reason}` : "";
  const narrowingText =
    output.narrowing === undefined
      ? ""
      : `\nnarrowing ${output.narrowing.state} by adoption ${shortIdOf(output.narrowing.adoption)}${output.narrowing.reason === undefined ? "" : `: ${output.narrowing.reason}`}`;
  const ranText = output.reran
    ? "\nits receipt no longer matched what it reads, a file or an input such as an image tag, so its command ran again just now, and this is that run's verdict"
    : "";
  const notesText = (output.notes ?? []).map((note) => `\n${note}`).join("");
  const elsewhereLine = output.elsewhere === undefined ? "" : `\n${elsewhereText(output.elsewhere)}`;
  const asserted = assertersLine(output.assertedBy ?? []);
  const assertedText = asserted === undefined ? "" : `\n${asserted}`;
  const divergedText = divergedLines(output.diverged ?? [], shortIdOf)
    .map((line) => `\n${line}`)
    .join("");
  return `${markOf(output.label)} ${output.label} · ${output.short}${reasonText}${exitText}${decidedText}${ranText}${agreeingText}${staleText}${elsewhereLine}${controlText}${detailText}${hintText}${floorText}${narrowingText}${notesText}${divergedText}${assertedText}`;
}

/** An open claim names none: nothing decided it, whatever its comparison would have chosen. */
function decidingRecordOf(opened: Workspace, labelled: LabelledClaim): DecidingRecord | null {
  if (labelled.status.label === "open") {
    return null;
  }
  const winner = labelled.status.comparison.winner;
  if (labelled.rulingsById.has(winner)) {
    return { kind: "ruling", id: winner };
  }
  if (winner === opened.floor?.id) {
    return { kind: "floor", id: winner };
  }
  const run = decidingRun(labelled);
  return run === null ? null : { kind: "run", id: run.id, command: run.record.recipe.command };
}

/** The run whose exit the status reads: the one deciding it, or the one that could not; none for
 * a claim open for another reason, whose last exit would read as its answer. */
export function answeringRun(labelled: LabelledClaim): PerformedRunRecord | undefined {
  const { status } = labelled;
  if (status.label === "open") {
    return status.reason === "undecided" ? labelled.unsettledBy?.record : undefined;
  }
  return decidingRun(labelled)?.record;
}

/** Whether the deciding run landed in this call over a receipt of the claim held before it, so the
 * call ran the check again rather than for the first time. */
function ranAgain(opened: Workspace, labelled: LabelledClaim, run: string, heldBefore: string): boolean {
  if (opened.index.landedBy(run as RecordId, heldBefore)) {
    return false;
  }
  const claim = labelled.indexed.record as ClaimRecord;
  return checkReceiptsOf(opened.index, DECLARATIVE_RULE, labelled.indexed.id, claim).some(
    ({ recordId }) => recordId !== run && opened.index.landedBy(recordId, heldBefore),
  );
}

const STATUS_RESULT_PROPERTIES = {
  label: { enum: ["holds", "fails", "open"] },
  reason: { type: ["string", "null"] },
  short: { type: "string" },
  decidedBy: {
    oneOf: [
      { type: "null" },
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "id", "command"],
        properties: {
          kind: { const: "run" },
          id: { type: "string" },
          command: { type: "array", items: { type: "string" } },
        },
      },
      {
        type: "object",
        additionalProperties: false,
        required: ["kind", "id"],
        properties: { kind: { enum: ["ruling", "floor"] }, id: { type: "string" } },
      },
    ],
  },
  exitCode: { type: ["integer", "null"] },
  statement: { type: "string" },
  target: { type: "string" },
  control: CONTROL_ANSWER_SCHEMA,
  comparison: {
    type: "object",
    additionalProperties: false,
    required: ["winner", "rival", "via", "corroborated"],
    properties: {
      winner: { type: "string" },
      rival: { type: ["string", "null"] },
      via: { type: "string" },
      corroborated: { type: "array", items: { type: "string" } },
    },
  },
  detail: { type: "string" },
  hint: { type: "string" },
  moves: STATUS_MOVES_SCHEMA,
  decidedOnStaleEvidence: { const: true },
  floor: {
    oneOf: [
      { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { const: true } } },
      {
        type: "object",
        additionalProperties: false,
        required: ["ok", "key", "reason"],
        properties: { ok: { const: false }, key: { type: "string" }, reason: { type: "string" } },
      },
    ],
  },
  narrowing: {
    type: "object",
    additionalProperties: false,
    required: ["state", "adoption", "subjects"],
    properties: {
      state: { enum: ["adopted", "lapsed", "withdrawn"] },
      adoption: { type: "string" },
      reason: { type: "string" },
      subjects: { type: "array", items: { type: "string" } },
    },
  },
  reran: { const: true },
  notes: { type: "array", items: { type: "string" } },
  elsewhere: { type: "string" },
  assertedBy: ASSERTERS_SCHEMA,
  readFrom: { type: "array", items: { type: "string" } },
  diverged: DIVERGED_SCHEMA,
} as const;

/** `claim.status@4`: a claim's computed status. */
export const claimStatus: OperationDescriptor<ClaimStatusInput, ClaimStatusOutput> = {
  id: CLAIM_STATUS_OPERATION,
  version: versionString("4"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["claim"],
    properties: {
      claim: { type: "string", description: "a claim's sentence, its id, or a prefix of its id" },
      ref: { type: "string", pattern: "^refs/", description: "the ref the deciding receipt would count on" },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["label", "reason", "decidedBy", "exitCode", "comparison"],
    properties: {
      ...STATUS_RESULT_PROPERTIES,
      members: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["label", "reason", "short", "decidedBy", "exitCode", "comparison", "target"],
          properties: STATUS_RESULT_PROPERTIES,
        },
      },
    },
  },
  effect: "performs",
  authority: null,
  plans: true,
  readsClaims: true,
  reasons: ["declaration-conflict", "invalid-input", "no-such-record", "sibling-conflict"],
  documentation:
    "For when the user asks whether something is still true, or before you repeat a statement made earlier: finds the claim by its short id or its sentence. Where no file it read has changed it answers from the receipt it has, running nothing; where one has, it runs the command again now and says so. Ask this before running a proof by hand. Returns the verdict and the run that decides it. To know whether something is still true, ask it plainly: it reads every input again, an image tag included, and re-runs only what moved. Pass plan only when nothing may run at all; a plan cannot read an image or other input again, so a claim resting on one reads open, unmeasured, with when it was last read and what it answered then.",
  cli: {
    verb: "status",
    positional: ["claim"],
    flags: ["ref"],
    describe: "print a claim's computed status",
  },
  renderText: renderClaimStatusText,
  exitCode: (output) => exitCodeForLabel(output.label),
  async handler(input, context) {
    const family = await familyNamed(context, input.claim);
    if (family === null) {
      return claimStatusOf(input, context);
    }
    const members: ClaimStatusOutput[] = [];
    for (const { slot, target } of family.members) {
      const { elsewhere: _, ...member } = await claimStatusOf({ ...input, claim: slot, withinFamily: true }, context);
      members.push({ ...member, target });
    }
    const output: Omit<ClaimStatusOutput, "short"> = {
      label: familyLabel(members.map(({ label }) => label)),
      reason: members.find(({ label }) => label === "open")?.reason ?? null,
      statement: familyHeading(
        input.claim,
        family.members.map(({ target }) => target),
      ),
      decidedBy: null,
      exitCode: null,
      comparison: { winner: "(family)", rival: null, via: `a family of ${members.length} targets`, corroborated: [] },
      members,
      ...(await familyNotes(context, family.members)),
      ...(family.elsewhere === undefined ? {} : { elsewhere: family.elsewhere }),
    };
    return output as ClaimStatusOutput;
  },
};

async function claimStatusOf(
  input: ClaimStatusInput & { readonly withinFamily?: boolean },
  context: OperationContext,
): Promise<ClaimStatusOutput> {
  const opened = await openWorkspace(context);
  const heldBefore = opened.index.watermark();
  const labelled = await labelledClaim(opened, input.claim, context.mode === "plan" ? "recorded" : "perform");
  const { status, detail, hint, moves, narrowing } = labelled;
  const control = memberControl(labelled);
  const elsewhere = elsewhereAt(opened.index, labelled.indexed.slot, await namesHere(opened));
  const place = elsewhere === undefined ? {} : { elsewhere };
  const decidedBy = decidingRecordOf(opened, labelled);
  const reran =
    decidedBy?.kind === "run" && heldBefore !== null && ranAgain(opened, labelled, decidedBy.id, heldBefore);
  const floor =
    input.ref !== undefined && decidedBy?.kind === "run"
      ? allow(opened.policy, floorAction(decidedBy.id as RecordId, opened, input.ref))
      : undefined;
  const answered = answeringRun(labelled);
  const unsettled =
    reran && answered !== undefined
      ? await imagesUnsettled(answered, opened.localDir, (await opened.repository())?.top)
      : undefined;
  const claim = labelled.indexed.record as ClaimRecord;
  const asserters = await assertersOf(opened, labelled.indexed.id);
  const asserted = asserters.length === 0 ? {} : { assertedBy: asserters };
  const read = isReadClaim(claim) ? { readFrom: readSourcesOf(claim) } : {};
  const peers = await divergedReceipts(opened, labelled.indexed);
  const diverged = peers.length === 0 ? {} : { diverged: peers };
  const notes = [
    ...(await blindImageLines(opened, claim)),
    ...(input.withinFamily === true ? [] : await newerTagLines([claim])),
  ];
  if (unsettled !== undefined) {
    return {
      label: "open",
      reason: "undecided",
      short: shortIdOf(labelled.indexed.slot),
      decidedBy: null,
      exitCode: answered?.observation.exitCode ?? null,
      comparison: status.comparison,
      detail: unsettled,
      reran: true,
      ...(notes.length === 0 ? {} : { notes }),
      ...place,
      ...diverged,
      ...asserted,
    };
  }
  return {
    label: status.label,
    reason: status.label === "open" ? status.reason : null,
    short: shortIdOf(labelled.indexed.slot),
    decidedBy,
    exitCode: answeringRun(labelled)?.observation.exitCode ?? null,
    comparison: status.comparison,
    ...(detail !== undefined ? { detail } : {}),
    ...(hint !== undefined ? { hint } : {}),
    ...(status.label !== "open" && status.decidedOnStaleEvidence ? { decidedOnStaleEvidence: true } : {}),
    ...(floor === undefined ? {} : { floor }),
    ...(moves === undefined ? {} : { moves }),
    ...(narrowing === undefined ? {} : { narrowing }),
    ...(reran ? { reran: true as const } : {}),
    ...(control === undefined ? {} : { control }),
    ...(notes.length === 0 ? {} : { notes }),
    ...place,
    ...diverged,
    ...asserted,
    ...read,
  };
}

/** The notes a family answers with beside its members': the newer tags none of them covers. */
export async function familyNotes(
  context: OperationContext,
  family: readonly { readonly slot: string }[],
): Promise<{ readonly notes?: readonly string[] }> {
  const opened = await openWorkspace(context);
  const claims = family.flatMap(({ slot }) => {
    const record = opened.index.claimAtSlot(slot)?.record;
    return record?.kind === "claim" ? [record] : [];
  });
  const notes = await newerTagLines(claims);
  return notes.length === 0 ? {} : { notes };
}
