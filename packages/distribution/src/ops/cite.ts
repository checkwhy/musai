import { isDeepStrictEqual } from "node:util";
import {
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  privatePathsAt,
  repositoryOf,
  SALT_INPUT_SCHEMA,
  saltAsked,
  type Workspace,
} from "@musai/api-core";
import {
  type ClaimRecord,
  CURRENT_SCHEMA_VERSIONS,
  exitCodeForLabel,
  type RecordId,
  slotFor,
  standingIn,
  versionString,
} from "@musai/records";
import {
  parseSource,
  passageItem,
  READ_CONDITION,
  type ReadTaken,
  readCondition,
  readEdge,
  readSource,
  refuseUnnamedValue,
  sourceText,
} from "../cite.js";
import { labelledClaim } from "../claim.js";
import { CHECK_CLAIM_TYPE, shortIdOf } from "../claim-ref.js";
import { refuseRetiringAnothers } from "../retiring.js";
import { assertedHere, judgedBy, SentenceClaimedError } from "./check.js";

export interface ClaimCiteInput {
  readonly statement: string;
  /** Each source the sentence was read from: `path#L10-L20`, a bare path, a URL, a text fragment
   * `#:~:text=<words>` or a JSON pointer `#/<key>`. */
  readonly from: readonly string[];
  readonly salt?: boolean;
  readonly replace?: boolean;
}

/** One source as read: its one spelling, the passage's digest and how many lines it holds. */
export interface CitedSource {
  readonly source: string;
  readonly digest: string;
  readonly lines: number;
}

export interface ClaimCiteOutput {
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  readonly statement: string;
  readonly slot: string;
  readonly claim: string;
  readonly short: string;
  readonly sources: readonly CitedSource[];
  readonly detail?: string;
}

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** The claim at the sentence's slot while it carries these sources and passages; a successor once
 * either moved. */
async function readClaimFor(
  opened: Workspace,
  repository: string,
  input: ClaimCiteInput,
  taken: readonly ReadTaken[],
  principalName: string | undefined,
): Promise<{ readonly slot: string; readonly id: RecordId }> {
  const declaration = opened.claimTypes.get(CHECK_CLAIM_TYPE);
  if (declaration === undefined) {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [CHECK_CLAIM_TYPE],
      detail: `refusing to cite: no installed module declares ${CHECK_CLAIM_TYPE}; this workspace's musai.core predates it`,
    });
  }
  const conditions = standingIn({ statement: input.statement, [READ_CONDITION]: readCondition(taken) }, repository);
  const slot = slotFor(declaration, conditions);
  const runIds = (await opened.put(taken.map(({ record }) => ({ kind: "run" as const, value: record })))) as RecordId[];
  const evidence = taken.map((read, at) => readEdge(runIds[at]!, read));
  const existing = opened.index.claimAtSlot(slot);
  const fork = opened.index.forkAtSlot(slot);
  if (
    fork.length === 0 &&
    existing?.record.kind === "claim" &&
    isDeepStrictEqual(existing.record.conditions, conditions) &&
    isDeepStrictEqual(existing.record.evidence, evidence) &&
    (input.salt !== true || existing.record.salt !== undefined)
  ) {
    return { slot, id: existing.id };
  }
  if (existing?.record.kind === "claim" && input.replace !== true) {
    const before = judgedBy(existing.record.conditions);
    const after = judgedBy(conditions);
    if (fork.length > 0 || before.key.startsWith('["read"') === false) {
      throw new SentenceClaimedError(
        slot,
        `refusing to cite ${JSON.stringify(input.statement)}: it is checked by ${before.text}, and a run outranks a read; pass --replace to back it by ${after.text} from now on`,
      );
    }
  }
  const supersedes = opened.index.contributorsAtSlot(slot).map(({ id }) => id);
  await refuseRetiringAnothers(opened, supersedes, principalName);
  const record: ClaimRecord = {
    kind: "claim",
    supersedes,
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CHECK_CLAIM_TYPE,
    about: [repository],
    slot,
    conditions,
    canonical: { statement: input.statement },
    rendering: input.statement,
    evidence,
    exclusiveGroup: null,
  };
  const [id] = await opened.put([{ kind: "claim", value: record, ...saltAsked(input.salt) }]);
  return { slot, id: id as RecordId };
}

function renderCiteText(output: ClaimCiteOutput): string {
  const reason = output.reason === null ? "" : ` — ${output.reason}`;
  return [
    `${output.label}${reason}: ${output.statement} · ${output.short}`,
    ...output.sources.map(
      ({ source, digest, lines }) => `  read from ${source} (${lines === 1 ? "1 line" : `${lines} lines`}, ${digest})`,
    ),
    ...(output.detail === undefined ? [] : [output.detail]),
    "A read backs the sentence by the asserter's word, below any run: it reads stale the moment those bytes change, and `musai check` with a command outranks it.",
  ].join("\n");
}

