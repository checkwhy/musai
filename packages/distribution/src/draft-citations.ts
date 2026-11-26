import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Workspace } from "@musai/api-core";
import { ANCHOR_ID_PREFIX_PATTERN, type NextCall, splitReceiptsSection } from "@musai/records";
import { parseSource, readerText, type TextQuote } from "./cite.js";
import { type DraftSentence, FOOTNOTE_DEFINITION } from "./draft.js";
import { located } from "./paths.js";
import { findQuote, nearestPassage, normalizedText } from "./rendered-text.js";

/** What a draft's own citation apparatus says one sentence rests on. */
export interface SentenceCitations {
  /** Each source the sentence names, through its footnotes or its own links, as written. */
  readonly sources: readonly string[];
  /** The writer's footnotes it carries whose definitions rest on other footnotes. */
  readonly rests: readonly string[];
  /** The words it quotes, as it quotes them. */
  readonly quotes: readonly string[];
  /** Passages its citations pin by text fragment, each with the source it is pinned in. */
  readonly passages: readonly { readonly source: string; readonly quote: TextQuote }[];
  /** The writer's footnote labels it carries. */
  readonly labels: readonly string[];
}

/** A writer's footnote: what its definition cites and which other footnotes it rests on. */
interface Footnote {
  readonly targets: readonly string[];
  readonly rests: readonly string[];
}

const RECEIPT_LABEL = new RegExp(`^${ANCHOR_ID_PREFIX_PATTERN}(?::|$)`);
const WRITER_REFERENCE = /\[\^([^\]\s]+)\](?!:)/g;
const LINK = /!?\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const BARE_URL = /<?(https?:\/\/[^\s<>()\]]+[^\s<>()\].,;:!?'"])>?/g;
const QUOTED = /"([^"]+)"|“([^”]+)”/g;
const ELLIPSIS = /\s*(?:\.\.\.|…|\[\.\.\.\]|\[…\])\s*/;
/** Fewer words than this inside quotation marks is a term or a scare quote, not a quotation. */
const QUOTED_WORDS = 3;

function writerLabels(text: string): string[] {
  return [...text.matchAll(WRITER_REFERENCE)].map((match) => match[1]!).filter((label) => !RECEIPT_LABEL.test(label));
}

/** Link targets and bare URLs a span of the draft names, in order, in-page anchors left out. */
function targetsIn(text: string): string[] {
  const linked = [...text.matchAll(LINK)].map((match) => match[2]!);
  const bare = [...text.replace(LINK, " ").matchAll(BARE_URL)].map((match) => match[1]!);
  return [...linked, ...bare].filter((target) => !target.startsWith("#"));
}

/** Pure: the writer's footnote definitions in a draft's body, by label. */
function footnotesOf(draft: string): Map<string, Footnote> {
  const notes = new Map<string, Footnote>();
  for (const line of splitReceiptsSection(draft).body.split("\n")) {
    const match = FOOTNOTE_DEFINITION.exec(line.replace(/\r$/, ""));
    if (match === null || RECEIPT_LABEL.test(match[1]!)) {
      continue;
    }
    notes.set(match[1]!, { targets: targetsIn(match[2]!), rests: writerLabels(match[2]!) });
  }
  return notes;
}

/** The quotations a sentence makes: words in quotation marks, its links' own markup left out. */
function quotationsIn(sentence: string): string[] {
  const prose = sentence.replace(LINK, (_whole, text: string) => text).replace(WRITER_REFERENCE, "");
  return [...prose.matchAll(QUOTED)]
    .map((match) => (match[1] ?? match[2]!).trim())
    .filter((quote) => quote.split(/\s+/).length >= QUOTED_WORDS);
}

/** Pure: what each sentence of a draft cites through the draft's own footnotes and links, by its
 * position; a sentence citing nothing and quoting nothing is left out. */
