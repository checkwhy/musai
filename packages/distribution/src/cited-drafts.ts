import { type DraftCitation, OperationError, privatePathsAt, repositoryOf } from "@musai/api-core";
import type { PlannedRecord } from "@musai/modules";
import type { EvidenceEdge, RecordId } from "@musai/records";
import {
  parseSource,
  READ_CONDITION,
  type ReadTaken,
  readCondition,
  readEdge,
  readSource,
  refuseUnnamedValue,
  type Source,
  sourceText,
} from "./cite.js";

interface DraftedClaim {
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly evidence: readonly unknown[];
  readonly rendering: string;
}

function refused(about: readonly string[], detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [...about], detail });
}

/** The sources one claim rests on: the call's, and its own beside them. */
function sourcesOf(entry: PlannedRecord, index: number, from: readonly string[]): readonly string[] {
  if (entry.readFrom !== undefined && entry.kind !== "claim") {
    throw refused(
      entry.readFrom,
      `refusing put ${index}: a ${entry.kind} names what it was read from, and only a claim rests on a read`,
    );
  }
  return entry.kind === "claim" ? [...from, ...(entry.readFrom ?? [])] : [];
}

/** Every claim a plan puts, backed by the passages the call names and its own `readFrom` names,
 * read as `cite` reads them, so the claim reads stale once its passage changes. */
export const citeDrafts: DraftCitation = async (plan, from, opened, context) => {
  if (from.length > 0 && !plan.put.some((entry) => entry.kind === "claim")) {
    throw refused(from, "refusing --read-from: this call states no claim for what was read to back");
  }
  const named = plan.put.map((entry, index) => sourcesOf(entry, index, from));
  if (context.mode === "plan" && from.length > 0) {
    throw refused(
      from,
      "refusing --read-from with --plan: a read is kept as a record, and a preview writes none; preview without --read-from",
    );
  }
  // A preview mints no read, so the passages a verb names for each of its own claims go unread.
  if (context.mode === "plan") {
    return { plan: { ...plan, put: plan.put.map(({ readFrom: _named, ...draft }) => draft) }, read: [] };
  }
  const { top, subject } = await repositoryOf(opened, "refusing to cite");
  const privatePaths = await privatePathsAt(opened, subject);
  const sources = new Map<string, Source>();
  for (const spec of named.flat()) {
    const source = parseSource(spec);
    sources.set(sourceText(source), source);
  }
  const taken = new Map<string, ReadTaken>();
  for (const [spelling, source] of sources) {
    taken.set(spelling, await readSource(opened, top, privatePaths, source));
  }
  const reads = [...taken.values()];
  const runs = (await opened.put(reads.map(({ record }) => ({ kind: "run" as const, value: record })))) as RecordId[];
  const edges = new Map<string, EvidenceEdge>(
    [...taken.keys()].map((spelling, at) => [spelling, readEdge(runs[at]!, reads[at]!)]),
  );
  const put = plan.put.map((entry, index) => {
    const { readFrom: _named, ...draft } = entry;
    const own = [...new Set(named[index]!.map((spec) => sourceText(parseSource(spec))))];
    if (own.length === 0) {
      return draft;
    }
    const claim = entry.value as DraftedClaim;
    const read = own.map((spelling) => taken.get(spelling)!);
    for (const taking of read) {
      refuseUnnamedValue(claim.rendering, taking);
    }
    return {
      ...draft,
      value: {
        ...claim,
        conditions: { ...claim.conditions, [READ_CONDITION]: readCondition(read) },
        evidence: [...claim.evidence, ...own.map((spelling) => edges.get(spelling)!)],
      },
    };
  });
  return { plan: { ...plan, put }, read: [...edges.values()] };
};
