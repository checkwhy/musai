import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { OperationError, pathInFolder, spelledPath, type Workspace } from "@musai/api-core";
import {
  type ClaimRecord,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  type EvidenceEdge,
  hexOfRecordId,
  type PerformedRunRecord,
  type RecordId,
  rawId,
  versionString,
} from "@musai/records";
import { credentialIn, performFetch, RUNNER_PERFORMER } from "@musai/run";
import { MUSAI_CORE } from "./core.js";
import {
  contextOf,
  findQuote,
  nearestPassage,
  normalizedText,
  renderedText,
  rewordedPassage,
} from "./rendered-text.js";

/** The condition naming what a read claim was read from, beside its statement. */
export const READ_CONDITION = `${MUSAI_CORE.module}/read`;

/** The selectors a read edge carries, the source and what of it was read named in the key. */
const LINES_PARSER = "lines";
const QUOTE_PARSER = "quote";
const POINTER_PARSER = "pointer";
const READ_PARSERS: ReadonlySet<string> = new Set([LINES_PARSER, QUOTE_PARSER, POINTER_PARSER]);
const SELECTOR_VERSION = versionString("1");

/** What one read takes in at most, so a citation stays a passage rather than a copy. */
export const READ_LIMIT_BYTES = 64 * 1024;

/** Lines counted from 1, `to` inclusive; absent, the whole source. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

/** A passage named by its words, as a W3C text fragment names one: `start`, through `end` where
 * given, between `prefix` and `suffix` where given, all as the document renders to text. */
export interface TextQuote {
  readonly start: string;
  readonly end?: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

/** What of a source was read: its lines, a quoted passage of its rendered text, or a JSON value. */
export interface Selection {
  readonly lines?: LineRange;
  readonly quote?: TextQuote;
  readonly pointer?: string;
}

export type Source =
  | ({ readonly kind: "file"; readonly path: string } & Selection)
  | ({ readonly kind: "url"; readonly url: string } & Selection);

const TEXT_DIRECTIVE = "#:~:text=";

/** A text fragment's term, escaped where its own syntax would read it. */
function fragmentTerm(term: string): string {
  return encodeURIComponent(term).replaceAll("-", "%2D");
}

function quoteFragment(quote: TextQuote): string {
  return [
    quote.prefix === undefined ? [] : [`${fragmentTerm(quote.prefix)}-`],
    [fragmentTerm(quote.start)],
    quote.end === undefined ? [] : [fragmentTerm(quote.end)],
    quote.suffix === undefined ? [] : [`-${fragmentTerm(quote.suffix)}`],
  ]
    .flat()
    .join(",");
}

/** A source in its one spelling: `path#L10-L20`, `path#L10`, a bare path, a URL with the same
 * fragment, a text fragment `#:~:text=…` a browser highlights, or a JSON pointer `#/a/0`. */
export function sourceText(source: Source): string {
  const where = source.kind === "file" ? source.path : source.url;
  if (source.quote !== undefined) {
    return `${where}${TEXT_DIRECTIVE}${quoteFragment(source.quote)}`;
  }
  if (source.pointer !== undefined) {
    return `${where}#${source.pointer.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (source.lines === undefined) {
    return where;
  }
  const { from, to } = source.lines;
  return from === to ? `${where}#L${from}` : `${where}#L${from}-L${to}`;
}

function refusedSource(spec: string, detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [spec], detail: `refusing to cite ${spec}: ${detail}` });
}

function rangeOf(spec: string, first: string, last: string | undefined): LineRange {
  const from = Number(first);
  const to = last === undefined ? from : Number(last);
  if (from < 1 || to < from) {
    throw refusedSource(spec, "its lines count from 1 and the last is not before the first");
  }
  return { from, to };
}

const FRAGMENT = /^(.*)#L(\d+)(?:-L?(\d+))?$/;
const COLON_RANGE = /^(.*?):(\d+)(?:-(\d+))?$/;
const POINTER_FRAGMENT = /^(.*?)#(\/.*)?$/;

