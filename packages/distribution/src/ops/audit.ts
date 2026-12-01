import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  privatePathsAt,
  repositoryOf,
  storageOf,
  type Workspace,
} from "@musai/api-core";
import {
  ANCHOR_LABEL_WIDTH,
  exitCodeForLabel,
  hexOfRecordId,
  type NextCall,
  parseReceiptsSection,
  parseSentenceBindings,
  type RecordId,
  repositoryNamedBy,
  sentenceChecks,
  splitReceiptsSection,
  versionString,
} from "@musai/records";
import { commandLine } from "@musai/run";
import { writeReceiptsSection } from "../anchor/markdown.js";
import { rememberBoundNote } from "../bound-notes.js";
import { isReadClaim, readSourcesOf } from "../cite.js";
import { labelledClaim } from "../claim.js";
import { CHECK_CLAIM_TYPE, claimSlotNamed, namesHere, shortIdOf } from "../claim-ref.js";
import { type DraftSentence, draftSentences, labelsIn, withoutReferences } from "../draft.js";
import { citationsOf, draftSources, fallsWithout, readCitations, readCitedSources } from "../draft-citations.js";
import { normalisedSentence } from "../near-claims.js";
import { CLAIM_STATUS_OPERATION } from "../operation-ids.js";
import { checkableOf, OPINION, readerHere, readText } from "../reader.js";
import { boundByDefault, branchesAt, isPrivateFile, refLookup, verdictOf } from "../said-check.js";
import { sentencesFromConfig } from "../sentences.js";
import { markOf } from "../text.js";
import { fileText, textOf } from "./read.js";

/** What the model proposes: a sentence of the draft and the claim it rests on, or `null` where the
 * sentence asserts something no claim backs yet. */
export interface ProposedPair {
  readonly sentence: string;
  readonly claim: string | null;
}

export interface DraftAuditInput {
  /** A file holding the draft: a pull request body, an issue, a memory file. */
  readonly file?: string;
  /** The draft itself, where it is in no file. */
  readonly text?: string;
  readonly pairs?: readonly ProposedPair[];
  /** Footnote each sentence a holding claim backs, binding it to its sentence as written. */
  readonly bind?: boolean;
  /** Hold every sentence to a claim, so one with none leaves the draft open. */
  readonly every?: boolean;
  /** Who reads the sentences no claim backs for what they claim: the configured model, the kinds'
   * patterns, or nobody. */
  readonly reader?: "model" | "regex" | "none";
  /** A file holding what the draft answers, which the reader reads and never points into. */
  readonly request?: string;
}

export type AuditState = "holds" | "stale" | "fails" | "open" | "unchecked" | "unbacked" | "opinion" | "no claim";

export interface AuditedSentence {
  readonly sentence: string;
  readonly line: number;
  readonly state: AuditState;
  /** How the claim was found: the draft's own footnote, the caller's pair, or the claim's sentence
   * standing in the draft's. */
  readonly via?: "footnote" | "pair" | "match" | "citation" | "read";
  /** How the sentence says what the reader found in it: as true, or as not true. */
  readonly stance?: "asserted" | "denied" | "hedged";
  /** The sources the draft's own footnotes and links name for the sentence. */
  readonly sources?: readonly string[];
  readonly claim?: string;
  /** The claim's own sentence, which the draft's may word otherwise. */
  readonly statement?: string;
  readonly backedBy?: "run" | "read";
  readonly reason?: string;
  readonly next?: readonly NextCall[];
}

/** A pair the draft could not place, and why. */
export interface UnplacedPair {
  readonly sentence: string;
  readonly claim: string | null;
  readonly why: string;
}

/** A source the draft cites, and every sentence that falls without it. */
export interface CitedSource {
  readonly source: string;
  /** Set where the source could not be read, so nothing resting on it was checked. */
  readonly unread?: string;
  readonly falls: readonly { readonly sentence: string; readonly line: number }[];
}

