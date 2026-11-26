import {
  ANCHOR_ID_PREFIX_PATTERN,
  parseReceiptsSection as kernelParseReceiptsSection,
  RECEIPTS_HEADING,
  REFERENCE_PATTERN,
  type RecordId,
  receiptsLineLabel,
  sentenceBindingLine,
  sentenceChecks,
  splitReceiptsSection,
} from "@musai/records";
import type { AnchorParseResult, AnchorResolution } from "./grammar.js";

export { RECEIPTS_HEADING };

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const LABEL_PARTS_PATTERN = new RegExp(`^(${ANCHOR_ID_PREFIX_PATTERN})(?::(.+))?$`);

/** A markdown document's footnote labels in first-appearance order, resolved through its own
 * receipts section; an unlisted label resolves to `fullId: null`. */
export function parseAnchors(bytes: Uint8Array): AnchorParseResult {
  const text = decoder.decode(bytes);
  const { body } = splitReceiptsSection(text);
  const resolved = kernelParseReceiptsSection(text);
  const checks = sentenceChecks(text);

  const seen = new Map<string, AnchorResolution>();
  for (const match of body.matchAll(REFERENCE_PATTERN)) {
    const label = match[1]!;
    if (seen.has(label)) {
      continue;
    }
    const parts = LABEL_PARTS_PATTERN.exec(label);
    const selector = parts?.[2] ?? null;
    seen.set(label, {
      label,
      selector,
      fullId: resolved.get(label) ?? null,
      checked: checks.get(label)?.checked === true,
    });
  }

  return { anchors: [...seen.values()] };
}

/** Writes a definition and, where `bindings` holds one, a binding line for every label in
 * `resolutions`, in place of the section's own; any other line of the section stays as written. */
export function writeReceiptsSection(
  bytes: Uint8Array,
  resolutions: ReadonlyMap<string, RecordId>,
  bindings: ReadonlyMap<string, string>,
): Uint8Array {
  const text = decoder.decode(bytes);
  const { body, receipts } = splitReceiptsSection(text);
  const linesOf = (label: string, end: string): string[] => {
    const bound = bindings.get(label);
    const definition = `[^${label}]: ${resolutions.get(label)!}${end}`;
    return bound === undefined ? [definition] : [definition, `${sentenceBindingLine(label, bound)}${end}`];
  };
  const unwritten = [...resolutions.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (body === text) {
    if (unwritten.length === 0) {
      return bytes;
    }
    // Only the blanks the sentence rule collapses, so the last paragraph reads as written.
    const trimmed = body.replace(/[ \t\r\n]+$/, "");
    const section = [RECEIPTS_HEADING, "", ...unwritten.flatMap((label) => linesOf(label, ""))].join("\n");
    return encoder.encode(trimmed.length > 0 ? `${trimmed}\n\n${section}\n` : `${section}\n`);
  }

  const kept: string[] = [];
  let afterDefinitions = -1;
  for (const line of receipts.split("\n")) {
    const read = receiptsLineLabel(line);
    if (read === null) {
      kept.push(line);
      continue;
    }
    const at = unwritten.indexOf(read.label);
    if (!read.binds && at !== -1) {
      unwritten.splice(at, 1);
      kept.push(...linesOf(read.label, line.endsWith("\r") ? "\r" : ""));
      afterDefinitions = kept.length;
    }
  }
  const added = unwritten.flatMap((label) => linesOf(label, ""));
  if (afterDefinitions !== -1) {
    kept.splice(afterDefinitions, 0, ...added);
  } else if (added.length > 0) {
    // The first line is the heading's own rest; a new block follows the section's text.
    const closed = kept.length > 1 && kept.at(-1) === "";
    const tail = closed ? kept.splice(-1) : [];
    const blank = kept.length > 1 && /[^ \t\r]/.test(kept.at(-1)!) ? [""] : [];
    kept.push(...blank, ...added, ...(closed ? tail : [""]));
  }
  return encoder.encode(`${text.slice(0, text.length - receipts.length)}${kept.join("\n")}`);
}