function decodedTerm(spec: string, term: string): string {
  try {
    const decoded = decodeURIComponent(term);
    if (normalizedText(decoded) === "") {
      throw refusedSource(spec, "a text fragment names words, and one of its terms is empty");
    }
    return decoded;
  } catch (error) {
    throw error instanceof OperationError
      ? error
      : refusedSource(spec, "a text fragment's term is not percent-encoded");
  }
}

/** Reads a text fragment's terms as the W3C draft spells them: `[prefix-,]start[,end][,-suffix]`.
 */
function parseQuote(spec: string, directive: string): TextQuote {
  const terms = directive.split(",");
  const prefix = terms[0]?.endsWith("-") === true ? terms.shift()!.slice(0, -1) : undefined;
  const suffix = terms.at(-1)?.startsWith("-") === true ? terms.pop()!.slice(1) : undefined;
  if (terms.length < 1 || terms.length > 2) {
    throw refusedSource(spec, "a text fragment is #:~:text=[prefix-,]start[,end][,-suffix]");
  }
  return {
    start: decodedTerm(spec, terms[0]!),
    ...(terms[1] === undefined ? {} : { end: decodedTerm(spec, terms[1]) }),
    ...(prefix === undefined ? {} : { prefix: decodedTerm(spec, prefix) }),
    ...(suffix === undefined ? {} : { suffix: decodedTerm(spec, suffix) }),
  };
}

/** The selection a fragment names beside the location it follows. */
function selectionOf(spec: string): { readonly where: string; readonly selection: Selection; readonly colon: boolean } {
  const quoted = spec.indexOf(TEXT_DIRECTIVE);
  if (quoted !== -1) {
    return {
      where: spec.slice(0, quoted),
      selection: { quote: parseQuote(spec, spec.slice(quoted + TEXT_DIRECTIVE.length)) },
      colon: false,
    };
  }
  const fragment = FRAGMENT.exec(spec);
  if (fragment !== null) {
    return { where: fragment[1]!, selection: { lines: rangeOf(spec, fragment[2]!, fragment[3]) }, colon: false };
  }
  const pointer = POINTER_FRAGMENT.exec(spec);
  if (pointer?.[2] !== undefined) {
    const segments = pointer[2].split("/").map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        throw refusedSource(spec, "a JSON pointer's segment is not percent-encoded");
      }
    });
    return { where: pointer[1]!, selection: { pointer: segments.join("/") }, colon: false };
  }
  return { where: spec, selection: {}, colon: true };
}

/** Reads `path#L10-L20`, `path:10-20`, their one-line forms, a text fragment, a JSON pointer and a
 * bare path or URL. */
export function parseSource(spec: string): Source {
  const { where, selection, colon: colonAllowed } = selectionOf(spec);
  if (/^https?:\/\//i.test(where)) {
    if (where.includes("#")) {
      throw refusedSource(
        spec,
        "a URL is cited whole, by #L<first>-L<last>, by a text fragment #:~:text=<words> or by a JSON pointer #/<key>, and any other fragment names nothing",
      );
    }
    return { kind: "url", url: where, ...selection };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(where)) {
    throw refusedSource(spec, "a source is a path in this folder or an http or https URL");
  }
  const colon = colonAllowed ? COLON_RANGE.exec(spec) : null;
  const path = colon?.[1] ?? where;
  const lines = colon !== null ? rangeOf(spec, colon[2]!, colon[3]) : selection.lines;
  const spelled = spelledPath(path);
  if ("problem" in spelled || spelled.spelled === "" || spelled.spelled === ".") {
    throw refusedSource(
      spec,
      "problem" in spelled ? spelled.problem : "a read names a file, never the folder as a whole",
    );
  }
  return {
    kind: "file",
    path: spelled.spelled,
    ...selection,
    ...(lines === undefined ? {} : { lines }),
  };
}