export interface DraftAuditOutput {
  readonly label: "holds" | "fails" | "open";
  readonly sentences: readonly AuditedSentence[];
  /** The sources the draft's own citations name, most load-bearing first. */
  readonly sources: readonly CitedSource[];
  readonly counts: Readonly<Record<AuditState, number>>;
  readonly unplaced: readonly UnplacedPair[];
  /** Set where every sentence was held to a claim. */
  readonly every?: true;
  /** The draft with its footnotes and receipts section written, where `bind` asked for them. */
  readonly bound?: string;
}

const STATES: readonly AuditState[] = [
  "holds",
  "stale",
  "fails",
  "open",
  "unchecked",
  "unbacked",
  "opinion",
  "no claim",
];

/** How short a claim's sentence may be and still be found inside a longer one of a draft's. */
const MATCHED_FLOOR = 12;

const STALE_REASONS: ReadonlySet<string> = new Set(["stale", "expired", "unmeasured"]);

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** A claim found for a sentence, by its slot. */
interface Found {
  readonly slot: string;
  readonly via: "footnote" | "pair" | "match";
  /** Set where the draft's footnote names a record its slot no longer holds. */
  readonly replaced?: true;
  /** Set where the footnote's binding names another sentence than the one it stands on. */
  readonly unchecked?: true;
}

/** The slot a footnote's id resolves to, and whether that slot holds a later record. */
function footnoteSlot(opened: Workspace, id: RecordId): { readonly slot: string; readonly replaced: boolean } | null {
  const held = opened.index.recordById(id);
  if (held?.record.kind !== "claim") {
    return null;
  }
  const live = opened.index.claimAtSlot(held.record.slot);
  return live === undefined ? null : { slot: held.record.slot, replaced: live.id !== id };
}

function bothWays(left: string, right: string): boolean {
  return left.includes(right) || right.includes(left);
}

/** Each claim slot of the place the call stands in, with its sentence normalised. */
function claimSentences(opened: Workspace, names: readonly string[]): { slot: string; normal: string }[] {
  return opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE).flatMap((slot) => {
    const record = opened.index.claimAtSlot(slot)?.record;
    if (record?.kind !== "claim" || !names.includes(repositoryNamedBy(record.conditions) ?? "")) {
      return [];
    }
    return [{ slot, normal: normalisedSentence(String(record.conditions["statement"])) }];
  });
}

/** The calls that would back a sentence no claim backs. */
function backingCalls(sentence: string): NextCall[] {
  const statement = withoutReferences(sentence);
  return [
    { operation: "check.run", input: { statement } },
    { operation: "claim.cite", input: { statement } },
  ];
}

async function audited(
  opened: Workspace,
  sentence: DraftSentence,
  found: Found,
  draftInput: Pick<DraftAuditInput, "file">,
  answer: "recorded" | "perform" = "recorded",
): Promise<AuditedSentence> {
  const { status, indexed } = await labelledClaim(opened, found.slot, answer);
  const record = indexed.record as { conditions: Record<string, unknown> };
  const short = shortIdOf(found.slot);
  const read = isReadClaim(record);
  const statement = String(record.conditions["statement"]);
  const base = {
    sentence: sentence.text,
    line: sentence.line,
    via: found.via,
    claim: short,
    statement,
    backedBy: read ? ("read" as const) : ("run" as const),
  };
  const rebind: NextCall = {
    operation: "draft.audit",
    input: { ...(draftInput.file === undefined ? {} : { file: draftInput.file }), bind: true },
  };
  if (found.replaced) {
    return {
      ...base,
      state: "stale",
      reason: "its footnote names a record its claim has since replaced",
      next: [{ operation: CLAIM_STATUS_OPERATION, input: { claim: short } }, rebind],
    };
  }
  if (found.unchecked) {
    return {
      ...base,
      state: "unchecked",
      reason: "the sentence was reworded after its footnote was bound; bind again only if the claim still backs it",
      next: [rebind],
    };
  }
  if (status.label === "holds") {
    return { ...base, state: "holds" };
  }
  const retire: NextCall = { operation: "claim.drop", input: { claim: short } };
  if (status.label === "fails") {
    return { ...base, state: "fails", next: [{ operation: "claim.why", input: { claim: short } }, retire] };
  }
  const stale = STALE_REASONS.has(status.reason);
  const again: NextCall = read
    ? { operation: "claim.cite", input: { statement, from: readSourcesOf(record) } }
    : { operation: CLAIM_STATUS_OPERATION, input: { claim: short } };
  return { ...base, state: stale ? "stale" : "open", reason: status.reason, next: stale ? [again, retire] : [again] };
}

