export const RECORD_KINDS = [
  "claim",
  "run",
  "ruling",
  "rule",
  "attestation",
  "module",
  "reading",
  "refusal",
  "adoption",
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number];

export function isRecordKind(value: unknown): value is RecordKind {
  return typeof value === "string" && (RECORD_KINDS as readonly string[]).includes(value);
}