/** The lines a range names, joined by line feeds, a carriage return kept where the file has one. */
export function selectLines(text: string, lines: LineRange | undefined): string | null {
  if (lines === undefined) {
    return text;
  }
  const all = text.split("\n");
  if (all.at(-1) === "") {
    all.pop();
  }
  return lines.to > all.length ? null : all.slice(lines.from - 1, lines.to).join("\n");
}

/** Where the passage stands among the text's lines as a whole run of them, or `null`. */
export function locateLines(text: string, passage: string): LineRange | null {
  const all = text.split("\n");
  const wanted = passage.split("\n");
  for (let at = 0; at + wanted.length <= all.length; at += 1) {
    if (wanted.every((line, offset) => all[at + offset] === line)) {
      return { from: at + 1, to: at + wanted.length };
    }
  }
  return null;
}

function linesCounted(text: string): number {
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** What a read took in: the passage, where it came from and the run citing it. */
export interface ReadTaken {
  readonly source: Source;
  readonly passage: string;
  readonly record: PerformedRunRecord;
}

function digestSet(read: string | Uint8Array): { sha256: string } {
  return { sha256: hexOfRecordId(rawId(typeof read === "string" ? new TextEncoder().encode(read) : read)) };
}

/** The item a read edge names: the passage's own digest, as `sha256sum` prints it. */
export function passageItem(passage: string): RecordId {
  return rawId(new TextEncoder().encode(passage));
}

/** A citation the kernel performed: the source as read, what of it was kept as the output, and,
 * for a URL, when it was fetched; a file's read is deterministic. */
function citationRun(
  source: Source,
  output: string,
  digest: { sha256: string },
  fetched?: PerformedRunRecord,
): PerformedRunRecord {
  const uri = source.kind === "file" ? `./${source.path}` : source.url;
  const timing =
    fetched === undefined
      ? {}
      : {
          ...(fetched.observation.startedAt === undefined ? {} : { startedAt: fetched.observation.startedAt }),
          ...(fetched.observation.finishedAt === undefined ? {} : { finishedAt: fetched.observation.finishedAt }),
        };
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "citation",
    performer: RUNNER_PERFORMER,
    determinism: fetched === undefined ? "deterministic" : "nondeterministic",
    recipe: {
      command: ["READ", sourceText(source)],
      workingDirectory: ".",
      environment: {},
      declared: [],
      substrates: [{ uri }],
      isolation: "none",
    },
    observation: {
      resolved: [{ uri, digest }],
      isolationHeld: "none",
      binaries: [],
      bindings: [],
      output,
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      ...timing,
      reads: [],
      cost: {},
    },
  };
}

/** The real path of a file in the folder, refused where it leads out, into the workspace or under a
 * private path. */
async function fileInFolder(
  top: string,
  privatePaths: readonly string[],
  source: Source & { kind: "file" },
): Promise<string> {
  const found = await pathInFolder(top, privatePaths, source.path);
  if ("problem" in found) {
    throw refusedSource(sourceText(source), found.problem);
  }
  if (!found.file) {
    throw refusedSource(sourceText(source), "it is not a regular file");
  }
  return found.real;
}

/** What a selection finds in a source's bytes: the passage, or why it finds none and, for a quote,
 * the words most like it that the source reads now. */
interface Found {
  readonly passage: string;
  readonly context?: { readonly before: string; readonly after: string };
}
type Selected = Found | { readonly missing: string; readonly nearest: string | null; readonly text?: string };

function resolvedPointer(document: unknown, pointer: string): { value: unknown } | null {
  let at: unknown = document;
  for (const raw of pointer.split("/").slice(1)) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      Array.isArray(at)
        ? /^(0|[1-9]\d*)$/.test(key) && Number(key) < at.length
        : typeof at === "object" && at !== null && Object.hasOwn(at, key)
    ) {
      at = (at as Record<string, unknown>)[key];
    } else {
      return null;
    }
  }
  return { value: at };
}

function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The passage a source's selection names in its bytes, as `cite` keeps it and `status` reads it.
 */
