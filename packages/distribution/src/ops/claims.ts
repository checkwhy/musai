import type { OperationDescriptor } from "@musai/api-core";
import { OperationError, openWorkspace } from "@musai/api-core";
import {
  type ClaimRecord,
  canonicalBytes,
  contains,
  type Dimension,
  type DimensionRegistry,
  narrowerThan,
  point,
  type Scope,
  scopeOfCondition,
  versionString,
} from "@musai/records";

export interface ClaimListInput {
  readonly type: string;
  readonly where?: Readonly<Record<string, string>>;
  readonly at?: Readonly<Record<string, string>>;
  readonly per?: readonly string[];
}

export interface ListedClaim {
  readonly id: string;
  readonly slot: string;
  readonly rendering: string;
  readonly conditions: ClaimRecord["conditions"];
  readonly canonical: unknown;
  readonly contested: boolean;
}

export interface ClaimListOutput {
  readonly type: string;
  readonly claims: readonly ListedClaim[];
}

interface Candidate {
  readonly id: string;
  readonly slot: string;
  readonly rendering: string;
  readonly record: ClaimRecord;
}

const ANYWHERE: Scope = { kind: "any" };

/** A claim naming no condition on a dimension applies at every coordinate of it. */
function scopeOn(claim: ClaimRecord, dimension: string): Scope {
  const held = claim.conditions[dimension];
  return held === undefined ? ANYWHERE : scopeOfCondition(held);
}

function holdsNode(dimension: Dimension & { readonly type: "dag" }, value: string): boolean {
  const { edges, expansions } = dimension.data;
  return (
    edges.has(value) || expansions?.has(value) === true || [...edges.values()].some((reached) => reached.has(value))
  );
}

/** A coordinate its dimension cannot place matches nothing, which would read as an empty world. */
function refuseUnplacedCoordinates(at: Readonly<Record<string, string>>, dimensions: DimensionRegistry): void {
  for (const [name, value] of Object.entries(at)) {
    const dimension = dimensions.get(name);
    if (dimension?.type === "dag" && !holdsNode(dimension, value)) {
      throw new OperationError({
        reason: "invalid-input",
        about: [name, value],
        detail: `refusing --at: ${value} is no coordinate of the dimension ${name}`,
      });
    }
  }
}

/** Whether `a` applies more narrowly than `b`: nowhere wider, and narrower on some dimension. */
function moreSpecific(a: ClaimRecord, b: ClaimRecord, at: readonly string[], dimensions: DimensionRegistry): boolean {
  let narrower = false;
  for (const name of at) {
    const comparison = { dimension: dimensions.get(name) };
    const mine = scopeOn(a, name);
    const theirs = scopeOn(b, name);
    if (narrowerThan(theirs, mine, comparison)) {
      return false;
    }
    narrower ||= narrowerThan(mine, theirs, comparison);
  }
  return narrower;
}

function canonicalText(value: unknown): string {
  return new TextDecoder().decode(canonicalBytes(value));
}

function listed(candidate: Candidate, contested: boolean): ListedClaim {
  const { id, slot, rendering, record } = candidate;
  return { id, slot, rendering, conditions: record.conditions, canonical: record.canonical, contested };
}

/** Of the claims sharing a value on every `per` condition, those no other applies more narrowly
 * than; survivors that state different things are contested. */
function mostSpecificPer(
  candidates: readonly Candidate[],
  per: readonly string[],
  at: readonly string[],
  dimensions: DimensionRegistry,
): ListedClaim[] {
  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = canonicalText(per.map((name) => candidate.record.conditions[name] ?? null));
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  const kept: ListedClaim[] = [];
  for (const group of groups.values()) {
    const survivors = group.filter(
      (candidate) => !group.some((other) => moreSpecific(other.record, candidate.record, at, dimensions)),
    );
    const stated = new Set(survivors.map((survivor) => canonicalText(survivor.record.canonical)));
    kept.push(...survivors.map((survivor) => listed(survivor, stated.size > 1)));
  }
  return kept;
}

function renderClaimListText(output: ClaimListOutput): string {
  if (output.claims.length === 0) {
    return `no claim of ${output.type} matches`;
  }
  const contested = output.claims.filter((claim) => claim.contested).length;
  const head = `${output.claims.length} claim(s) of ${output.type}${contested > 0 ? `, ${contested} contested` : ""}`;
  return [
    head,
    ...output.claims.map((claim) => `${claim.rendering}${claim.contested ? "  CONTESTED" : ""}  [${claim.id}]`),
  ].join("\n");
}

const STRING_MAP = { type: "object", additionalProperties: { type: "string" } } as const;

/** `claim.list@1`: the live claims of a type, found by condition, as of a coordinate. */
export const claimList: OperationDescriptor<ClaimListInput, ClaimListOutput> = {
  id: "claim.list",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["type"],
    properties: {
      type: { type: "string", description: "the claim type, as its module declares it" },
      where: {
        ...STRING_MAP,
        description: "conditions a claim must hold, by name, such as its identity dimensions",
      },
      at: {
        ...STRING_MAP,
        description: "a coordinate per dimension: only claims applying there, a coarse value read as at its end",
      },
      per: {
        type: "array",
        items: { type: "string" },
        description: "conditions to fold by: of the claims sharing them, only the most narrowly applying",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "claims"],
    properties: {
      type: { type: "string" },
      claims: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "slot", "rendering", "conditions", "canonical", "contested"],
          properties: {
            id: { type: "string" },
            slot: { type: "string" },
            rendering: { type: "string" },
            conditions: { type: "object" },
            canonical: {},
            contested: { type: "boolean" },
          },
        },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  readsClaims: true,
  reasons: ["invalid-input"],
  documentation:
    "For when you need what is recorded rather than whether one statement holds: lists the live claims of a type, any type from any module, found through an index of their conditions. Pass where to match conditions exactly, such as a subject. Pass at with a coordinate on a dimension, such as a story time or a version, to keep only the claims that apply there. Pass per with the conditions that name one thing, such as subject and predicate, to keep only the claim applying most narrowly at that coordinate, which for a timeline is the latest one; claims that tie and state different things come back marked contested.",
  cli: {
    verb: "claims",
    positional: ["type"],
    flags: ["where", "at", "per"],
    describe: "list a type's live claims, found by condition, as of a coordinate",
  },
  renderText: renderClaimListText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const at = input.at ?? {};
    const per = input.per ?? [];
    refuseUnplacedCoordinates(at, opened.dimensions);
    if (per.length > 0 && Object.keys(at).length === 0) {
      throw new OperationError({
        reason: "invalid-input",
        about: ["--per", "--at"],
        detail: "refusing --per: it keeps the claim applying most narrowly at a coordinate, so it needs --at",
      });
    }
    const candidates: Candidate[] = opened.index
      .claimsHolding(input.type, input.where ?? {})
      .map((claim) => ({ ...claim, record: claim.record as ClaimRecord }))
      .filter(({ record }) =>
        Object.entries(at).every(([name, value]) =>
          contains(scopeOn(record, name), point(value), { dimension: opened.dimensions.get(name) }),
        ),
      );
    const claims =
      per.length === 0
        ? candidates.map((candidate) => listed(candidate, false))
        : mostSpecificPer(candidates, per, Object.keys(at), opened.dimensions);
    return { type: input.type, claims };
  },
};
