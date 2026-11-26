import { isRecordId, type RecordId, rawId } from "../canonical/canonicalize.js";

/** An anchor label's width in hex: a prefix of the record id, fixed so it is never inferred. */
export const ANCHOR_LABEL_WIDTH = 12;

/** The heading a document's trailing receipts section starts at. */
export const RECEIPTS_HEADING = "## Receipts";

/** An anchor label's record-id prefix as regex source. */
export const ANCHOR_ID_PREFIX_PATTERN = `[0-9a-f]{${ANCHOR_LABEL_WIDTH}}`;

/** An anchor label as regex source: the id prefix, then an optional `:selector`. */
export const ANCHOR_LABEL_PATTERN = `${ANCHOR_ID_PREFIX_PATTERN}(?::[^\\]]+)?`;

/** A footnote reference in a body, its label captured; never a definition. */
export const REFERENCE_PATTERN = new RegExp(`\\[\\^(${ANCHOR_LABEL_PATTERN})\\](?!:)`, "g");

const DEFINITION_PATTERN = new RegExp(`^\\[\\^(${ANCHOR_LABEL_PATTERN})\\]:\\s*(\\S+)\\s*$`, "gm");
const HEADING_PATTERN = new RegExp(`^${RECEIPTS_HEADING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m");

// Matched per line: a multiline `^` in JavaScript also starts after U+2028, and Go's does not.
const BINDING_PATTERN = new RegExp(
  `^<!-- sentence \\[\\^(${ANCHOR_LABEL_PATTERN})\\] (sha256:[0-9a-f]{64}) -->[ \\t\\r]*$`,
);
const DEFINITION_LINE = new RegExp(`^\\[\\^(${ANCHOR_LABEL_PATTERN})\\]:\\s*\\S+\\s*$`);
const BLANK_LINE = /^[ \t\r]*$/;
const WHITESPACE_RUN = /[ \t\r\n]+/g;

/** Splits a document into its body and its trailing receipts section, empty when absent. */
export function splitReceiptsSection(text: string): { body: string; receipts: string } {
  const match = HEADING_PATTERN.exec(text);
  if (!match) {
    return { body: text, receipts: "" };
  }
  return { body: text.slice(0, match.index), receipts: text.slice(match.index + match[0].length) };
}

/** The label-to-id map of a document's receipts section, its one parser. A definition that is not
 * a record id is left out, since a footnote must resolve to a receipt. */
export function parseReceiptsSection(text: string): Map<string, RecordId> {
  const { receipts } = splitReceiptsSection(text);
  const resolved = new Map<string, RecordId>();
  for (const match of receipts.matchAll(DEFINITION_PATTERN)) {
    const named = match[2]!;
    if (isRecordId(named)) {
      resolved.set(match[1]!, named);
    }
  }
  return resolved;
}

/** The line binding a footnote to the digest of its sentence, written in the receipts section. */
export function sentenceBindingLine(label: string, digest: string): string {
  return `<!-- sentence [^${label}] ${digest} -->`;
}

/** The sentence digest each label's binding line names; a label bound on two lines is unbound. */
export function parseSentenceBindings(text: string): Map<string, string> {
  const { receipts } = splitReceiptsSection(text);
  const bound = new Map<string, string>();
  const twice = new Set<string>();
  for (const line of receipts.split("\n")) {
    const match = BINDING_PATTERN.exec(line);
    if (match === null) {
      continue;
    }
    const label = match[1]!;
    if (bound.has(label)) {
      twice.add(label);
    }
    bound.set(label, match[2]!);
  }
  for (const label of twice) {
    bound.delete(label);
  }
  return bound;
}

/** Each label the body references, in first-reference order, with its sentence: every paragraph
 * holding a reference to it, its references removed and its whitespace collapsed, one per line. */
export function anchorSentences(text: string): Map<string, string> {
  const { body } = splitReceiptsSection(text);
  const held = new Map<string, string[]>();
  const paragraph: string[] = [];
  const close = (): void => {
    if (paragraph.length === 0) {
      return;
    }
    const joined = paragraph.splice(0).join("\n");
    const labels = new Set([...joined.matchAll(REFERENCE_PATTERN)].map((match) => match[1]!));
    if (labels.size === 0) {
      return;
    }
    const sentence = joined.replace(REFERENCE_PATTERN, "").replace(WHITESPACE_RUN, " ").replace(/^ | $/g, "");
    for (const label of labels) {
      held.set(label, [...(held.get(label) ?? []), sentence]);
    }
  };
  for (const line of body.split("\n")) {
    if (BLANK_LINE.test(line)) {
      close();
    } else {
      paragraph.push(line);
    }
  }
  close();
  return new Map([...held].map(([label, sentences]) => [label, sentences.join("\n")]));
}

/** The label a line of a receipts section defines or binds, or `null` for a line doing neither. */
export function receiptsLineLabel(line: string): { readonly label: string; readonly binds: boolean } | null {
  const defined = DEFINITION_LINE.exec(line);
  if (defined !== null) {
    return { label: defined[1]!, binds: false };
  }
  const bound = BINDING_PATTERN.exec(line);
  return bound === null ? null : { label: bound[1]!, binds: true };
}

/** SHA-256 of a sentence's UTF-8 bytes, as `sha256sum` prints it, with no Unicode normalisation. */
export function sentenceDigest(sentence: string): string {
  return rawId(new TextEncoder().encode(sentence));
}

/** One footnote's binding: the digest its line names, the digest of its sentence as it stands. */
export interface SentenceCheck {
  readonly sentence: string;
  readonly digest: string;
  readonly bound: string | null;
  /** Whether the bound digest is the sentence's own; an unbound footnote is unchecked. */
  readonly checked: boolean;
}

/** Every footnote the body references, in first-reference order, with its sentence's check. */
export function sentenceChecks(text: string): Map<string, SentenceCheck> {
  const bindings = parseSentenceBindings(text);
  const checks = new Map<string, SentenceCheck>();
  for (const [label, sentence] of anchorSentences(text)) {
    const digest = sentenceDigest(sentence);
    const bound = bindings.get(label) ?? null;
    checks.set(label, { sentence, digest, bound, checked: bound === digest });
  }
  return checks;
}