async function selectPassage(spec: string, source: Source, bytes: Uint8Array): Promise<Selected> {
  if (source.quote !== undefined) {
    const rendered = await renderedText(spec, bytes);
    if (rendered === null) {
      throw refusedSource(spec, "it is neither UTF-8 text, an HTML page nor a PDF, so no quote can be found in it");
    }
    const text = normalizedText(rendered.text);
    const found = findQuote(text, source.quote);
    if (found !== null) {
      return { passage: found.passage, context: contextOf(text, found.passage) };
    }
    const words = [source.quote.start, source.quote.end].filter((term) => term !== undefined).join(" ");
    return {
      missing: `the ${rendered.form === "text" ? "text" : `${rendered.form}'s text`} does not read the quoted words`,
      nearest: nearestPassage(text, words),
      text,
    };
  }
  const text = utf8(bytes);
  if (text === null) {
    throw refusedSource(
      spec,
      "it is not UTF-8 text; a PDF or any page is cited by the words it reads, as #:~:text=<words>",
    );
  }
  if (source.pointer !== undefined) {
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch {
      throw refusedSource(spec, "a JSON pointer names a value in JSON, and this is not JSON");
    }
    const found = resolvedPointer(document, source.pointer);
    return found === null
      ? { missing: `no value stands at ${source.pointer}`, nearest: null }
      : { passage: new TextDecoder().decode(canonicalBytes(found.value)) };
  }
  const passage = selectLines(text, source.lines);
  return passage === null
    ? { missing: `it has ${linesCounted(text)} lines, fewer than the range names`, nearest: null }
    : { passage };
}

async function passageOf(spec: string, source: Source, bytes: Uint8Array): Promise<Found> {
  const selected = await selectPassage(spec, source, bytes);
  if ("missing" in selected) {
    throw refusedSource(
      spec,
      selected.nearest === null
        ? selected.missing
        : `${selected.missing}; the nearest it reads is "${selected.nearest}"`,
    );
  }
  const { passage } = selected;
  if (new TextEncoder().encode(passage).byteLength > READ_LIMIT_BYTES) {
    throw refusedSource(
      spec,
      `the passage is over ${READ_LIMIT_BYTES / 1024} KiB; cite the lines or the words the sentence rests on, as path#L<first>-L<last> or #:~:text=<words>`,
    );
  }
  const credential = credentialIn(passage);
  if (credential !== null) {
    throw refusedSource(
      spec,
      `the passage carries ${credential.kind} at character ${credential.at}, and a record is never rewritten; cite lines around it`,
    );
  }
  return selected;
}

/** What a citation keeps as its output: the passage, and for a quote the words around it, so a
 * later read can say what stands there instead. */
function keptOutput(selected: Found): string {
  return selected.context === undefined
    ? selected.passage
    : new TextDecoder().decode(canonicalBytes({ ...selected.context, passage: selected.passage }));
}

/** A URL's body as served with 200, or why none was. */
async function fetchedBody(
  opened: Workspace,
  url: string,
): Promise<{ readonly body: Uint8Array; readonly record: PerformedRunRecord } | { readonly failed: string }> {
  const fetched = await performFetch({ locator: url, headers: [], names: [] }, {}, opened.fetchStore, {
    now: opened.now,
  }).catch((error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }));
  if ("failed" in fetched) {
    return fetched;
  }
  const { exitCode, output } = fetched.record.observation;
  if (exitCode !== 200 || fetched.body === undefined) {
    return {
      failed:
        exitCode === -1
          ? `no answer came: ${String(output)}`
          : `it answered HTTP ${exitCode}, and only a page that answered 200 is cited`,
    };
  }
  return { body: fetched.body, record: fetched.record };
}

