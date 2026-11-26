import {
  definedOperation,
  inputSubjectsOf,
  MINTED_ARRAY_SCHEMA,
  OperationError,
  type OperationHandler,
  type Workspace,
  type WriteResult,
} from "@musai/api-core";
import {
  type AdoptedClaim,
  type AdoptionRecord,
  byCodeUnit,
  CURRENT_SCHEMA_VERSIONS,
  type RecordId,
  type Subject,
  versionString,
} from "@musai/records";
import { traceSubject } from "@musai/run";
import { evidenceRefusal, latestNaming, type StandingAdoption, standingAdoptions } from "../adoptions.js";
import { labelledClaim } from "../claim.js";
import { shortIdOf } from "../claim-ref.js";
import { MUSAI_CORE } from "../core.js";

export interface NarrowAdoptInput {
  readonly claims: readonly string[];
  /** Withdraws the adoptions narrowing the named claims, returning each to the whole tree. */
  readonly withdraw?: boolean;
}

export interface NarrowAdoptOutput extends WriteResult {
  readonly adoption: RecordId;
  /** The adoptions this one supersedes. */
  readonly supersedes: readonly RecordId[];
  /** Each claim it adopts with its subjects; a withdrawal keeps the claims it does not name. */
  readonly claims: readonly {
    readonly claim: RecordId;
    readonly short: string;
    readonly subjects: readonly string[];
  }[];
}

/** The claim `named` names with every input its latest receipts read, adopted only where its trace
 * stands and shows no read path those inputs leave uncovered. */
async function adoptedClaim(opened: Workspace, named: string): Promise<AdoptedClaim> {
  const labelled = await labelledClaim(opened, named, "recorded");
  const short = shortIdOf(labelled.indexed.slot);
  const receipts = labelled.concluded?.runs ?? [];
  const subjects = [...new Set(receipts.flatMap((run) => inputSubjectsOf(labelled.runs.get(run)!.recipe.substrates)))];
  if (subjects.length === 0) {
    throw new OperationError({
      reason: "invalid-input",
      about: [named],
      detail: `refusing to narrow ${short}: ${receipts.length === 0 ? "no receipt concludes its check here" : "its receipts read no input beside the tree"}, so there is no declared set to depend on; check it with --input naming what it reads`,
    });
  }
  const sorted = (subjects as Subject[]).sort(byCodeUnit);
  const runs = receipts.map((run) => labelled.runs.get(run)!);
  // Traces carry no instant: every one on the receipts' tree must be covered, failing closed.
  const traces = opened.index.readingsOf(traceSubject(labelled.indexed.id, MUSAI_CORE.module)).map(({ id }) => id);
  const weighed = (traces.length === 0 ? [undefined] : traces).map((trace) => ({
    trace,
    refusal: evidenceRefusal(opened, { claim: labelled.indexed.id, subjects: sorted, trace }, runs, short),
  }));
  const onTree = weighed.filter(({ refusal }) => refusal?.reason !== "no-evidence");
  const refused = onTree.length === 0 ? weighed[0] : onTree.find(({ refusal }) => refusal !== null);
  if (refused !== undefined) {
    throw refused.refusal!;
  }
  return { claim: labelled.indexed.id, subjects: sorted, trace: onTree[0]!.trace! };
}

/** The adoptions a withdrawal of `claims` supersedes, and the entries of theirs it keeps: those of
 * claims it does not name, where the adoption is still the one that claim stands on. */
export function withdrawal(
  live: readonly StandingAdoption[],
  claims: ReadonlySet<RecordId>,
): { readonly supersedes: RecordId[]; readonly kept: AdoptedClaim[] } {
  const standsOn = (claim: RecordId) =>
    latestNaming(live, (adoption) => adoption.record.claims.find((entry) => entry.claim === claim))?.id;
  const withdrawn = live.filter(({ record }) => record.claims.some(({ claim }) => claims.has(claim)));
  const kept = withdrawn.flatMap(({ id, record }) =>
    record.claims.filter(({ claim }) => !claims.has(claim) && standsOn(claim) === id),
  );
  return { supersedes: withdrawn.map(({ id }) => id).sort(byCodeUnit), kept };
}

