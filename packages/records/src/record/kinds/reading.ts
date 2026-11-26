import { isTimestamp } from "../../canonical/numbers.js";
import type { DraftResult, KindContract } from "../contract.js";
import { invalid } from "../fields.js";
import { CLOCK_SUBJECT, parseSubject, type Subject } from "../subject.js";

/** How a read was watched, strongest first: only a hermetic one counts on another machine. The
 * grade is the citing run's, never the reading's, so one value read twice is one record. */
export const READING_GRADES = ["hermetic", "traced", "tool", "declared"] as const;

export type ReadingGrade = (typeof READING_GRADES)[number];

/** One value read of one subject, and nothing else: who read it, when and how watched is the run
 * citing it, and a faulty one is answered by an argument. */
export interface ReadingRecord {
  kind: "reading";
  schemaVersion: number;
  subject: Subject;
  /** Canonical JSON under RFC 8785: a digest or a version is a string, a double a number. */
  value: unknown;
}

export type ReadingDraft = Omit<ReadingRecord, "schemaVersion">;

function validateReading(fields: Record<string, unknown>): DraftResult<ReadingDraft> {
  const subject = parseSubject(fields["subject"]);
  if (!subject.ok) {
    return invalid(`reading.subject: ${subject.error}`);
  }
  if (!("value" in fields)) {
    return invalid("reading.value is required, null where the subject read as absent");
  }
  const { value } = fields;
  if (fields["subject"] === CLOCK_SUBJECT && !isTimestamp(value)) {
    return invalid("a clock reading's value is the instant it was handed in UTC with milliseconds");
  }
  return {
    ok: true,
    record: { kind: "reading", subject: fields["subject"] as Subject, value: structuredClone(value) },
  };
}

export const readingContract: KindContract<"reading", ReadingDraft> = {
  kind: "reading",
  version: 2,
  normalizers: {},
  numberPolicy: { schemaVersion: "measured" },
  sealedPaths: new Set(),
  packMayDraft: false,
  saltable: false,
  validate: validateReading,
};