/** `claim.cite`: a sentence backed by the passages it was read from, with no command run. */
export const claimCite: OperationDescriptor<ClaimCiteInput, ClaimCiteOutput> = {
  id: "claim.cite",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["statement", "from"],
    properties: {
      statement: {
        type: "string",
        minLength: 1,
        description: "the sentence the passages back, such as the parser rejects a trailing comma",
      },
      from: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          'each source the sentence was read from: a file here with its lines, as "src/parse.ts#L40-L52" or "src/parse.ts:40-52", a whole file by its path, or an http or https URL, whole or with #L<first>-L<last>; for a web page, a PDF or any document, the words it reads as a text fragment, "https://nodejs.org/api/sqlite.html#:~:text=Stability%3A%201.2" (start,end for a span, prefix- and -suffix to tell repeats apart); for JSON, a value by pointer, "https://registry.npmjs.org/canonicalize#/dist-tags/latest"',
      },
      salt: SALT_INPUT_SCHEMA,
      replace: {
        type: "boolean",
        description: "let a sentence already backed otherwise be backed by these reads from now on",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["label", "reason", "statement", "slot", "claim", "short", "sources"],
    properties: {
      label: { enum: ["holds", "fails", "open"] },
      reason: { type: ["string", "null"] },
      statement: { type: "string" },
      slot: { type: "string" },
      claim: { type: "string" },
      short: { type: "string" },
      sources: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["source", "digest", "lines"],
          properties: {
            source: { type: "string" },
            digest: { type: "string" },
            lines: { type: "integer", minimum: 0 },
          },
        },
      },
      detail: { type: "string" },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "workspace-incomplete", "head-moved", "not-authorised", "tool-unavailable"],
  documentation:
    "For a sentence you read rather than ran, where no command could show it: what a function does, what a document or a page says, a version a changelog names. Give the sentence and what it was read from: lines as path#L<first>-L<last>; for a web page, a PDF or a document, the words the sentence rests on as a text fragment #:~:text=<words>, which holds while the source still reads those words wherever they move and through any change around them; for JSON, a value by pointer #/<key>. The passage is read again here and kept, so the claim reads stale the moment it changes, naming what the source reads instead, and holds again only when someone reads it and cites again. A read never judges whether the passage backs the sentence: that is the asserter's word, recorded as theirs, and ranks below any run, so prefer check_run wherever a command can show the sentence. Returns the claim's short id for claim_status and claim_why, and each source with the digest of what was read.",
  statements: ["statement"],
  cli: {
    verb: "check",
    positional: ["statement"],
    flags: ["from", "salt", "replace"],
    selectedBy: ["from"],
    describe:
      'claim a sentence on the lines it was read from, running nothing: check "the parser rejects a trailing comma" --from src/parse.ts#L40-L52',
  },
  renderText: renderCiteText,
  exitCode: (output) => exitCodeForLabel(output.label),
  async handler(input, context) {
    if (input.from.length === 0) {
      throw refused(
        "refusing to cite: name what the sentence was read from with --from, such as src/parse.ts#L40-L52 or a URL",
        input.statement,
      );
    }
    const opened = await openWorkspace(context);
    const { top, subject: repository } = await repositoryOf(opened, "refusing to cite");
    const privatePaths = await privatePathsAt(opened, repository);
    const sources = [...new Map(input.from.map((spec) => [sourceText(parseSource(spec)), parseSource(spec)])).values()];
    const taken: ReadTaken[] = [];
    for (const source of sources) {
      const read = await readSource(opened, top, privatePaths, source);
      refuseUnnamedValue(input.statement, read);
      taken.push(read);
    }
    const { slot, id } = await readClaimFor(opened, repository, input, taken, context.principalName);
    if (context.via !== undefined) {
      await assertedHere(opened, context, id);
    }
    // Performed, so a page that answers otherwise on each fetch reads stale the moment it is cited.
    const { status, detail } = await labelledClaim(await openWorkspace(context), slot, "perform");
    return {
      label: status.label,
      reason: status.label === "open" ? status.reason : null,
      statement: input.statement,
      slot,
      claim: id,
      short: shortIdOf(slot),
      sources: taken.map(({ source, passage }) => ({
        source: sourceText(source),
        digest: passageItem(passage),
        lines: passage === "" ? 0 : passage.split("\n").length,
      })),
      ...(detail === undefined ? {} : { detail }),
    };
  },
};