/** The claims each sentence's footnotes resolve to through the draft's receipts section, by the
 * sentence's position. */
function footnotesFound(opened: Workspace, draft: string, sentences: readonly DraftSentence[]): Map<number, Found[]> {
  const resolved = parseReceiptsSection(draft);
  const checks = sentenceChecks(draft);
  const found = new Map<number, Found[]>();
  sentences.forEach((sentence, at) => {
    for (const label of labelsIn(sentence.text)) {
      const id = resolved.get(label);
      const slot = id === undefined ? null : footnoteSlot(opened, id);
      if (slot !== null) {
        found.set(at, [
          ...(found.get(at) ?? []),
          {
            slot: slot.slot,
            via: "footnote",
            ...(slot.replaced ? { replaced: true as const } : {}),
            ...(checks.get(label)?.checked === true ? {} : { unchecked: true as const }),
          },
        ]);
      }
    }
  });
  return found;
}

/** Each footnoted sentence of a file that no longer reads as holding, as an audit reports it. */
export async function footnotedNotHolding(
  opened: Workspace,
  draft: string,
  file: string,
): Promise<readonly AuditedSentence[]> {
  const sentences = draftSentences(draft);
  const rows: AuditedSentence[] = [];
  for (const [at, found] of footnotesFound(opened, draft, sentences)) {
    for (const each of found) {
      const row = await audited(opened, sentences[at]!, each, { file });
      if (row.state !== "holds") {
        rows.push(row);
      }
    }
  }
  return rows;
}

/** How many words of a sentence name it in a list of what falls. */
const OPENING_WORDS = 8;

function openingWords(sentence: string): string {
  const words = withoutReferences(sentence).split(" ");
  return words.length <= OPENING_WORDS ? words.join(" ") : `${words.slice(0, OPENING_WORDS).join(" ")}…`;
}

function renderAuditText(output: DraftAuditOutput): string {
  const marks: Record<AuditState, string> = {
    holds: markOf("holds"),
    fails: markOf("fails"),
    stale: markOf("open"),
    open: markOf("open"),
    unchecked: "◇",
    unbacked: "△",
    opinion: "~",
    "no claim": "·",
  };
  const lines = output.sentences.map((row) => {
    const claim = row.claim === undefined ? "" : ` · ${row.claim}${row.backedBy === "read" ? " (read, not run)" : ""}`;
    const reason = row.reason === undefined ? "" : ` — ${row.reason}`;
    return `${marks[row.state]} ${row.state} · L${row.line} · ${JSON.stringify(row.sentence)}${claim}${reason}`;
  });
  const unplaced = output.unplaced.map(
    ({ sentence, claim, why }) => `? ${JSON.stringify(sentence)}${claim === null ? "" : ` → ${claim}`}: ${why}`,
  );
  const sources = output.sources.map(({ source, unread, falls }) => {
    const opening = falls.map(({ sentence, line }) => `  L${line} ${JSON.stringify(openingWords(sentence))}`);
    const head = `if ${source} goes, ${falls.length} sentence${falls.length === 1 ? " falls" : "s fall"}`;
    return [`${head}${unread === undefined ? "" : ` (unread: ${unread})`}:`, ...opening].join("\n");
  });
  const tally = STATES.filter((state) => output.counts[state] > 0)
    .map((state) => `${output.counts[state]} ${state}`)
    .join(", ");
  const unbacked =
    output.every === true && output.counts["no claim"] > 0
      ? [
          `${output.counts["no claim"]} ${output.counts["no claim"] === 1 ? "sentence has" : "sentences have"} no claim, so under --every the draft is open: back each with musai check "<sentence>" -- <command>, or musai check "<sentence>" --from <file>#L<first>-L<last> where no command shows it`,
        ]
      : [];
  return [...lines, ...unplaced, ...sources, tally === "" ? "no sentences" : tally, ...unbacked].join("\n");
}