export function citationsOf(draft: string, sentences: readonly DraftSentence[]): Map<number, SentenceCitations> {
  const notes = footnotesOf(draft);
  const cited = new Map<number, SentenceCitations>();
  sentences.forEach((sentence, at) => {
    // A quotation in code is an argument, never a passage the writer cites.
    if (sentence.fenced === true) {
      return;
    }
    const labels = writerLabels(sentence.text).filter((label) => notes.has(label));
    const targets = [
      ...labels.flatMap((label) => notes.get(label)!.targets),
      ...targetsIn(sentence.text.replace(WRITER_REFERENCE, "")),
    ];
    const sources: string[] = [];
    const passages: { source: string; quote: TextQuote }[] = [];
    for (const target of targets) {
      const source = withoutFragment(target);
      if (!sources.includes(source)) {
        sources.push(source);
      }
      if (source !== target) {
        const quote = parseSource(target).quote;
        if (quote !== undefined) {
          passages.push({ source, quote });
        }
      }
    }
    const rests = labels.filter((label) => notes.get(label)!.rests.length > 0);
    const quotes = quotationsIn(sentence.text);
    if (sources.length + rests.length + quotes.length > 0) {
      cited.set(at, { sources, rests, quotes, passages, labels });
    }
  });
  return cited;
}

/** Pure: every source a draft cites, through its footnote definitions and its sentences' links. */
export function draftSources(draft: string, cited: ReadonlyMap<number, SentenceCitations>): string[] {
  const defined = [...footnotesOf(draft).values()].flatMap(({ targets }) => targets.map(withoutFragment));
  return [...new Set([...defined, ...[...cited.values()].flatMap(({ sources }) => sources)])];
}

function withoutFragment(target: string): string {
  const hash = target.indexOf("#:~:text=");
  return hash === -1 ? target : target.slice(0, hash);
}

/** Pure: each source of the draft beside every sentence that falls without it, directly or through
 * the footnotes resting on one that cites it, in draft order. */
export function fallsWithout(
  draft: string,
  cited: ReadonlyMap<number, SentenceCitations>,
): Map<string, readonly number[]> {
  const notes = footnotesOf(draft);
  const resting = (fallen: ReadonlySet<string>): Set<string> => {
    const reached = new Set(fallen);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [label, note] of notes) {
        if (!reached.has(label) && note.rests.some((rest) => reached.has(rest))) {
          reached.add(label);
          grew = true;
        }
      }
    }
    return reached;
  };
  const falls = new Map<string, readonly number[]>();
  const sources = [...new Set([...cited.values()].flatMap(({ sources }) => sources))];
  for (const source of sources) {
    const direct = [...notes].filter(([, note]) => note.targets.some((target) => withoutFragment(target) === source));
    const labels = resting(new Set(direct.map(([label]) => label)));
    const at = [...cited]
      .filter(([, each]) => each.sources.includes(source) || each.labels.some((label) => labels.has(label)))
      .map(([index]) => index);
    falls.set(source, at);
  }
  return falls;
}

/** How one sentence's citations read against the sources' texts. */
export interface CitationReading {
  readonly state: "holds" | "fails" | "open" | "no claim";
  readonly reason: string;
  readonly next?: readonly NextCall[];
}

/** The text a source reads, or why it could not be read. */
export type SourceTexts = ReadonlyMap<string, { readonly text: string } | { readonly failed: string }>;

/** A source as written in the draft, as the kernel names it relative to the folder's top. */
export async function folderSource(target: string, draftFile: string | undefined, top: string): Promise<string> {
  if (/^https?:\/\//i.test(target)) {
    return target;
  }
  const base = draftFile === undefined ? process.cwd() : dirname(draftFile);
  const absolute = isAbsolute(target) ? target : join(base, decodeURIComponent(target));
  return relative(await located(top), await located(absolute))
    .split(sep)
    .join("/");
}

/** Reads every source a draft's citations name, once each. */
export async function readCitedSources(
  opened: Workspace,
  top: string,
  privatePaths: readonly string[],
  draftFile: string | undefined,
  sources: readonly string[],
): Promise<SourceTexts> {
  const texts = new Map<string, { text: string } | { failed: string }>();
  for (const source of sources) {
    try {
      const spec = await folderSource(source, draftFile, top);
      texts.set(source, { text: await readerText(opened, top, privatePaths, parseSource(spec)) });
    } catch (error) {
      texts.set(source, { failed: error instanceof Error ? error.message : String(error) });
    }
  }
  return texts;
}

