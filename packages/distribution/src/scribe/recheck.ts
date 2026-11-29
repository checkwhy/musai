import type { Passage } from "./passages.js";
import { sumLines } from "./sums.js";

/** The lines of a source from one marked line up to the next, the unit a recheck reads again. */
export interface Block {
  readonly mark: string;
  readonly passage: number;
  /** The first and last line, counted from 1 in the source. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** Each passage cut at its marked lines, in text order; lines before a passage's first mark go
 * with the block before them. */
export function blocksOf(passages: readonly Passage[], marks: RegExp): Block[] {
  const blocks: { mark: string; passage: number; from: number; to: number; lines: string[] }[] = [];
  for (const passage of passages) {
    for (const [offset, line] of passage.text.replace(/\n$/, "").split("\n").entries()) {
      const found = new RegExp(marks.source, marks.flags.replace("g", "")).exec(line);
      const at = passage.from + offset;
      const open = blocks.at(-1);
      if (found !== null) {
        blocks.push({ mark: (found[1] ?? found[0]).trim(), passage: passage.index, from: at, to: at, lines: [line] });
      } else if (open !== undefined) {
        open.lines.push(line);
        open.to = at;
      }
    }
  }
  return blocks.map(({ lines, ...block }) => ({ ...block, text: lines.join("\n") + "\n" }));
}

/** Each moment a mark names as a word of its name, as `s12` names the mark `12`. */
export function marksOfMoments(moments: readonly string[], marks: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const moment of moments) {
    const words = [...new Set([...(moment.match(/\d+/g) ?? []), ...(moment.match(/[\p{L}\p{N}_]+/gu) ?? [])])];
    const mark = words.find((word) => marks.has(word));
    if (mark !== undefined) {
      out.set(moment, mark);
    }
  }
  return out;
}

/** A bound law's break: how far a subject's sum went past it, and at which moment it first did. */
export interface Shortfall {
  readonly subject: string;
  readonly predicate: string;
  readonly moment: string;
  readonly by: number;
  /** Below the least, rather than above the most. */
  readonly under: boolean;
}

/** One line a reading wrote on a running sum. */
export interface SumStatement {
  readonly at: string;
  readonly subject: string;
  readonly predicate: string;
  readonly amount: number;
}

/** The lines a canon file writes on the named sums, a `=` line counted as no change. */
export function sumStatements(text: string, sums: ReadonlySet<string>): SumStatement[] {
  return [...sumLines(text, sums)].flatMap(([key, lines]) => {
    const [at, slot, sign, value] = key.split("\u0000") as [string, string, string, string];
    const dot = slot.lastIndexOf(".");
    const amount = Number(value);
    if (sign === "=" || !Number.isFinite(amount)) {
      return [];
    }
    const statement = {
      at,
      subject: slot.slice(0, dot).replace(/^"(.*)"$/, "$1"),
      predicate: slot.slice(dot + 1),
      amount: sign === "-" ? -amount : amount,
    };
    return lines.map(() => statement);
  });
}

/** Each sum's earliest break in text order: past its bound, a sum's later breaks follow from it. */
export function firstBreaks(
  shortfalls: readonly Shortfall[],
  blocks: readonly Block[],
  markOf: ReadonlyMap<string, string>,
): Shortfall[] {
  const order = new Map(blocks.map((block, at) => [block.mark, at]));
  const placed = (each: Shortfall): number => order.get(markOf.get(each.moment) ?? "") ?? Number.POSITIVE_INFINITY;
  const first = new Map<string, Shortfall>();
  for (const each of shortfalls) {
    const key = each.subject + "\u0000" + each.predicate;
    const held = first.get(key);
    if (held === undefined || placed(each) < placed(held)) {
      first.set(key, each);
    }
  }
  return [...first.values()];
}

/** The blocks nearest before a break that could hold its misreading: a line on the sum that could
 * cover the shortfall read otherwise, or a block naming the subject with no line on it. */
export function suspectsOf(
  shortfall: Shortfall,
  blocks: readonly Block[],
  statements: readonly SumStatement[],
  markOf: ReadonlyMap<string, string>,
  names: readonly string[],
  read: ReadonlySet<string>,
  count: number,
): Block[] {
  const index = new Map(blocks.map((block, at) => [block.mark, at]));
  const end = index.get(markOf.get(shortfall.moment) ?? "");
  if (end === undefined) {
    return [];
  }
  const covers = new Set<number>();
  const stated = new Set<number>();
  for (const statement of statements) {
    const at = index.get(markOf.get(statement.at) ?? "");
    if (at === undefined || statement.subject !== shortfall.subject || statement.predicate !== shortfall.predicate) {
      continue;
    }
    stated.add(at);
    const worsens = shortfall.under ? statement.amount < 0 : statement.amount > 0;
    if (worsens && 2 * Math.abs(statement.amount) >= shortfall.by) {
      covers.add(at);
    }
  }
  const named = names.map((name) => new RegExp(wordPattern(name), "iu"));
  const out: Block[] = [];
  for (let at = end; at >= 0 && out.length < count; at--) {
    const block = blocks[at] as Block;
    if (read.has(block.mark)) {
      continue;
    }
    if (covers.has(at) || (!stated.has(at) && named.some((name) => name.test(block.text)))) {
      out.push(block);
    }
  }
  return out;
}

function wordPattern(name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`;
}

/** A canon file's lines that state at one of the moments, beside its world line. */
export function onlyAt(text: string, moments: ReadonlySet<string>): string {
  let at: string | null = null;
  const kept: string[] = [];
  for (const line of text.replace(/\n$/, "").split("\n")) {
    const block = /^@(\S+)(?:\s+(.*))?$/.exec(line);
    if (block !== null && block[2] === undefined) {
      at = block[1] as string;
    }
    const here = block === null ? at : (block[1] as string);
    if (/^world\s/.test(line) || (here !== null && moments.has(here))) {
      kept.push(line);
    }
  }
  return kept.join("\n") + "\n";
}