/** `draft.audit`: each sentence of a draft beside the claim backing it, matched and reported, never
 * judged. */
export const draftAudit: OperationDescriptor<DraftAuditInput, DraftAuditOutput> = {
  id: "draft.audit",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      file: { type: "string", minLength: 1, description: "a file holding the draft, such as PR.md or a memory file" },
      text: { type: "string", minLength: 1, description: "the draft itself, where it is in no file" },
      reader: {
        enum: ["model", "regex", "none"],
        description:
          "who reads each sentence no claim backs for what it claims: the configured model (the default), the kinds' patterns alone, or nobody",
      },
      request: {
        type: "string",
        minLength: 1,
        description: "a file holding what the draft answers, such as the prompt a reply answers",
      },
      every: {
        type: "boolean",
        description:
          "hold every sentence to a claim, so one with none leaves the draft open: for an agent's report, where each sentence asserts something",
      },
      pairs: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sentence", "claim"],
          properties: {
            sentence: { type: "string", minLength: 1, description: "a sentence of the draft, as written there" },
            claim: {
              type: ["string", "null"],
              description:
                "the claim backing it, by short id or exact sentence, or null where it asserts what no claim backs yet",
            },
          },
        },
        description:
          "each sentence of the draft that asserts something, with the claim you take to back it: musai places each in the draft and reports the claim's state, never whether it backs the sentence",
      },
      bind: {
        type: "boolean",
        description:
          "footnote each sentence a holding claim backs and write the receipts section binding it to its sentence as written, so a later audit or reader sees when it was reworded",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["label", "sentences", "sources", "counts", "unplaced"],
    properties: {
      label: { enum: ["holds", "fails", "open"] },
      every: { const: true },
      sentences: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sentence", "line", "state"],
          properties: {
            sentence: { type: "string" },
            line: { type: "integer", minimum: 1 },
            state: { enum: [...STATES] },
            via: { enum: ["footnote", "pair", "match", "citation", "read"] },
            stance: { enum: ["asserted", "denied", "hedged"] },
            sources: { type: "array", items: { type: "string" } },
            claim: { type: "string" },
            statement: { type: "string" },
            backedBy: { enum: ["run", "read"] },
            reason: { type: "string" },
            next: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["operation", "input"],
                properties: { operation: { type: "string" }, input: { type: "object" } },
              },
            },
          },
        },
      },
      sources: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["source", "falls"],
          properties: {
            source: { type: "string" },
            unread: { type: "string" },
            falls: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["sentence", "line"],
                properties: { sentence: { type: "string" }, line: { type: "integer", minimum: 1 } },
              },
            },
          },
        },
      },
      counts: {
        type: "object",
        additionalProperties: false,
        required: [...STATES],
        properties: Object.fromEntries(STATES.map((state) => [state, { type: "integer", minimum: 0 }])),
      },
      unplaced: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sentence", "claim", "why"],
          properties: {
            sentence: { type: "string" },
            claim: { type: ["string", "null"] },
            why: { type: "string" },
          },
        },
      },
      bound: { type: "string" },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "no-such-record"],
  documentation:
    "For a draft about to leave: a pull request body, an issue, a reply, a memory file. Hand the draft, as a file or as text, and pair each sentence that asserts something with the claim you take to back it, by short id or sentence, or with null where none does. musai places each pair in the draft and reports every sentence: holds, stale, fails, open, unchecked where a footnote's sentence was reworded, or no claim, each backed one naming its claim and whether a run or a read backs it, and each unbacked or no longer holding one with the call that would back or re-check it. A claim found for a sentence is answered as status answers it, run again where what it read moved. Every sentence no claim backs goes to the reader, which points at the claims it makes: each a kind can check is checked now as its own claim (holds, or fails where the text is contradicted), each nothing here checks reads unbacked, and a judgment reads opinion. Only a sentence that fails sets the exit code, unless every is set. It never judges whether a paired claim backs its sentence: that pairing is yours. A sentence holding a claim's exact sentence, or carrying a footnote to one, is matched without a pair. A draft citing its own sources, by footnotes whose definitions link them or by links in the sentence, is read against them: a sentence holds where every quotation it makes stands verbatim in a source it cites, fails where none does, naming the source that does read it or the nearest wording, and stays open where it paraphrases, since whether a source says what a sentence says is a reading; a footnote defined by other footnotes (Follows from [^a] and [^b]) rests on them, and each source is listed with every sentence that falls without it. With every, each sentence must have a claim, so an agent's report with one it never backed reads open. With bind, each sentence a holding claim backs is footnoted and bound to its words, so a later audit reads it unchecked once reworded.",
  paths: ["file", "request"],
  cli: {
    verb: "status",
    positional: [],
    flags: ["file", "text", "pairs", "bind", "every", "reader", "request"],
    selectedBy: ["file", "text"],
    describe:
      "report each sentence of a text as holds, fails, unbacked or opinion, reading its claims: status --file PR.md",
  },
  renderText: renderAuditText,
  exitCode: (output) =>
    output.label === "fails" || (output.every === true && output.label === "open") ? exitCodeForLabel("fails") : 0,
  async handler(input, context) {
    const draft = await textOf(input, "audit");
    const opened = await openWorkspace(context);
    const names = await namesHere(opened);
    const sentences = draftSentences(draft);
    const claimed = claimSentences(opened, names);
    const listed = new Set<number>();
    const paired = new Set<string>();
    const foundBy = new Map<number, Found[]>();
    const add = (at: number, found: Found) => {
      const held = foundBy.get(at) ?? [];
      if (!held.some(({ slot }) => slot === found.slot)) {
        foundBy.set(at, [...held, found]);
      }
    };
    for (const [at, found] of footnotesFound(opened, draft, sentences)) {
      for (const each of found) {
        add(at, each);
      }
    }
    const unplaced: UnplacedPair[] = [];
    const normals = sentences.map(({ text }) => normalisedSentence(withoutReferences(text)));
    for (const pair of input.pairs ?? []) {
      const wanted = normalisedSentence(pair.sentence);
      const at = normals.findIndex((normal) => wanted !== "" && bothWays(normal, wanted));
      if (at === -1) {
        unplaced.push({ ...pair, why: "no sentence of the draft holds it, or it holds none of the draft's" });
        continue;
      }
      listed.add(at);
      if (pair.claim === null) {
        continue;
      }
      let slot: string;
      try {
        slot = claimSlotNamed(opened.index, pair.claim, names);
      } catch (error) {
        unplaced.push({ ...pair, why: error instanceof Error ? error.message : String(error) });
        continue;
      }
      if (opened.index.claimAtSlot(slot) === undefined) {
        unplaced.push({ ...pair, why: `no claim here answers to ${JSON.stringify(pair.claim)}` });
        continue;
      }
      paired.add(`${at} ${slot}`);
      add(at, { slot, via: "pair" });
    }
    normals.forEach((normal, at) => {
      for (const { slot, normal: claim } of claimed) {
        if (normal === claim || (claim.length >= MATCHED_FLOOR && normal.includes(claim))) {
          add(at, { slot, via: "match" });
        }
      }
    });
    const cited = citationsOf(draft, sentences);
    let texts: Awaited<ReturnType<typeof readCitedSources>> = new Map();
    if (cited.size > 0) {
      const { top, subject } = await repositoryOf(opened, "refusing to audit the draft's citations");
      texts = await readCitedSources(
        opened,
        top,
        await privatePathsAt(opened, subject),
        input.file,
        draftSources(draft, cited),
      );
    }
    const everyUnbacked = input.pairs === undefined || input.every === true;
    const unread = sentences.flatMap((sentence, at) =>
      (foundBy.get(at) ?? []).length === 0 && !cited.has(at) && sentence.fenced !== true ? [at] : [],
    );
    const readRows = await readSentences(draft, sentences, unread, input, context);
    const rows: AuditedSentence[] = [];
    const bindable: { readonly at: number; readonly slot: string }[] = [];
    for (const [at, sentence] of sentences.entries()) {
      const found = foundBy.get(at) ?? [];
      const citations = cited.get(at);
      if (citations !== undefined) {
        const reading = readCitations(sentence.text, citations, texts);
        rows.push({
          sentence: sentence.text,
          line: sentence.line,
          state: reading.state,
          via: "citation",
          ...(citations.sources.length === 0 ? {} : { sources: citations.sources }),
          reason: reading.reason,
          ...(reading.next === undefined ? {} : { next: reading.next }),
        });
      }
      // A line of code that names no claim is no assertion, so it is left out unless listed.
      if (found.length === 0 && (citations !== undefined || (sentence.fenced === true && !listed.has(at)))) {
        continue;
      }
      const read = readRows.get(at);
      if (found.length === 0 && read !== undefined) {
        rows.push(...read);
        continue;
      }
      if (found.length === 0) {
        const named = everyUnbacked || listed.has(at);
        rows.push({
          sentence: sentence.text,
          line: sentence.line,
          state: "no claim",
          ...(named ? { next: backingCalls(sentence.text) } : {}),
        });
        continue;
      }
      for (const each of found) {
        const row = await audited(opened, sentence, each, input, context.mode === "plan" ? "recorded" : "perform");
        rows.push(row);
        // A reworded sentence is bound again only on the caller's pair, whose judgment it is.
        if (
          sentence.fenced !== true &&
          (row.state === "holds" || (row.state === "unchecked" && paired.has(`${at} ${each.slot}`)))
        ) {
          bindable.push({ at, slot: each.slot });
        }
      }
    }
    const counts = Object.fromEntries(STATES.map((state) => [state, 0])) as Record<AuditState, number>;
    for (const { state } of rows) {
      counts[state] += 1;
    }
    const unbackedListed =
      input.every === true
        ? counts["no claim"] + counts.unbacked > 0
        : rows.some(({ state, next }) => state === "no claim" && next !== undefined && input.pairs !== undefined);
    const label =
      counts.fails > 0
        ? "fails"
        : counts.stale + counts.open + counts.unchecked > 0 || unbackedListed || unplaced.length > 0
          ? "open"
          : "holds";
    const bound = input.bind === true ? boundDraft(opened, draft, sentences, bindable) : undefined;
    if (bound !== undefined && input.file !== undefined && bound !== draft) {
      await writeFile(input.file, bound);
      const repository = await opened.repository();
      if (repository !== null) {
        await rememberBoundNote(opened.localDir, resolve(input.file), repository.top);
      }
    }
    const sources = [...fallsWithout(draft, cited)]
      .map(([source, falls]) => {
        const read = texts.get(source);
        return {
          source,
          ...(read !== undefined && "failed" in read ? { unread: read.failed } : {}),
          falls: falls.map((at) => ({ sentence: sentences[at]!.text, line: sentences[at]!.line })),
        };
      })
      .sort((left, right) => right.falls.length - left.falls.length);
    return {
      label,
      sentences: rows,
      sources,
      counts,
      unplaced,
      ...(input.every === true ? { every: true as const } : {}),
      ...(bound === undefined ? {} : { bound }),
    };
  },
};