/** Whether a quotation stands verbatim in a text: each run between its ellipses, in order, with the
 * mark that closes it and the capital that opens it forgiven. */
function quotedIn(text: string, quotation: string): boolean {
  let from = 0;
  for (const raw of quotation.split(ELLIPSIS).filter((piece) => piece !== "")) {
    const piece = normalizedText(raw).replace(/[.,;:!?]+$/, "");
    const spellings = [
      piece,
      `${piece[0]!.toLowerCase()}${piece.slice(1)}`,
      `${piece[0]!.toUpperCase()}${piece.slice(1)}`,
    ];
    const at = Math.min(
      ...spellings.map((spelling) => {
        const found = text.indexOf(spelling, from);
        return found === -1 ? Number.POSITIVE_INFINITY : found;
      }),
    );
    if (at === Number.POSITIVE_INFINITY) {
      return false;
    }
    from = at + piece.length;
  }
  return true;
}

function listed(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** Pure: how a sentence's citations read: each quotation found verbatim in a source it cites, or
 * where else the draft's sources read it, or the nearest wording; a paraphrase left a reading. */
export function readCitations(sentence: string, citations: SentenceCitations, texts: SourceTexts): CitationReading {
  const statement = sentence.replace(WRITER_REFERENCE, "").replace(/\s+/g, " ").trim();
  const readable = citations.sources.filter((source) => "text" in (texts.get(source) ?? { failed: "" }));
  const textOf = (source: string) => (texts.get(source) as { text: string }).text;
  for (const quotation of citations.quotes) {
    if (citations.sources.length === 0) {
      return {
        state: "no claim",
        reason: `it quotes "${quotation}" and names no source for it`,
      };
    }
    if (readable.some((source) => quotedIn(textOf(source), quotation))) {
      continue;
    }
    if (readable.length < citations.sources.length) {
      continue;
    }
    const elsewhere = [...texts]
      .filter(
        ([source, read]) => !citations.sources.includes(source) && "text" in read && quotedIn(read.text, quotation),
      )
      .map(([source]) => source);
    if (elsewhere.length > 0) {
      return {
        state: "fails",
        reason: `it quotes "${quotation}", which ${listed(elsewhere)} reads and ${listed(citations.sources)}, which it cites, does not`,
      };
    }
    const nearest = readable.map((source) => nearestPassage(textOf(source), quotation)).find((near) => near !== null);
    return {
      state: "fails",
      reason: `${listed(citations.sources)} does not read "${quotation}"${nearest === undefined ? "" : `; the nearest it reads is "${nearest}"`}`,
    };
  }
  for (const { source, quote } of citations.passages) {
    const read = texts.get(source);
    if (read !== undefined && "text" in read && findQuote(read.text, quote) === null) {
      const nearest = nearestPassage(read.text, [quote.start, quote.end ?? ""].join(" ").trim());
      return {
        state: "fails",
        reason: `the passage its citation pins is not in ${source}${nearest === null ? "" : `; the nearest it reads is "${nearest}"`}`,
      };
    }
  }
  const unread = citations.sources.filter((source) => !readable.includes(source));
  if (unread.length > 0) {
    const why = texts.get(unread[0]!) as { failed: string } | undefined;
    return { state: "open", reason: why?.failed ?? `${unread[0]} could not be read` };
  }
  if (citations.quotes.length > 0 && citations.sources.length > 0) {
    return {
      state: "holds",
      reason: `its quoted words stand verbatim in ${listed(readable)}; what it says around them is a reading`,
    };
  }
  if (citations.passages.length > 0) {
    return {
      state: "open",
      reason: `it paraphrases the passage its citation pins, which ${listed(readable)} reads; whether the passage says this is a reading`,
    };
  }
  if (citations.sources.length === 0) {
    return {
      state: "open",
      reason: `it rests on ${citations.rests.map((label) => `[^${label}]`).join(", ")}; whether it follows is a reading`,
    };
  }
  return {
    state: "open",
    reason: `it cites ${listed(readable)} and quotes nothing from it; pin the passage it rests on as #:~:text=<words> to have its words checked`,
    next: [{ operation: "claim.cite", input: { statement } }],
  };
}
