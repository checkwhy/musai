import { isRecordId, type RecordId } from "../canonical/canonicalize.js";
import type { RecordKind } from "./kinds.js";

/** `grammar: "digest"` reads a bare hex digest as the id it names. */
export interface Reference {
  readonly path: string;
  readonly kinds: readonly RecordKind[];
  readonly role: "citation" | "pin";
  readonly grammar?: "digest";
}

export interface Annotated {
  readonly path: string;
  readonly why: string;
}

export interface BlobReference {
  readonly path: string;
  readonly when?: { readonly path: string; readonly equals: string };
}

export interface KindTable {
  readonly references: readonly Reference[];
  readonly nonReferences: readonly Annotated[];
  readonly opaque: readonly Annotated[];
  readonly blobs: readonly BlobReference[];
  /** Subtrees whose every string and key is a statement, held in Unicode NFC. */
  readonly statements: readonly Annotated[];
}

/** A claim and the runs carrying its recipe are joined by the recipe's id, which no reference
 * names; `claim.recipes` reads the recipes from the declarative rule's condition, JSON text. */
export interface ReceiptRelation {
  readonly claim: { readonly recipes: string };
  readonly run: { readonly recipe: string };
}

const TEXT = "text a person or a model wrote";

/** Every schema version's paths stay listed, since a verifier reads stored bytes and never
 * normalises. */
export const REFERENCE_TABLE: {
  readonly idPattern: string;
  readonly receipts: ReceiptRelation;
  readonly kinds: { readonly [K in RecordKind]: KindTable };
} = {
  idPattern: "^sha256:[0-9a-f]{64}$",
  receipts: {
    claim: { recipes: "$.recipes[*].recipe" },
    run: { recipe: "$.recipe" },
  },
  kinds: {
    claim: {
      references: [
        { path: "$.evidence[*].run", kinds: ["run"], role: "citation" },
        { path: "$.supersedes[*]", kinds: ["claim"], role: "citation" },
        { path: "$.conditions.defends", kinds: ["run"], role: "citation" },
      ],
      nonReferences: [
        { path: "$.slot", why: "the digest that makes two records one claim, never a record" },
        { path: "$.evidence[*].item", why: "the content id of what a parser selected from a run's observation" },
      ],
      opaque: [
        { path: "$.about", why: "what the claim concerns, in the pack's own naming" },
        { path: "$.canonical", why: "the pack's own canonical form of the claim" },
        { path: "$.conditions", why: "the pack's own dimensions and scopes" },
        { path: "$.rendering", why: TEXT },
        { path: "$.evidence[*].selector", why: "a parser's own name and key" },
      ],
      blobs: [],
      statements: [
        { path: "$.about", why: "what the claim concerns, in the pack's own naming" },
        { path: "$.canonical", why: "the claim's canonical form, which a second claim must spell alike" },
        { path: "$.conditions", why: "dimension names and values, which decide the slot" },
        { path: "$.rendering", why: "the sentence the claim states" },
      ],
    },
    run: {
      references: [
        { path: "$.supersedes[*]", kinds: ["run"], role: "citation" },
        { path: "$.observation.reads[*].consumed.sha256", kinds: [], role: "pin", grammar: "digest" },
        { path: "$.observation.reads[*].digest.sha256", kinds: [], role: "pin", grammar: "digest" },
      ],
      nonReferences: [],
      opaque: [
        {
          path: "$.recipe",
          why: "what the performer ran, in its own arguments, environment and substrates; a substrate's digest may name a record, a file or an image, and is printed by a recipe rather than resolved",
        },
        { path: "$.observation", why: "what the performer saw: its output, binaries and bindings" },
        { path: "$.performer", why: "who performed the run, in their own naming" },
      ],
      blobs: [
        {
          path: "$.observation.output",
          when: { path: "$.observation.resolved[*].annotations.storage", equals: "blob" },
        },
      ],
      statements: [{ path: "$.performer.principal", why: "who performed a foreign run" }],
    },
    ruling: {
      references: [
        { path: "$.over.claim", kinds: ["claim"], role: "citation" },
        { path: "$.reads[*]", kinds: ["claim", "run", "attestation"], role: "citation" },
        { path: "$.supersedes[*]", kinds: ["ruling"], role: "citation" },
      ],
      nonReferences: [],
      opaque: [
        { path: "$.reason", why: TEXT },
        { path: "$.over.scope", why: "the dimensions a policy ruling covers" },
      ],
      blobs: [],
      statements: [{ path: "$.over.scope", why: "dimension names and values a policy covers" }],
    },
    rule: {
      references: [{ path: "$.supersedes[*]", kinds: ["rule"], role: "citation" }],
      nonReferences: [],
      opaque: [{ path: "$.scope", why: "the dimensions the rule applies under" }],
      blobs: [],
      statements: [{ path: "$.scope", why: "dimension names and values the rule applies under" }],
    },
    attestation: {
      references: [
        { path: "$.subject", kinds: [], role: "citation" },
        { path: "$.supersedes[*]", kinds: ["attestation"], role: "citation" },
      ],
      nonReferences: [],
      opaque: [],
      blobs: [],
      statements: [{ path: "$.principal", why: "who speaks for the subject" }],
    },
    module: {
      references: [
        { path: "$.build", kinds: ["run"], role: "citation" },
        { path: "$.supersedes[*]", kinds: ["module"], role: "citation" },
      ],
      nonReferences: [],
      opaque: [{ path: "$.manifest", why: "the module's own contributions and schemas" }],
      blobs: [{ path: "$.bundle" }],
      statements: [],
    },
    reading: {
      references: [],
      nonReferences: [],
      opaque: [{ path: "$.value", why: "the value a parser read, which may hold a digest of anything" }],
      blobs: [],
      statements: [{ path: "$.subject", why: "what was read and how, which two machines must spell alike" }],
    },
    refusal: {
      references: [{ path: "$.supersedes[*]", kinds: ["refusal"], role: "citation" }],
      nonReferences: [],
      opaque: [
        { path: "$.target", why: "what the actor asked to act on, by locator and digest" },
        { path: "$.reason", why: TEXT },
        { path: "$.policy", why: "the policy by locator and the digest of the trust branch it was read from" },
      ],
      blobs: [],
      statements: [{ path: "$.actor", why: "who the policy refused" }],
    },
    adoption: {
      references: [
        { path: "$.claims[*].claim", kinds: ["claim"], role: "citation" },
        { path: "$.claims[*].trace", kinds: ["reading"], role: "citation" },
        { path: "$.supersedes[*]", kinds: ["adoption"], role: "citation" },
      ],
      nonReferences: [],
      opaque: [],
      blobs: [],
      statements: [{ path: "$.claims[*].subjects", why: "what each claim reads, which two machines must spell alike" }],
    },
  },
};

