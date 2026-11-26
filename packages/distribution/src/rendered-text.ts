import { spawn } from "node:child_process";
import { OperationError } from "@musai/api-core";

/** How a source's bytes were turned into the text a quote is found in. */
export type RenderedForm = "text" | "html" | "pdf";

export interface RenderedText {
  readonly form: RenderedForm;
  readonly text: string;
}

const DASHES = /[‐-―−]/g;
const SINGLE_QUOTES = /[‘’‚‛′]/g;
const DOUBLE_QUOTES = /[“”„‟″]/g;

/** Text as a quote is matched against it: compatibility-composed, typographic quotes and dashes
 * folded, soft hyphens dropped, every run of whitespace one space; case is kept. */
export function normalizedText(text: string): string {
  return text
    .normalize("NFKC")
    .replaceAll("­", "")
    .replace(DASHES, "-")
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  times: "×",
  rarr: "→",
  larr: "←",
};

function decodedEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const HIDDEN_ELEMENTS = /<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const BLOCK_TAGS =
  /<\/?(p|div|br|li|ul|ol|tr|td|th|table|h[1-6]|section|article|header|footer|nav|aside|main|pre|blockquote|dd|dt|dl|hr|figure|figcaption)\b[^>]*>/gi;

/** The words an HTML page shows a reader, with no layout engine: hidden elements, comments and tags
 * go, entities decode, and a block boundary is a line break. */
export function htmlText(html: string): string {
  return decodedEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(HIDDEN_ELEMENTS, " ")
      .replace(BLOCK_TAGS, "\n")
      .replace(/<[^>]*>/g, ""),
  );
}

function looksLikeHtml(text: string): boolean {
  return /^\s*(?:<!doctype html|<html[\s>])/i.test(text.slice(0, 1024));
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
}

/** A PDF's text as poppler's `pdftotext` lays it out, a word broken across lines joined again. */
async function pdfText(spec: string, bytes: Uint8Array): Promise<string> {
  const text = await new Promise<string>((resolve, reject) => {
    const child = spawn("pdftotext", ["-enc", "UTF-8", "-", "-"], { stdio: ["pipe", "pipe", "pipe"], env: {} });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "ENOENT"
          ? new OperationError({
              reason: "tool-unavailable",
              about: [spec],
              detail: `refusing to cite ${spec}: a PDF is read through poppler's pdftotext, and none is on PATH; install poppler (brew install poppler, apt-get install poppler-utils)`,
            })
          : error,
      ),
    );
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(out).toString("utf8"))
        : reject(
            new OperationError({
              reason: "invalid-input",
              about: [spec],
              detail: `refusing to cite ${spec}: pdftotext could not read it: ${Buffer.concat(err).toString("utf8").trim()}`,
            }),
          ),
    );
    child.stdin.end(bytes);
  });
  return text.replace(/(\p{Ll})-\n\s*(\p{Ll})/gu, "$1$2");
}

/** The text a reader sees in a source: a PDF's through pdftotext, an HTML page's words, any other
 * UTF-8 as it stands; `null` for bytes that are none of these. */