/** The draft with a footnote after each sentence a holding claim backs that carries none to it, and
 * its receipts section naming each claim and binding each footnote to its sentence as it stands. */
function boundDraft(
  opened: Workspace,
  draft: string,
  sentences: readonly DraftSentence[],
  bindable: readonly { readonly at: number; readonly slot: string }[],
): string {
  // The section is written whole, so every label it already resolves and binds is carried over.
  const labels = new Map<string, RecordId>(parseReceiptsSection(draft));
  const bindings = new Map(parseSentenceBindings(draft));
  const fresh = new Set<string>();
  const inserts: { readonly at: number; readonly label: string }[] = [];
  for (const { at, slot } of bindable) {
    const id = opened.index.claimAtSlot(slot)!.id as RecordId;
    const label = hexOfRecordId(id).slice(0, ANCHOR_LABEL_WIDTH);
    labels.set(label, id);
    fresh.add(label);
    const sentence = sentences[at]!;
    if (!labelsIn(sentence.text).includes(label)) {
      inserts.push({ at: sentence.end, label });
    }
  }
  let text = draft;
  for (const { at, label } of [...inserts].sort((a, b) => b.at - a.at)) {
    text = `${text.slice(0, at)}[^${label}]${text.slice(at)}`;
  }
  const checks = sentenceChecks(text);
  for (const label of fresh) {
    const check = checks.get(label);
    if (check !== undefined) {
      bindings.set(label, check.digest);
    }
  }
  return new TextDecoder().decode(writeReceiptsSection(new TextEncoder().encode(text), labels, bindings));
}

