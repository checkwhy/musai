import { REFERENCE_PATTERN, splitReceiptsSection } from "@musai/records";

/** One sentence of a draft: its text as written, the line it starts on, and where it ends in the
 * draft's text, so a footnote can be placed after it. */
export interface DraftSentence {
  readonly text: string;
  readonly line: number;
  /** The offset just past its last character, its own footnote references included. */
  readonly end: number;
  /** A line of a fenced code block, read as one statement and never footnoted. */
  readonly fenced?: true;
}

/** A run of the draft read as prose: its text, and each character's offset in the draft. */
interface Unit {
  readonly line: number;
  text: string;
  offsets: number[];
  readonly fenced?: true;
}

const FENCE = /^\s{0,3}(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const COMMENT_LINE = /^\s*<!--.*-->\s*$/;
const ITEM = /^(\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*))/;
const ROW = /^\s*\|/;

/** Any footnote reference, a writer's own label or a receipt's, as it stands after a sentence. */
const LEADING_REFERENCE = /^\[\^[^\]\s]+\](?!:)/;

/** A footnote definition's first line, which reads as a reference list, never as prose. */
export const FOOTNOTE_DEFINITION = /^\s{0,3}\[\^([^\]\s]+)\]:\s?(.*)$/;

/** Words a period ends without ending the sentence. */
const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "cf", "approx", "no", "fig"]);

/** The units a draft's body holds: each paragraph, list item and table row outside headings and
 * comments, and each line of a code fence, where a report keeps the commands its claims rest on. */
function unitsOf(body: string): Unit[] {
  const units: Unit[] = [];
  let open: Unit | null = null;
  let fenced = false;
  // A memory file's YAML front matter is metadata the harness reads, never a sentence to back.
  let front = /^---\r?$/.test(body.split("\n", 1)[0]!);
  let at = 0;
  const lines = body.split("\n");
  lines.forEach((raw, index) => {
    const start = at;
    at += raw.length + 1;
    const line = raw.replace(/\r$/, "");
    if (front) {
      front = index === 0 || line !== "---";
      return;
    }
    if (FENCE.test(line)) {
      fenced = !fenced;
      open = null;
      return;
    }
    if (fenced) {
      const content = line.trim();
      if (content !== "") {
        const lead = start + line.indexOf(content);
        const offsets: number[] = [];
        for (let i = 0; i < content.length; i += 1) {
          offsets.push(lead + i);
        }
        units.push({ line: index + 1, text: content, offsets, fenced: true });
      }
      return;
    }
    if (
      line.trim() === "" ||
      HEADING.test(line) ||
      TABLE_RULE.test(line) ||
      COMMENT_LINE.test(line) ||
      FOOTNOTE_DEFINITION.test(line)
    ) {
      open = null;
      return;
    }
    const marker = ITEM.exec(line)?.[1] ?? "";
    const row = ROW.test(line);
    const content = row ? line.replace(/^\s*\|\s*/, "").replace(/\s*\|\s*$/, "") : line.slice(marker.length);
    const offset = start + line.indexOf(content);
    const fresh = marker !== "" || row || open === null;
    if (fresh) {
      open = { line: index + 1, text: "", offsets: [] };
      units.push(open);
    } else {
      open!.text += " ";
      open!.offsets.push(offset - 1);
    }
    const trimmed = fresh ? content.replace(/^\s+/, "") : content.trim();
    const lead = content.indexOf(trimmed);
    for (let i = 0; i < trimmed.length; i += 1) {
      open!.text += trimmed[i];
      open!.offsets.push(offset + lead + i);
    }
    if (row) {
      open = null;
    }
  });
  return units;
}

/** Whether a period at `at` closes a sentence: followed by space then a capital, digit, quote or
 * mark, or by the unit's end, and not closing an abbreviation. */
function endsSentence(text: string, at: number): boolean {
  let next = at + 1;
  while (next < text.length && /[)"'”’\]]/.test(text[next]!)) {
    next += 1;
  }
  while (text.slice(next).startsWith("[^")) {
    const close = text.indexOf("]", next);
    if (close === -1) {
      break;
    }
    next = close + 1;
  }
  if (next >= text.length) {
    return true;
  }
  if (!/\s/.test(text[next]!)) {
    return false;
  }
  const following = text.slice(next).trimStart()[0] ?? "";
  if (!/[\p{Lu}\p{N}"'“‘`*_([]/u.test(following)) {
    return false;
  }
  const word = /([\p{L}.]+)$/u.exec(text.slice(0, at))?.[1]?.toLowerCase() ?? "";
  return text[at] !== "." || !ABBREVIATIONS.has(word);
}

/** Which offsets of a unit stand inside a quotation it closes, short of the mark closing it, so a
 * quotation of several sentences stays in the sentence quoting it; an unclosed one marks none. */
function quotedOffsets(text: string): boolean[] {
  const inside: boolean[] = new Array(text.length).fill(false);
  let open = -1;
  for (let at = 0; at < text.length; at += 1) {
    const mark = text[at]!;
    const closes = mark === "”" || (mark === '"' && open !== -1);
    if (closes && open !== -1) {
      const last = /[.!?]/.test(text[at - 1] ?? "") ? at - 1 : at;
      inside.fill(true, open + 1, last);
      open = -1;
    } else if (mark === "“" || mark === '"') {
      open = at;
    }
  }
  return inside;
}

/** Pure: a draft's sentences in order, its receipts section left out. */
export function draftSentences(draft: string): DraftSentence[] {
  const { body } = splitReceiptsSection(draft);
  const sentences: DraftSentence[] = [];
  for (const unit of unitsOf(body)) {
    if (unit.fenced === true) {
      sentences.push({ text: unit.text, line: unit.line, end: unit.offsets.at(-1)! + 1, fenced: true });
      continue;
    }
    let from = 0;
    const close = (to: number): void => {
      let end = to;
      while (end < unit.text.length && /[)"'”’\]]/.test(unit.text[end]!)) {
        end += 1;
      }
      for (let match = LEADING_REFERENCE.exec(unit.text.slice(end)); match !== null; ) {
        end += match[0].length;
        match = LEADING_REFERENCE.exec(unit.text.slice(end));
      }
      const text = unit.text.slice(from, end).trim();
      if (text !== "") {
        const first = unit.text.indexOf(text, from);
        const lineOf = body.slice(0, unit.offsets[first]!).split("\n").length;
        sentences.push({ text, line: lineOf, end: unit.offsets[end - 1]! + 1 });
      }
      from = end;
    };
    const quoted = quotedOffsets(unit.text);
    for (let at = 0; at < unit.text.length; at += 1) {
      if (/[.!?]/.test(unit.text[at]!) && !quoted[at] && endsSentence(unit.text, at)) {
        close(at + 1);
      }
    }
    close(unit.text.length);
  }
  return sentences;
}

/** The footnote labels a sentence carries, in order. */
export function labelsIn(sentence: string): string[] {
  return [...sentence.matchAll(REFERENCE_PATTERN)].map((match) => match[1]!);
}

/** A sentence as written, its footnote references taken out. */
export function withoutReferences(sentence: string): string {
  return sentence.replace(REFERENCE_PATTERN, "").replace(/\s+/g, " ").trim();
}