/** Reads a source as the kernel cites it: a file's lines from the folder, or a URL's body. */
export async function readSource(
  opened: Workspace,
  top: string,
  privatePaths: readonly string[],
  source: Source,
): Promise<ReadTaken> {
  const spec = sourceText(source);
  if (source.kind === "file") {
    const real = await fileInFolder(top, privatePaths, source);
    const bytes = await readFile(real);
    const selected = await passageOf(spec, source, bytes);
    const digest = digestSet(source.quote === undefined ? selected.passage : bytes);
    return { source, passage: selected.passage, record: citationRun(source, keptOutput(selected), digest) };
  }
  const fetched = await fetchedBody(opened, source.url);
  if ("failed" in fetched) {
    throw refusedSource(spec, fetched.failed);
  }
  const selected = await passageOf(spec, source, fetched.body);
  return source.quote === undefined && source.pointer === undefined
    ? { source, passage: selected.passage, record: fetched.record }
    : {
        source,
        passage: selected.passage,
        record: citationRun(source, keptOutput(selected), digestSet(fetched.body), fetched.record),
      };
}

/** A source's whole text as a reader sees it, normalized as a quote is matched against it. */
export async function readerText(
  opened: Workspace,
  top: string,
  privatePaths: readonly string[],
  source: Source,
): Promise<string> {
  const spec = sourceText(source);
  let bytes: Uint8Array;
  if (source.kind === "file") {
    bytes = await readFile(await fileInFolder(top, privatePaths, source));
  } else {
    const fetched = await fetchedBody(opened, source.url);
    if ("failed" in fetched) {
      throw refusedSource(spec, fetched.failed);
    }
    bytes = fetched.body;
  }
  const rendered = await renderedText(spec, bytes);
  if (rendered === null) {
    throw refusedSource(spec, "it is neither UTF-8 text, an HTML page nor a PDF, so no quote can be found in it");
  }
  return normalizedText(rendered.text);
}

/** Refuses a sentence that names no scalar a pointer read, since a value the sentence does not
 * state is one the citation cannot have checked. */
export function refuseUnnamedValue(statement: string, taken: ReadTaken): void {
  if (taken.source.pointer === undefined) {
    return;
  }
  const value: unknown = JSON.parse(taken.passage);
  if (typeof value === "object" && value !== null) {
    return;
  }
  const spelled = String(value);
  if (!statement.includes(spelled)) {
    throw refusedSource(
      sourceText(taken.source),
      `it holds ${taken.passage} there, which the sentence does not name; a value read by pointer is cited by a sentence that states it`,
    );
  }
}

function parserOf(source: Source): string {
  return source.quote !== undefined ? QUOTE_PARSER : source.pointer !== undefined ? POINTER_PARSER : LINES_PARSER;
}

/** The condition naming what a read claim was read from, one spelling per source. */
export function readCondition(taken: readonly ReadTaken[]): string {
  return new TextDecoder().decode(canonicalBytes({ sources: taken.map(({ source }) => sourceText(source)) }));
}

/** The edge from a read claim to the run that read its passage. */
export function readEdge(run: RecordId, taken: ReadTaken): EvidenceEdge {
  return {
    run,
    selector: {
      module: MUSAI_CORE.module,
      parser: parserOf(taken.source),
      version: SELECTOR_VERSION,
      key: sourceText(taken.source),
    },
    item: passageItem(taken.passage),
  };
}

/** Whether a check claim is backed by what was read rather than by a command or a rule. */
export function isReadClaim(record: { readonly conditions: Readonly<Record<string, unknown>> }): boolean {
  return typeof record.conditions[READ_CONDITION] === "string";
}

/** A read claim's sources as its condition names them. */
export function readSourcesOf(record: { readonly conditions: Readonly<Record<string, unknown>> }): readonly string[] {
  const held = record.conditions[READ_CONDITION];
  return typeof held === "string" ? (JSON.parse(held) as { sources: string[] }).sources : [];
}

/** The edges a read claim carries, one per source. */
export function readEdgesOf(record: Pick<ClaimRecord, "evidence">): readonly EvidenceEdge[] {
  return record.evidence.filter(
    ({ selector }) => selector.module === MUSAI_CORE.module && READ_PARSERS.has(selector.parser),
  );
}

/** One source of a read claim that moved, or was not read again, as `status` names it. */
export interface ReadMove {
  readonly subject: string;
  readonly cause: "moved" | "unmeasured";
  readonly cited: string;
  readonly now: string | null;
}