/** A record id a stored record names, with the table path it was read at. */
export interface ReferenceTarget {
  readonly path: string;
  readonly id: RecordId;
  readonly kinds: readonly RecordKind[];
}

/** A citation's absence breaks the record; a pin may be held by a distribution in place of a scope.
 * */
export interface RecordReferences {
  readonly citations: readonly ReferenceTarget[];
  readonly pins: readonly ReferenceTarget[];
  readonly blobs: readonly RecordId[];
}

/** `.name` steps into an object and `[*]` into every entry of an array. */
export function valuesAt(value: unknown, path: string): unknown[] {
  let reached: unknown[] = [value];
  for (const step of path.slice(1).match(/\.[^.[]+|\[\*\]/g) ?? []) {
    reached = reached.flatMap((current) => {
      if (step === "[*]") {
        return Array.isArray(current) ? current : [];
      }
      if (current === null || typeof current !== "object" || Array.isArray(current)) {
        return [];
      }
      const key = step.slice(1);
      return Object.hasOwn(current, key) ? [(current as Record<string, unknown>)[key]] : [];
    });
  }
  return reached;
}

/** The record ids a reference's value stands for, read through its grammar. */
function idsIn(reference: Reference, value: unknown): RecordId[] {
  if (typeof value !== "string") {
    return [];
  }
  switch (reference.grammar) {
    case "digest": {
      const id = `sha256:${value}`;
      return isRecordId(id) ? [id] : [];
    }
    default:
      return isRecordId(value) ? [value] : [];
  }
}

/** A value at a listed path that is not an id is passed over: whether it is well formed is the kind
 * contract's question. */
export function referencesOf(record: {
  readonly kind: RecordKind;
  readonly [field: string]: unknown;
}): RecordReferences {
  const table = REFERENCE_TABLE.kinds[record.kind];
  const citations: ReferenceTarget[] = [];
  const pins: ReferenceTarget[] = [];
  for (const reference of table.references) {
    for (const value of valuesAt(record, reference.path)) {
      for (const id of idsIn(reference, value)) {
        (reference.role === "citation" ? citations : pins).push({ path: reference.path, id, kinds: reference.kinds });
      }
    }
  }
  const blobs: RecordId[] = [];
  for (const blob of table.blobs) {
    if (blob.when !== undefined && !valuesAt(record, blob.when.path).includes(blob.when.equals)) {
      continue;
    }
    for (const value of valuesAt(record, blob.path)) {
      if (typeof value === "string" && isRecordId(value)) {
        blobs.push(value);
      }
    }
  }
  return { citations, pins, blobs };
}

function uncomposed(value: unknown): boolean {
  if (typeof value === "string") {
    return value.normalize("NFC") !== value;
  }
  if (Array.isArray(value)) {
    return value.some(uncomposed);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(([key, entry]) => key.normalize("NFC") !== key || uncomposed(entry));
  }
  return false;
}

/** The first statement path holding a string or key outside NFC, or `null`. */
export function uncomposedStatement(record: {
  readonly kind: RecordKind;
  readonly [field: string]: unknown;
}): string | null {
  const found = REFERENCE_TABLE.kinds[record.kind].statements.find((entry) =>
    valuesAt(record, entry.path).some(uncomposed),
  );
  return found?.path ?? null;
}