const narrowAdoptHandler: OperationHandler<NarrowAdoptInput, NarrowAdoptOutput> = {
  async plan(input, opened) {
    let claims: AdoptedClaim[];
    let supersedes: RecordId[] = [];
    if (input.withdraw === true) {
      const named = new Set<RecordId>();
      for (const claim of new Set(input.claims)) {
        named.add((await labelledClaim(opened, claim, "none")).indexed.id);
      }
      const withdrawn = withdrawal((await standingAdoptions(opened)).live, named);
      if (withdrawn.supersedes.length === 0) {
        throw new OperationError({
          reason: "invalid-input",
          about: input.claims,
          detail: `refusing to withdraw: no adoption narrows ${input.claims.join(", ")}`,
        });
      }
      ({ supersedes } = withdrawn);
      claims = withdrawn.kept;
    } else {
      claims = [];
      for (const named of new Set(input.claims)) {
        claims.push(await adoptedClaim(opened, named));
      }
      // A re-adoption supersedes what it replaces, so the order of adoptions rests on edges alone.
      const replaced = withdrawal((await standingAdoptions(opened)).live, new Set(claims.map(({ claim }) => claim)));
      supersedes = replaced.supersedes;
      claims.push(...replaced.kept);
    }
    const adoption: AdoptionRecord = {
      kind: "adoption",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
      claims: [...new Map(claims.map((entry) => [entry.claim, entry])).values()].sort((a, b) =>
        byCodeUnit(a.claim, b.claim),
      ),
      supersedes,
    };
    return {
      plan: {
        put: [{ kind: "adoption", value: adoption }],
        attest: [{ subject: { put: 0 }, purpose: "made" }],
        needs: [],
      },
      output: (applied) => ({
        minted: applied.minted,
        adoption: applied.minted[0]!.id,
        supersedes,
        claims: adoption.claims.map(({ claim, subjects }) => ({
          claim,
          short: shortIdOf((opened.read(claim) as { slot: string }).slot),
          subjects,
        })),
      }),
    };
  },
};

function renderNarrowAdoptText(output: NarrowAdoptOutput): string {
  const withdrew = output.supersedes.length === 0 ? [] : [`withdrew ${output.supersedes.map(shortIdOf).join(", ")}`];
  return [
    `adoption ${output.adoption}`,
    ...withdrew,
    ...output.claims.map(({ short, subjects }) => `  ${short} · ${subjects.join(", ")}`),
  ].join("\n");
}

/** `narrow.adopt@1`: an adoption of each named claim's traced inputs in place of the whole tree, or
 * with `withdraw` the withdrawal of the adoptions narrowing them. */
export const narrowAdopt = definedOperation<NarrowAdoptInput, NarrowAdoptOutput>(
  {
    id: "narrow.adopt",
    version: versionString("1"),
    input: {
      type: "object",
      additionalProperties: false,
      required: ["claims"],
      properties: {
        claims: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
        withdraw: {
          type: "boolean",
          description: "withdraw the adoptions narrowing these claims, returning each to the whole tree",
        },
      },
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["minted", "adoption", "supersedes", "claims"],
      properties: {
        minted: MINTED_ARRAY_SCHEMA,
        adoption: { type: "string" },
        supersedes: { type: "array", items: { type: "string" } },
        claims: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["claim", "short", "subjects"],
            properties: {
              claim: { type: "string" },
              short: { type: "string" },
              subjects: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
    effect: "write",
    authority: null,
    reasons: [
      "invalid-input",
      "no-such-record",
      "head-moved",
      "not-authorised",
      "no-evidence",
      "undeclared-read",
      "sibling-conflict",
    ],
    documentation:
      "Mints an adoption of each named claim's traced inputs in place of the whole tree, so an edit outside them leaves the claim fresh, or withdraws the adoptions narrowing them.",
    cli: {
      verb: "narrow",
      positional: [],
      rest: "claims",
      flags: ["withdraw"],
      describe: "adopt the inputs claims were traced reading in place of the whole tree; --withdraw returns them",
    },
    renderText: renderNarrowAdoptText,
    exitCode: () => 0,
  },
  narrowAdoptHandler,
);