/** Whether what a read claim was read from still reads as it did. */
export interface ReadFreshness {
  /** Why it reads stale, where a passage changed or its source is gone. */
  readonly moved: string | null;
  /** Why it was not measured, where a source was not read again. */
  readonly unmeasured: string | null;
  readonly moves: readonly ReadMove[];
}

/** The passage a read edge's run took in, as it was read. */
function passageRead(opened: Workspace, edge: EvidenceEdge): string | null {
  const output = (opened.read(edge.run) as PerformedRunRecord).observation.output;
  return typeof output === "string" ? output : null;
}

/** What a quote's source reads where the passage stood, by the words kept around it, else the
 * words most like it. */
function readsInstead(
  opened: Workspace,
  edge: EvidenceEdge,
  selected: { readonly nearest: string | null; readonly text?: string },
): string | null {
  const kept = passageRead(opened, edge);
  if (kept !== null && selected.text !== undefined && kept.startsWith("{")) {
    const { before, after, passage } = JSON.parse(kept) as { before: string; after: string; passage: string };
    return rewordedPassage(selected.text, { before, after }, passage) ?? selected.nearest;
  }
  return selected.nearest;
}

/** Each source read again, a file always and a URL only where the caller fetches: a passage found
 * whole at other lines, or a quote found anywhere in the rendered text, still reads as read. */
export async function readFreshness(
  opened: Workspace,
  record: Pick<ClaimRecord, "conditions" | "evidence">,
  here: string | null,
  fetches: boolean,
): Promise<ReadFreshness> {
  const moves: ReadMove[] = [];
  const readsNow = new Map<string, string>();
  for (const edge of readEdgesOf(record)) {
    const key = edge.selector.key;
    const source = parseSource(key);
    const unmeasured = (why: string) => moves.push({ subject: key, cause: "unmeasured", cited: why, now: null });
    let bytes: Uint8Array | null;
    if (source.kind === "file") {
      if (here === null) {
        unmeasured(edge.item);
        continue;
      }
      bytes = await readFile(join(here, source.path)).catch(() => null);
    } else {
      if (!fetches) {
        unmeasured(edge.item);
        continue;
      }
      const fetched = await fetchedBody(opened, source.url);
      if ("failed" in fetched) {
        unmeasured(edge.item);
        continue;
      }
      bytes = fetched.body;
    }
    const selected = bytes === null ? null : await selectPassage(key, source, bytes).catch(() => null);
    const passage = selected !== null && "passage" in selected ? selected.passage : null;
    if (passage !== null && passageItem(passage) === edge.item) {
      continue;
    }
    if (source.quote === undefined && source.pointer === undefined && bytes !== null) {
      const read = passageRead(opened, edge);
      const text = utf8(bytes);
      if (text !== null && read !== null && locateLines(text, read) !== null) {
        continue;
      }
    }
    const nearest =
      passage ?? (selected !== null && "missing" in selected ? readsInstead(opened, edge, selected) : null);
    if (nearest !== null && source.lines === undefined) {
      readsNow.set(key, nearest);
    }
    moves.push({ subject: key, cause: "moved", cited: edge.item, now: passage === null ? null : passageItem(passage) });
  }
  const moved = moves
    .filter(({ cause }) => cause === "moved")
    .map(({ subject }) => (readsNow.has(subject) ? `${subject} (it reads "${readsNow.get(subject)}")` : subject));
  const unread = moves.filter(({ cause }) => cause === "unmeasured").map(({ subject }) => subject);
  return {
    moved:
      moved.length === 0
        ? null
        : `what it was read from changed since it was read: ${moved.join(", ")}; read it again, and cite again only if the sentence still follows`,
    unmeasured:
      unread.length === 0
        ? null
        : `not read again here: ${unread.join(", ")}${here === null ? ", in a folder this call does not stand in" : "; status fetches a URL again"}`,
    moves,
  };
}