/** What the reader finds in the sentences no claim backs: each claim a kind checks, run as its own
 * claim; each it found with nothing to check it by, unbacked; each judgment, an opinion. */
async function readSentences(
  draft: string,
  sentences: readonly DraftSentence[],
  unread: readonly number[],
  input: DraftAuditInput,
  context: OperationContext,
): Promise<Map<number, AuditedSentence[]>> {
  const rows = new Map<number, AuditedSentence[]>();
  if (input.reader === "none" || unread.length === 0) {
    return rows;
  }
  const config = await storageOf(context).config();
  const kinds = sentencesFromConfig(config);
  const plainOf = (at: number) => withoutReferences(sentences[at]!.text);
  const where = context.checkout ?? context.workspace;
  const request = input.request === undefined ? undefined : await fileText(input.request, "read the request in");
  const privately =
    input.file !== undefined && (await isPrivateFile(await openWorkspace(context), resolve(where, input.file)));
  const read = await readText(withoutReferences(splitReceiptsSection(draft).body), {
    kinds,
    reader: readerHere(config, privately ? "regex" : input.reader),
    sentences: sentences.map((sentence) => withoutReferences(sentence.text)),
    closed: await branchesAt(where),
    ...(request === undefined ? {} : { request }),
  });
  const atOf = new Map(unread.map((at) => [plainOf(at), at]));
  const add = (sentence: string, row: Omit<AuditedSentence, "sentence" | "line">) => {
    const at = atOf.get(sentence.replace(/ \([\w-]+\)$/, "")) ?? atOf.get(sentence);
    if (at !== undefined) {
      rows.set(at, [...(rows.get(at) ?? []), { sentence: sentences[at]!.text, line: sentences[at]!.line, ...row }]);
    }
  };
  const claims = read.claims.filter(({ sentence }) => atOf.has(sentence));
  const { said, unbacked } = checkableOf(claims, kinds);
  const lookup = refLookup(where);
  const { localDir } = await openWorkspace(context);
  for (const inputs of new Set(said.flatMap(({ kind }) => kind.inputs ?? []))) {
    await boundByDefault([inputs], localDir);
  }
  for (const each of said) {
    const verdict = await verdictOf(each, lookup, context);
    const stance = { stance: each.stance, via: "read" as const };
    if ("unchecked" in verdict) {
      add(each.sentence, { ...stance, state: "unbacked", reason: `musai could not check it: ${verdict.unchecked}` });
      continue;
    }
    const by = `checked by \`${commandLine(verdict.by)}\``;
    add(each.sentence, {
      ...stance,
      state: verdict.label,
      claim: verdict.short,
      backedBy: "run",
      reason: verdict.label === "open" ? `${by}, which decided nothing: ${verdict.detail}` : by,
      ...(verdict.label === "holds" ? {} : { next: [{ operation: "claim.why", input: { claim: verdict.short } }] }),
    });
  }
  for (const claim of unbacked) {
    add(claim.sentence, {
      stance: claim.stance as "asserted" | "denied",
      via: "read",
      statement: claim.statement,
      state: "unbacked",
      reason: `it says ${claim.statement}, and nothing here checks it`,
      next: backingCalls(claim.sentence),
    });
  }
  for (const claim of claims) {
    if (claim.predicate === OPINION && (claim.stance === "asserted" || claim.stance === "hedged")) {
      add(claim.sentence, { stance: claim.stance, via: "read", state: "opinion" });
    }
  }
  return rows;
}