export async function renderedText(spec: string, bytes: Uint8Array): Promise<RenderedText | null> {
  if (isPdf(bytes)) {
    return { form: "pdf", text: await pdfText(spec, bytes) };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return looksLikeHtml(text) ? { form: "html", text: htmlText(text) } : { form: "text", text };
}

export interface QuoteTerms {
  readonly start: string;
  readonly end?: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

/** Where a quote stands in normalized text: the passage from its start through its end, and how
 * many places it stands at; `null` where it stands nowhere. */
export function findQuote(text: string, quote: QuoteTerms): { passage: string; occurrences: number } | null {
  const start = normalizedText(quote.start);
  const end = quote.end === undefined ? undefined : normalizedText(quote.end);
  const prefix = quote.prefix === undefined ? undefined : normalizedText(quote.prefix);
  const suffix = quote.suffix === undefined ? undefined : normalizedText(quote.suffix);
  const found: string[] = [];
  for (let at = text.indexOf(start); at !== -1; at = text.indexOf(start, at + 1)) {
    if (prefix !== undefined && !text.slice(0, at).trimEnd().endsWith(prefix)) {
      continue;
    }
    let through = at + start.length;
    if (end !== undefined) {
      const ends = text.indexOf(end, through);
      if (ends === -1) {
        continue;
      }
      through = ends + end.length;
    }
    if (suffix !== undefined && !text.slice(through).trimStart().startsWith(suffix)) {
      continue;
    }
    found.push(text.slice(at, through));
  }
  return found.length === 0 ? null : { passage: found[0]!, occurrences: found.length };
}

const SLIGHT_WORDS: ReadonlySet<string> = new Set(
  "a an and are as at be by for from in is it its of on or that the this to was were with".split(" "),
);

/** A word as nearness weighs it, lower-cased and bare of punctuation; `null` for a slight one. */
function weighed(word: string): string | null {
  const bare = word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return bare === "" || SLIGHT_WORDS.has(bare) ? null : bare;
}

/** The run of words in the text most like the quote's, where at least half its weighty words recur
 * there, from the first of them to the last: what a reworded passage reads now. */
export function nearestPassage(text: string, quote: string): string | null {
  const wanted = normalizedText(quote).split(" ");
  const want = new Map<string, number>();
  for (const word of wanted.map(weighed)) {
    if (word !== null) {
      want.set(word, (want.get(word) ?? 0) + 1);
    }
  }
  const weight = [...want.values()].reduce((sum, count) => sum + count, 0);
  const words = text.split(" ");
  const width = Math.min(words.length, wanted.length + 2);
  if (weight === 0) {
    return null;
  }
  let best = { score: 0, at: 0 };
  for (let at = 0; at + width <= words.length; at += 1) {
    const left = new Map(want);
    let shared = 0;
    for (const word of words.slice(at, at + width).map(weighed)) {
      const count = word === null ? 0 : (left.get(word) ?? 0);
      if (count > 0) {
        left.set(word!, count - 1);
        shared += 1;
      }
    }
    if (shared > best.score) {
      best = { score: shared, at };
    }
  }
  if (best.score * 2 < weight) {
    return null;
  }
  const span = words.slice(best.at, best.at + width);
  const weighty = (word: string) => {
    const bare = weighed(word);
    return bare !== null && want.has(bare);
  };
  const first = span.findIndex(weighty);
  const last = span.findLastIndex(weighty);
  return span.slice(first, last + 1).join(" ");
}

const CONTEXT_WORDS = 6;

/** The words standing just before and after a passage's first place in normalized text. */
export function contextOf(text: string, passage: string): { before: string; after: string } {
  const at = text.indexOf(passage);
  const before = text.slice(0, Math.max(at, 0)).trimEnd().split(" ").slice(-CONTEXT_WORDS).join(" ");
  const after = text
    .slice(at + passage.length)
    .trimStart()
    .split(" ")
    .slice(0, CONTEXT_WORDS)
    .join(" ");
  return { before, after };
}

/** What stands now between the words that stood around a passage, where either still stands: the
 * passage as reworded in place. */
export function rewordedPassage(
  text: string,
  context: { readonly before: string; readonly after: string },
  passage: string,
): string | null {
  const width = passage.split(" ").length;
  const from = context.before === "" ? -1 : text.indexOf(context.before);
  const start = from === -1 ? -1 : from + context.before.length;
  if (start !== -1) {
    const rest = text.slice(start).trimStart();
    const ends = context.after === "" ? -1 : rest.indexOf(context.after);
    return ends !== -1 && ends <= passage.length * 3
      ? rest.slice(0, ends).trimEnd()
      : rest.split(" ").slice(0, width).join(" ");
  }
  const ends = context.after === "" ? -1 : text.indexOf(context.after);
  return ends === -1 ? null : text.slice(0, ends).trimEnd().split(" ").slice(-width).join(" ");
}
