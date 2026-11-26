import { DECIMAL, type Holding, type Statement } from "./rows.ts";

/** Exact decimal addition over strings, so money never meets a double. */
export function sum(amounts: readonly string[]): string {
  const scale = Math.max(0, ...amounts.map((amount) => amount.split(".")[1]?.length ?? 0));
  let total = 0n;
  for (const amount of amounts) {
    const negative = amount.startsWith("-");
    const [whole, fraction = ""] = (negative ? amount.slice(1) : amount).split(".");
    const scaled = BigInt((whole as string) + fraction.padEnd(scale, "0"));
    total += negative ? -scaled : scaled;
  }
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  const fraction = scale === 0 ? "" : "." + digits.slice(-scale);
  return (negative ? "-" : "") + whole + fraction;
}

/** A value as two spellings of it compare: case, spacing, curly quotes and closing stops aside. */
export function spelled(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']+|["'.,;:!?]+$/g, "")
    .trim()
    .toLowerCase();
}

export function sameValue(a: string, b: string): boolean {
  if (DECIMAL.test(a) && DECIMAL.test(b)) {
    return /^-?0+(\.0+)?$/.test(sum([a, b.startsWith("-") ? b.slice(1) : "-" + b]));
  }
  return spelled(a) === spelled(b);
}

const NEGATIONS: ReadonlySet<string> = new Set(["not", "no", "never", "nor", "without"]);

const NUMBERS: Readonly<Record<string, string>> = Object.fromEntries([
  ["once", "1"],
  ["twice", "2"],
  ["thrice", "3"],
  ...[
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
  ].map((word, index) => [word, String(index)]),
  ...["thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"].map((word, index) => [
    word,
    String(30 + index * 10),
  ]),
  ["hundred", "100"],
]);

/** Words that say nothing to a match: an article, and "o'clock" after an hour. */
const SILENT: ReadonlySet<string> = new Set(["a", "an", "the", "o'clock"]);

