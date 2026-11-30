export interface DocExample {
  readonly line: number;
  readonly lang: string;
  readonly code: string;
  /** The output block printed right after it, where the page shows one. */
  readonly shows?: string;
  /** The file a `literalinclude` takes its code from, its code empty until the file is read. */
  readonly include?: Include;
}

/** A `literalinclude`: the file, relative to the page, and the options that cut it. */
export interface Include {
  readonly path: string;
  readonly options: Readonly<Record<string, string>>;
}

/** A block of a page before it is paired with the output that follows it. */
interface Block {
  readonly line: number;
  readonly lang: string;
  readonly code: string;
  readonly include?: Include;
  /** How many lines of prose stand between the block before it and this one. */
  readonly gap: number;
}

const MD_FENCE = /^(\s*)(`{3,}|~{3,})\s*(.*)$/;
const MYST_DIRECTIVE = /^\{([\w:-]+)\}\s*(.*)$/;
const MYST_OPTION = /^:[\w-]+:/;
const CODE_DIRECTIVES: ReadonlySet<string> = new Set(["code-block", "code", "sourcecode", "doctest"]);
/** Sphinx's `doctest` directive holds an interactive session, whatever its argument names. */
const SESSION_DIRECTIVE = "doctest";
const RST_CODE = /^(\s*)\.\.\s+(code-block|code|sourcecode|doctest)::\s*([\w+-]*)\s*$/;
const RST_OPTION = /^\s+:[\w-]+:/;
const RST_HIGHLIGHT = /^\s*\.\.\s+highlight::\s*([\w+-]+)\s*$/;
const RST_INCLUDE = /^(\s*)\.\.\s+literalinclude::\s*(\S+)\s*$/;
const OPTION = /^\s*:([\w-]+):\s*(.*)$/;

/** The language Sphinx's lexer guesses from an included file's extension. */
const LANG_OF_EXTENSION: Readonly<Record<string, string>> = {
  py: "python",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  js: "javascript",
  mjs: "javascript",
  ts: "typescript",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  java: "java",
  go: "go",
  rb: "ruby",
  cs: "csharp",
  php: "php",
  rs: "rust",
};

function includeOf(path: string, optionLines: readonly string[]): { lang: string; include: Include } {
  const options: Record<string, string> = {};
  for (const line of optionLines) {
    const option = OPTION.exec(line);
    if (option !== null) {
      options[option[1]!] = option[2]!.trim();
    }
  }
  const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  const lang = (options["language"] ?? LANG_OF_EXTENSION[extension] ?? "").toLowerCase();
  return { lang, include: { path, options } };
}

/** The code a `literalinclude` shows of its file's text, cut as Sphinx cuts it: `lines` first,
 * then `start-at`/`start-after` and `end-at`/`end-before`. */
export function includedCode(text: string, { options }: Include): string {
  let lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  const ranges = options["lines"];
  if (ranges !== undefined) {
    const kept: string[] = [];
    for (const range of ranges.split(",")) {
      const [from, to] = range.trim().split("-") as [string, string | undefined];
      const first = from === "" ? 1 : Number(from);
      const last = to === undefined ? first : to === "" ? lines.length : Number(to);
      kept.push(...lines.slice(first - 1, last));
    }
    lines = kept;
  }
  const start = options["start-at"] ?? options["start-after"];
  if (start !== undefined) {
    const at = lines.findIndex((line) => line.includes(start));
    lines = at < 0 ? [] : lines.slice(options["start-at"] === undefined ? at + 1 : at);
  }
  const end = options["end-at"] ?? options["end-before"];
  if (end !== undefined) {
    const at = lines.findIndex((line) => line.includes(end));
    lines = at < 0 ? lines : lines.slice(0, options["end-at"] === undefined ? at : at + 1);
  }
  return lines.join("\n");
}
/** A paragraph ending in `::` opens a literal block, which Sphinx highlights in the language the
 * last `highlight` directive named. */
const RST_LITERAL = /(^|[^:\s]\s*)::\s*$/;

/** The languages a page tags a block of printed output with, rather than code a reader runs. */
const OUTPUT_LANGS: ReadonlySet<string> = new Set(["", "text", "output", "none", "plain", "txt"]);

/** How many lines of prose may stand between an example and the output block it is shown with. */
const SHOWN_WITHIN = 3;

function prose(line: string): boolean {
  return line.trim() !== "";
}

function closes(line: string, fence: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith(fence) && [...trimmed].every((char) => char === fence[0]);
}

function dedent(lines: readonly string[], indent: string): string {
  return lines.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart())).join("\n");
}

/** The fenced blocks of Markdown or MyST, a directive's body read for the blocks nested in it. */
function markdownBlocks(lines: readonly string[], base: number, blocks: Block[]): void {
  let gap = 0;
  for (let at = 0; at < lines.length; at++) {
    const opened = MD_FENCE.exec(lines[at]!);
    if (opened === null) {
      gap += prose(lines[at]!) ? 1 : 0;
      continue;
    }
    const [, indent, fence, info] = opened as unknown as [string, string, string, string];
    let end = at + 1;
    while (end < lines.length && !closes(lines[end]!, fence)) {
      end++;
    }
    const body = lines.slice(at + 1, end);
    const directive = MYST_DIRECTIVE.exec(info.trim());
    if (directive?.[1] === "literalinclude") {
      blocks.push({ line: base + at + 1, code: "", gap, ...includeOf(directive[2]!.trim(), body) });
    } else if (directive !== null && !CODE_DIRECTIVES.has(directive[1]!)) {
      markdownBlocks(body, base + at + 1, blocks);
    } else {
      const named = directive === null ? info : directive[1] === SESSION_DIRECTIVE ? "pycon" : directive[2]!;
      const lang = named.trim().split(/\s+/)[0]!.toLowerCase();
      const kept = directive === null ? body : body.slice(body.findIndex((line) => !MYST_OPTION.test(line.trim())));
      blocks.push({ line: base + at + 1, lang, code: dedent(kept, indent), gap });
    }
    gap = 0;
    at = end;
  }
}

/** The code blocks of reStructuredText: `code-block` directives, and literal blocks in the language
 * the page last set, each body the lines indented under its opening line. */
function rstBlocks(lines: readonly string[], blocks: Block[]): void {
  let gap = 0;
  let highlighted = "";
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    const highlight = RST_HIGHLIGHT.exec(line);
    if (highlight !== null) {
      highlighted = highlight[1]!.toLowerCase();
      continue;
    }
    const included = RST_INCLUDE.exec(line);
    if (included !== null) {
      let end = at + 1;
      while (end < lines.length && RST_OPTION.test(lines[end]!)) {
        end++;
      }
      blocks.push({ line: at + 1, code: "", gap, ...includeOf(included[2]!, lines.slice(at + 1, end)) });
      gap = 0;
      at = end - 1;
      continue;
    }
    const directive = RST_CODE.exec(line);
    const literal = directive === null && !/^\s*\.\./.test(line) && RST_LITERAL.test(line);
    if (directive === null && !literal) {
      gap += prose(line) ? 1 : 0;
      continue;
    }
    const indent = line.search(/\S/);
    let end = at + 1;
    while (end < lines.length && ((directive !== null && RST_OPTION.test(lines[end]!)) || !prose(lines[end]!))) {
      end++;
    }
    const first = end;
    while (end < lines.length && (!prose(lines[end]!) || lines[end]!.search(/\S/) > indent)) {
      end++;
    }
    const body = lines.slice(first, end);
    while (body.length > 0 && !prose(body.at(-1)!)) {
      body.pop();
    }
    if (body.length > 0) {
      const deeper = body.find(prose)?.match(/^\s*/)?.[0] ?? "";
      const lang =
        directive === null ? highlighted : directive[2] === SESSION_DIRECTIVE ? "pycon" : directive[3]!.toLowerCase();
      blocks.push({ line: (literal ? first : at) + 1, lang, code: dedent(body, deeper), gap: literal ? gap + 1 : gap });
    }
    gap = 0;
    at = end - 1;
  }
}

function blocksOf(text: string, rst: boolean): Block[] {
  const lines = text.split(/\r?\n/);
  const blocks: Block[] = [];
  if (rst) {
    rstBlocks(lines, blocks);
  } else {
    markdownBlocks(lines, 0, blocks);
  }
  return blocks;
}

/** A block whose fence names the wrong thing: printed output tagged as code, or code a reader
 * would run tagged as output, so a check runs the one and never the other. */
export interface Misfenced {
  readonly line: number;
  readonly lang: string;
  readonly says: string;
}

const TABLE_ROW = /^\s*(\||\+-)/;
const STATEMENT = /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|COPY|REFRESH|SET|WITH)\s/i;

/** Each block of a page fenced as what it does not hold. */
export function misfencedIn(text: string, rst: boolean): Misfenced[] {
  const found: Misfenced[] = [];
  for (const { line, lang, code, include } of blocksOf(text, rst)) {
    const filled = code.split("\n").filter(prose);
    if (include !== undefined || filled.length === 0) {
      continue;
    }
    if (!OUTPUT_LANGS.has(lang) && filled.filter((each) => TABLE_ROW.test(each)).length * 2 > filled.length) {
      found.push({ line, lang, says: `fenced as ${lang}, it holds a printed table: tag it as output (text)` });
    } else if (OUTPUT_LANGS.has(lang) && STATEMENT.test(filled[0]!) && /;\s*$/m.test(code)) {
      const as = lang === "" ? "untagged" : `fenced as ${lang}`;
      found.push({ line, lang, says: `${as}, it holds a statement a reader runs: tag it with its language` });
    }
  }
  return found;
}

/** Each code example of a Markdown, MyST or reStructuredText page, in page order, each paired
 * with the output block shown right after it. */
export function examplesIn(text: string, rst: boolean): DocExample[] {
  const blocks = blocksOf(text, rst);
  const examples: DocExample[] = [];
  blocks.forEach((block, at) => {
    if (OUTPUT_LANGS.has(block.lang)) {
      return;
    }
    const next = blocks[at + 1];
    const shown = next !== undefined && OUTPUT_LANGS.has(next.lang) && next.gap <= SHOWN_WITHIN;
    examples.push({
      line: block.line,
      lang: block.lang,
      code: block.code,
      ...(shown ? { shows: next.code } : {}),
      ...(block.include === undefined ? {} : { include: block.include }),
    });
  });
  return examples;
}
