import { createHash } from "node:crypto";

export interface Passage {
  readonly index: number;
  /** The first and last line, counted from 1, as a citation names them. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** The source cut into passages of about `size` characters at ends their own words pick; a passage
 * a `held` mark read keeps its lines wherever its words still stand, and only the gaps are cut. */
export function passagesOf(source: string, size: number, held: readonly string[] = []): Passage[] {
  const lines = source.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const passages: Passage[] = [];
  const close = (start: number, end: number): void => {
    const text = lines.slice(start, end + 1).join("\n");
    if (text.trim() !== "") {
      passages.push({ index: passages.length, from: start + 1, to: end + 1, text: text + "\n" });
    }
  };
  const cut = (lo: number, hi: number): void => {
    let start = lo;
    let length = 0;
    let since = 0;
    for (let at = lo; at < hi; at++) {
      const line = lines[at] as string;
      length += line.length + 1;
      since += line.length + 1;
      const sentenceEnds = /[.!?]["')\]]?\s*$/.test(line) && (lines[at + 1] ?? "").trim() !== "";
      const ends = line.trim() === "" || sentenceEnds;
      // As rsync cuts: a line's words decide, so after an edit the cuts fall where they fell.
      const words = line.trim() === "" ? (lines[at - 1] ?? "") : line;
      const picked = ends && length >= 0.6 * size && chance(words) < (2 * since) / size;
      const heading = /^#{1,6}\s/.test(lines[at + 1] ?? "") && length >= size / 2;
      if (ends) {
        since = 0;
      }
      if (picked || heading || length >= 2 * size) {
        close(start, at);
        start = at + 1;
        length = 0;
      }
    }
    const last = passages.at(-1);
    const tail = lines.slice(start, hi).join("\n").trim().length;
    if (
      tail > 0 &&
      tail < 0.6 * size &&
      last !== undefined &&
      last.from - 1 >= lo &&
      !/^#{1,6}\s/.test(lines[start] ?? "")
    ) {
      passages.pop();
      start = last.from - 1;
    }
    if (start < hi) {
      close(start, hi - 1);
    }
  };
  let next = 0;
  for (const [from, to] of joined(lines, standing(lines, held), size)) {
    cut(next, from);
    close(from, to);
    next = to + 1;
  }
  cut(next, lines.length);
  return passages;
}

/** The held ranges less each one a gap too short to read alone runs into, so the gap is read with
 * the passage it borders, as an edit inside that passage would be. */
function joined(
  lines: readonly string[],
  ranges: readonly (readonly [number, number])[],
  size: number,
): (readonly [number, number])[] {
  const short = (lo: number, hi: number): boolean => {
    const words = lines.slice(lo, hi).join("\n").trim().length;
    return words > 0 && words < 0.6 * size;
  };
  const kept = [...ranges];
  for (let at = 0; at <= kept.length; at++) {
    const lo = at === 0 ? 0 : (kept[at - 1] as readonly [number, number])[1] + 1;
    const hi = at === kept.length ? lines.length : (kept[at] as readonly [number, number])[0];
    if (short(lo, hi) && kept.length > 0) {
      kept.splice(at === kept.length ? at - 1 : at, 1);
      at = Math.max(-1, at - 2);
    }
  }
  return kept;
}

const MARKED = /#L(\d+)-L(\d+) ([0-9a-f]{16})$/;
const NEAR = 50;
const FAR = 20;

/** The line ranges, in order and apart, whose words are the words a held mark was read from: at
 * its own lines moved as far as the ones before it moved, near them, or anywhere after. */
function standing(lines: readonly string[], held: readonly string[]): (readonly [number, number])[] {
  const marks = held
    .flatMap((mark) => {
      const m = MARKED.exec(mark);
      return m === null ? [] : [[Number(m[1]) - 1, Number(m[2]) - 1, m[3] as string] as const];
    })
    .sort((a, b) => a[0] - b[0]);
  const found: (readonly [number, number])[] = [];
  let shift = 0;
  let floor = 0;
  let far = FAR;
  for (const [from, to, words] of marks) {
    const span = to - from;
    const reads = (at: number): boolean =>
      at >= floor && at + span < lines.length && digestOf(lines.slice(at, at + span + 1).join("\n") + "\n") === words;
    const near = from + shift;
    let at: number | undefined;
    for (let d = 0; d <= NEAR && at === undefined; d++) {
      at = reads(near + d) ? near + d : d > 0 && reads(near - d) ? near - d : undefined;
    }
    // Past the near lines every start is hashed, so only a few marks a call look that far.
    for (let each = floor; at === undefined && far > 0 && each + span < lines.length; each++) {
      at = reads(each) ? each : undefined;
    }
    if (at === undefined) {
      far -= 1;
      continue;
    }
    found.push([at, at + span]);
    shift = at - from;
    floor = at + span + 1;
  }
  return found;
}

function chance(line: string): number {
  return Number.parseInt(createHash("sha256").update(line).digest("hex").slice(0, 8), 16) / 2 ** 32;
}

/** The citation a passage's statements rest on, stale once its words change. */
export function passageCitation(path: string, passage: Passage): string {
  return path + "#L" + passage.from + "-L" + passage.to;
}

/** What a landed file was read from, written by musai after its world line: the passage's lines
 * and a digest of its words, so a passage whose words change reads as not yet read. */
export function passageMark(path: string, passage: Passage): string {
  return "# read from: " + passageCitation(path, passage) + " " + wordsOf(passage);
}

/** A digest of a passage's words alone, which an edit elsewhere in the text leaves as it was. */
function wordsOf(passage: Passage): string {
  return digestOf(passage.text);
}

function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The digest of the words a file's mark says it was read from. */
export function markedWords(mark: string | null): string | null {
  return mark === null ? null : (mark.split(" ").at(-1) ?? null);
}

const PASSAGE_MARK = /^# read from: .*$/m;

/** The file with its mark naming the passage it was read from, after its world line. */
export function markedFrom(text: string, mark: string): string {
  const lines = text.replace(/^# read from: .*\n?/m, "").split("\n");
  lines.splice(lines.findIndex((line) => /^world\s/.test(line)) + 1, 0, mark);
  return lines.join("\n");
}

/** The passage mark a file carries, if it carries one. */
export function passageMarkOf(text: string): string | null {
  return PASSAGE_MARK.exec(text)?.[0] ?? null;
}

/** The canon file a passage is written into: one per passage, numbered so they sort in order. */
export function passageFile(into: string, stem: string, passage: Passage): string {
  return numbered(into, stem, passage.index);
}

function numbered(into: string, stem: string, n: number): string {
  return into.replace(/\/+$/, "") + "/" + stem + "-" + String(n).padStart(3, "0") + ".canon";
}

/** Each passage's file: the one already read from its words, wherever an edit moved them, else its
 * own number, else a number past every file there; `marks` maps each file there to its mark. */
export function passageFiles(
  into: string,
  stem: string,
  passages: readonly Passage[],
  marks: ReadonlyMap<string, string | null>,
): string[] {
  const byWords = new Map<string, string[]>();
  for (const [file, mark] of marks) {
    const words = markedWords(mark);
    if (words !== null) {
      byWords.set(words, [...(byWords.get(words) ?? []), file]);
    }
  }
  const taken = new Set<string>();
  const files: (string | undefined)[] = passages.map((passage) => {
    const own = passageFile(into, stem, passage);
    const held = byWords.get(wordsOf(passage)) ?? [];
    const file = held.includes(own) && !taken.has(own) ? own : held.find((each) => !taken.has(each));
    if (file !== undefined) {
      taken.add(file);
    }
    return file;
  });
  let next = Math.max(
    passages.length,
    ...[...marks.keys()].map((file) => Number(/-(\d+)\.canon$/.exec(file)?.[1] ?? 0) + 1),
  );
  return files.map((file, index) => {
    if (file !== undefined) {
      return file;
    }
    const own = numbered(into, stem, index);
    const chosen = taken.has(own) ? numbered(into, stem, next++) : own;
    taken.add(chosen);
    return chosen;
  });
}

interface Fence {
  readonly body: string;
  readonly closed: boolean;
}

// A fence closes on a run of at least its own backticks, so a canon fence sits inside a longer one.
function fenceOf(reply: string): Fence | undefined {
  const found = /(`{3,})canon[^\n]*\n([\s\S]*?)(\1|$)/.exec(reply) ?? /(`{3,})[^\n]*\n([\s\S]*?)(\1|$)/.exec(reply);
  return found === null ? undefined : { body: found[2] as string, closed: found[3] !== "" };
}

/** Whether a reply opens a canon fence it never closes, as one cut off at its output limit does. */
export function cutOff(reply: string): boolean {
  return fenceOf(reply)?.closed === false;
}

/** The canon text inside a reply's canon fence, else its first fence, else inside markup wrapping
 * it, else the whole reply. */
export function fencedCanon(reply: string): string {
  const fenced = fenceOf(reply)?.body;
  if (fenced !== undefined) {
    return fenced.trim() + "\n";
  }
  // A model with no tools may still write a tool call: the file is its world line onward.
  const wrapped = /^\s*<[^>\n]*>(world\s[\s\S]*?)(?:<\/|(?![\s\S]))/m.exec(reply);
  return (wrapped === null ? reply : (wrapped[1] as string)).trim() + "\n";
}