/** A value as words; a trailing ellipsis marks the last one cut, for a longer word to complete. */
export function wordsOf(value: string): { words: string[]; cut: boolean } {
  const plain = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .trim();
  const cut = /(\u2026|\.\.\.)$/.test(plain);
  const words = plain
    .split(/[^\p{L}\p{N}'.]+|(?<!\d)\.|\.(?!\d)/u)
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter((word) => word.length > 0 && !SILENT.has(word))
    .map((word) => NUMBERS[word] ?? word);
  return { words, cut };
}

/** A word without the ending English inflects it by, so "surpliced" reads as "surplice". */
function stem(word: string): string {
  return word.length < 5 ? word : word.replace(/(?:'s|ing|ed|es|s|d)$/, "").replace(/e$/, "");
}

function sameWord(prose: string, canon: string, last: boolean, cut: boolean): boolean {
  return prose === canon || stem(prose) === stem(canon) || (last && cut && canon.startsWith(prose));
}

/** Prose holds a description when canon states each of its words, or it each of canon's. */
export function within(held: string, value: string): boolean {
  const prose = wordsOf(value);
  const canon = wordsOf(held).words;
  const stated = (other: string): boolean =>
    prose.words.some((word, index) => sameWord(word, other, index === prose.words.length - 1, prose.cut));
  const negates = (word: string, index: number): boolean =>
    NEGATIONS.has(word) &&
    !prose.words.includes(word) &&
    canon.slice(index + 1, index + 4).some((other) => other.length > 3 && stated(other));
  const covered = (words: readonly string[], by: readonly string[], cut: boolean): boolean =>
    words.length > 0 &&
    words.every((word, index) => by.some((other) => sameWord(word, other, index === words.length - 1, cut)));
  const adds = covered(canon, prose.words, false) && !prose.words.some((word) => NEGATIONS.has(word));
  return (covered(prose.words, canon, prose.cut) || adds) && !canon.some(negates);
}

export function matches(held: string, value: string): boolean {
  return sameValue(held, value) || within(held, value);
}

/** The words prose changed in a near copy of canon's text, or null where it is no near copy. */
export function substituted(held: string, value: string): [string, string][] | null {
  const prose = wordsOf(value);
  const canon = wordsOf(held).words;
  const length = prose.words.length;
  if (length < 4 || canon.length < length) {
    return null;
  }
  let best: [string, string][] = prose.words.map((word): [string, string] => [word, ""]);
  for (let offset = 0; offset + length <= canon.length; offset++) {
    const pairs = prose.words
      .map((word, index): [string, string] => [word, canon[offset + index] as string])
      .filter(([word, other], index) => !sameWord(word, other, index === length - 1, prose.cut));
    best = pairs.length < best.length ? pairs : best;
  }
  const few = best.length > 0 && best.length <= Math.max(1, Math.floor(length / 4));
  return few && best.every(([word]) => !canon.includes(word)) ? best : null;
}

/** Whether a holding holds the claimed value; a claim naming no value asks only that it holds. */
export function holdsValue(holding: Holding, value: string | null): boolean {
  return value === null || holding.values.some((held) => held !== null && matches(held, value));
}

export function isNarration(voice: string | null): boolean {
  return voice === null || spelled(voice) === "narrator";
}

export function canonText(canon: readonly Statement[]): string {
  return canon
    .map(
      (statement) =>
        (statement.value === null ? "(set)" : clipped(statement.value)) +
        " from " +
        statement.at +
        (statement.until === null ? "" : " until " + statement.until) +
        (statement.voice === null ? "" : ", per " + statement.voice) +
        (statement.source === null ? "" : ", at " + statement.source),
    )
    .join("; ");
}

export function valuesText(holding: Holding | null, width: Width = "line"): string {
  if (holding === null) {
    return "(nothing)";
  }
  const values = holding.values.map((value) => (value === null ? "(set)" : clipped(value, width))).join(" | ");
  return values + (holding.contested ? " CONTESTED" : "");
}

/** How a reader prints a value of prose: cut to keep a fact on one line, or whole for a writer. */
export type Width = "line" | "whole";

export function widthOf(asked: { readonly full?: boolean }): Width {
  return asked.full === true ? "whole" : "line";
}

/** A line per fact stays one line: a value of prose is cut in the text, never in the data. */
const CLIP = 120;

export function clipped(value: string, width: Width = "line"): string {
  const line = value.replace(/\s+/g, " ").trim();
  return width === "line" && line.length > CLIP ? line.slice(0, CLIP - 1) + "…" : line;
}

/** A slot's values in its line: joined there, or, printed whole and several, counted there and
 * given one per line under it. */
export function valueList(
  values: readonly (string | null)[] | null,
  width: Width,
): { readonly inline: string; readonly below: readonly string[] } {
  const shown = (values ?? []).map((value) => (value === null ? "(set)" : clipped(value, width)));
  if (shown.length === 0) {
    return { inline: "(nothing)", below: [] };
  }
  return width === "whole" && shown.length > 1
    ? { inline: "(" + shown.length + " values)", below: shown }
    : { inline: shown.join(" | "), below: [] };
}

/** A line with the values it lists whole set under it, one each. */
export function withBelow(line: string, below: readonly string[]): string {
  return [line, ...below.map((value) => "    \u00b7 " + value)].join("\n");
}

/** Prose as a sentence is found in it: quotes straightened, spacing collapsed, case aside. */
export function proseForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The sentences of prose, each to its stop and closing quote, short fragments dropped. */
export function sentencesOf(text: string): string[] {
  const flat = text
    .replace(/^#+ .*$/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
  const found = flat.match(/[^.!?\u2026]+(?:[.!?\u2026]+["'\u201d\u2019)\]]*|$)/g) ?? [];
  return found.map((sentence) => sentence.trim()).filter((sentence) => sentence.split(" ").length > 2);
}
