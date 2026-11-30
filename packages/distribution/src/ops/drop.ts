import {
  definedOperation,
  MINTED_ARRAY_SCHEMA,
  OperationError,
  type OperationHandler,
  type Workspace,
  type WriteResult,
} from "@musai/api-core";
import {
  type ClaimRecord,
  CURRENT_SCHEMA_VERSIONS,
  REPOSITORY_CONDITION,
  type RecordId,
  slotFor,
  versionString,
} from "@musai/records";
import {
  CHECK_CLAIM_TYPE,
  claimSlotNamed,
  FAMILY_CONDITION,
  familyMembers,
  namesHere,
  shortIdOf,
} from "../claim-ref.js";
import { DROPPED_CLAIM_TYPE } from "../core.js";
import { refuseRetiringAnothers } from "../retiring.js";

export interface ClaimDropInput {
  readonly claim: string;
}

export interface ClaimDropOutput extends WriteResult {
  readonly statement: string;
  /** The short id of each claim dropped: one, or every target of a family. */
  readonly dropped: readonly string[];
}

function renderClaimDropText(output: ClaimDropOutput): string {
  return [
    `dropped · ${output.dropped.join(", ")} · ${output.statement}`,
    `no verb answers for it from here on; \`musai check ${JSON.stringify(output.statement)} -- <command>\` makes it again`,
  ].join("\n");
}

/** The slots a name drops: a family's every target, or the one claim it names. */
function slotsNamed(opened: Workspace, named: string, names: readonly string[]): readonly string[] {
  const family = familyMembers(opened.index, named, names);
  if (family.members.length > 0 && family.elsewhere === undefined) {
    return family.members.map(({ slot }) => slot);
  }
  const slot = claimSlotNamed(opened.index, named, names);
  const held = opened.index.claimAtSlot(slot);
  if (held?.record.kind !== "claim" || held.record.type !== CHECK_CLAIM_TYPE) {
    throw new OperationError({
      reason: "no-such-record",
      about: [named],
      detail: `${named} names no live claim here, by its sentence, its short id or its record id; \`musai status\` lists the claims here`,
    });
  }
  return [slot];
}

/** A successor of another type than the claim's, so the claim's slot holds no live claim and
 * every reader passes it by, while its receipts stay in the ledger. */
function droppedRecord(opened: Workspace, claim: ClaimRecord, supersedes: RecordId[]): ClaimRecord {
  const statement = String(claim.conditions["statement"]);
  const conditions = {
    statement,
    ...(claim.conditions[REPOSITORY_CONDITION] === undefined
      ? {}
      : { [REPOSITORY_CONDITION]: claim.conditions[REPOSITORY_CONDITION] }),
  };
  const slot = slotFor(opened.claimTypes.get(DROPPED_CLAIM_TYPE)!, conditions);
  return {
    kind: "claim",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: DROPPED_CLAIM_TYPE,
    about: claim.about,
    slot,
    conditions,
    canonical: { statement },
    rendering: statement,
    evidence: [],
    exclusiveGroup: null,
    supersedes: [...supersedes, ...opened.index.contributorsAtSlot(slot).map(({ id }) => id)],
  };
}

const claimDropHandler: OperationHandler<ClaimDropInput, ClaimDropOutput> = {
  async plan(input, opened, context) {
    const slots = slotsNamed(opened, input.claim, await namesHere(opened));
    const put = [];
    for (const slot of slots) {
      const live = opened.index.contributorsAtSlot(slot);
      const retired = live.map(({ id }) => id);
      await refuseRetiringAnothers(opened, retired, context.principalName);
      put.push({ kind: "claim" as const, value: droppedRecord(opened, live[0]!.record as ClaimRecord, retired) });
    }
    const first = opened.index.claimAtSlot(slots[0]!)!.record as ClaimRecord;
    const statement = String(first.conditions[FAMILY_CONDITION] ?? first.conditions["statement"]);
    return {
      plan: { put, attest: [], needs: [] },
      output: (applied) => ({ minted: applied.minted, statement, dropped: slots.map(shortIdOf) }),
    };
  },
};

/** `claim.drop@1`: retires a claim made in error, by a successor no verb answers for. */
export const claimDrop = definedOperation<ClaimDropInput, ClaimDropOutput>(
  {
    id: "claim.drop",
    version: versionString("1"),
    input: {
      type: "object",
      additionalProperties: false,
      required: ["claim"],
      properties: {
        claim: {
          type: "string",
          description:
            "the claim to drop: its sentence, its short id or its record id; a family's sentence drops every target",
        },
      },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["minted", "statement", "dropped"],
      properties: {
        minted: MINTED_ARRAY_SCHEMA,
        statement: { type: "string" },
        dropped: { type: "array", items: { type: "string" } },
      },
    },
    effect: "write",
    authority: null,
    reasons: ["head-moved", "invalid-input", "no-such-record", "not-authorised"],
    documentation:
      "For when a claim was made in error, by a mistyped sentence or a command that never tested it, or no longer says anything worth keeping: drops it, so status, render and the gate no longer answer for it. Its runs stay in the ledger, and checking the sentence again makes it afresh. Returns the short id of each claim dropped.",
    cli: {
      verb: "drop",
      positional: ["claim"],
      flags: [],
      describe: 'retire a claim made in error, so no verb answers for it: drop "tests pass"',
    },
    renderText: renderClaimDropText,
    exitCode: () => 0,
  },
  claimDropHandler,
);
