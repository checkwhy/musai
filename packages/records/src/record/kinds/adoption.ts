import { isRecordId, type RecordId } from "../../canonical/canonicalize.js";
import { isPlainObject } from "../../canonical/plain-object.js";
import type { DraftResult, KindContract } from "../contract.js";
import { invalid, parseRecordIdList } from "../fields.js";
import { parseSubject, type Subject } from "../subject.js";

/** One claim a person narrows: the input subjects that stand in for the whole tree, and the traced
 * reading of what its run read, which they rest on. */
export interface AdoptedClaim {
  claim: RecordId;
  subjects: Subject[];
  trace: RecordId;
}

/** A person's adoption of narrower inputs for claims; one naming no claim withdraws what it
 * supersedes. Who adopted and when live on the attestation that signs it. */
export interface AdoptionRecord {
  kind: "adoption";
  schemaVersion: number;
  /** In code-unit order of claim id, one entry per claim, so one adoption has one spelling. */
  claims: AdoptedClaim[];
  /** The adoptions this one replaces; a withdrawal is a successor, never an edit. */
  supersedes: RecordId[];
}

export type AdoptionDraft = Omit<AdoptionRecord, "schemaVersion">;

const ADOPTED_FIELDS = ["claim", "subjects", "trace"];

function strictlyAscending(values: readonly string[]): boolean {
  return values.every((value, index) => index === 0 || values[index - 1]! < value);
}

function parseAdoptedClaim(
  value: unknown,
  at: string,
): { readonly ok: true; readonly adopted: AdoptedClaim } | { readonly ok: false; readonly error: string } {
  if (!isPlainObject(value) || Object.keys(value).some((key) => !ADOPTED_FIELDS.includes(key))) {
    return { ok: false, error: `${at} must be an object of exactly ${ADOPTED_FIELDS.join(", ")}` };
  }
  const { claim, subjects, trace } = value;
  if (!isRecordId(claim)) {
    return { ok: false, error: `${at}.claim must be a record id naming the claim narrowed` };
  }
  if (!isRecordId(trace)) {
    return { ok: false, error: `${at}.trace must be a record id naming the traced reading the adoption rests on` };
  }
  if (!Array.isArray(subjects) || subjects.length === 0) {
    return { ok: false, error: `${at}.subjects must name at least one input subject` };
  }
  for (const subject of subjects) {
    const parsed = parseSubject(subject);
    if (!parsed.ok) {
      return { ok: false, error: `${at}.subjects: ${parsed.error}` };
    }
  }
  if (!strictlyAscending(subjects as string[])) {
    return { ok: false, error: `${at}.subjects must be distinct and in code-unit order` };
  }
  return { ok: true, adopted: { claim, subjects: [...subjects] as Subject[], trace } };
}

function validateAdoption(fields: Record<string, unknown>): DraftResult<AdoptionDraft> {
  const supersedes = parseRecordIdList(
    fields["supersedes"],
    "adoption",
    "supersedes",
    "empty when nothing is replaced",
  );
  if (!supersedes.ok) {
    return invalid(supersedes.error);
  }
  if (!strictlyAscending(supersedes.ids)) {
    return invalid("adoption.supersedes must name each adoption once, in code-unit order of its id");
  }
  const listed = fields["claims"];
  if (!Array.isArray(listed)) {
    return invalid("adoption.claims must be a list, empty only where the adoption withdraws what it supersedes");
  }
  if (listed.length === 0 && supersedes.ids.length === 0) {
    return invalid("adoption.claims must name a claim, unless the adoption withdraws what it supersedes");
  }
  const claims: AdoptedClaim[] = [];
  for (const [index, entry] of listed.entries()) {
    const parsed = parseAdoptedClaim(entry, `adoption.claims[${index}]`);
    if (!parsed.ok) {
      return invalid(parsed.error);
    }
    claims.push(parsed.adopted);
  }
  if (!strictlyAscending(claims.map(({ claim }) => claim))) {
    return invalid("adoption.claims must name each claim once, in code-unit order of its id");
  }
  return { ok: true, record: { kind: "adoption", claims, supersedes: supersedes.ids } };
}

export const adoptionContract: KindContract<"adoption", AdoptionDraft> = {
  kind: "adoption",
  version: 1,
  normalizers: {},
  numberPolicy: { schemaVersion: "measured" },
  sealedPaths: new Set(),
  packMayDraft: false,
  saltable: false,
  validate: validateAdoption,
};
