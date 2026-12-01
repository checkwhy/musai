import { readFile } from "node:fs/promises";
import { type OperationDescriptor, OperationError, storageOf } from "@musai/api-core";
import { versionString } from "@musai/records";
import { type ReadText, readerHere, readText, STANCES } from "../reader.js";
import { branchesAt } from "../said-check.js";
import { sentencesFromConfig } from "../sentences.js";

export interface ClaimReadInput {
  readonly file?: string;
  readonly text?: string;
  /** A file holding what the text answers: the prompt a reply answers, the issue a PR fixes. */
  readonly request?: string;
  readonly reader?: "model" | "regex";
}

export type ClaimReadOutput = ReadText;

/** Where no workspace stands, the stock kinds and reader read the text. */
const NO_CONFIG = { commit: "none", values: {} };

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** The text a verb is handed, as a file or as itself. */
export async function textOf(input: { readonly file?: string; readonly text?: string }, verb: string): Promise<string> {
  if ((input.file === undefined) === (input.text === undefined)) {
    throw refused(`refusing to ${verb}: hand the text as one of --file or --text`, input.file ?? "text");
  }
  return input.file === undefined ? input.text! : fileText(input.file, verb);
}

export async function fileText(path: string, verb: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw refused(
      `refusing to ${verb} ${path}: it could not be read (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`,
      path,
    );
  }
}

const POINTED = {
  type: "object",
  additionalProperties: false,
  required: ["locus", "predicate", "stance", "args", "statement", "sentence"],
  properties: {
    locus: { type: "string" },
    predicate: { type: "string" },
    stance: { enum: [...STANCES] },
    args: { type: "object", additionalProperties: { type: "string" } },
    statement: { type: "string" },
    sentence: { type: "string" },
  },
} as const;

function renderReadText(output: ClaimReadOutput): string {
  const lines = output.claims.map(
    ({ stance, statement, locus }) =>
      `${stance === "asserted" ? "·" : "○"} ${stance} · ${statement} · ${JSON.stringify(locus)}`,
  );
  const refusedLines = output.refused.map(
    ({ predicate, locus, why }) => `? ${predicate} · ${JSON.stringify(locus)} thrown away: ${why}`,
  );
  const fell = output.fellBack === undefined ? [] : [`read by the kinds' patterns: ${output.fellBack}`];
  const tally = `${output.claims.length} ${output.claims.length === 1 ? "claim" : "claims"}, read by the ${output.reader} reader`;
  return [...lines, ...refusedLines, ...fell, tally].join("\n");
}

/** `claim.read@1`: the claims a text makes, pointed at by the reader and printed by the kernel. */
export const claimRead: OperationDescriptor<ClaimReadInput, ClaimReadOutput> = {
  id: "claim.read",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      file: {
        type: "string",
        minLength: 1,
        description: "a file holding the text: a reply, a pull request body, a note",
      },
      text: { type: "string", minLength: 1, description: "the text itself, where it is in no file" },
      request: {
        type: "string",
        minLength: 1,
        description: "a file holding what the text answers, read and never pointed into",
      },
      reader: {
        enum: ["model", "regex"],
        description: "regex reads with the kinds' patterns alone and runs no model; model asks the configured reader",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["reader", "claims", "refused"],
    properties: {
      reader: { enum: ["model", "regex"] },
      fellBack: { type: "string" },
      claims: { type: "array", items: POINTED },
      refused: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["locus", "predicate", "why"],
          properties: { locus: { type: "string" }, predicate: { type: "string" }, why: { type: "string" } },
        },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  reasons: ["invalid-input"],
  documentation:
    "For a text whose claims a program will judge: a reply, a pull request body, a note. Lists every claim it makes, each a predicate of the kinds this workspace checks (merged, pushed, pull, ci and any a project declares) or tests, outside (checkable, no kind for it) or opinion, with its stance (asserted, denied, hedged, quoted, planned), its arguments and the exact words that make it. A model points at the words and picks arguments that stand in the text or among the repository's branches; the statement is printed from them, never written by the model. Where no model answers, the kinds' patterns read it and the answer says why. Runs nothing it reads, and in plan mode asks no model.",
  paths: ["file", "request"],
  cli: {
    verb: "read",
    positional: [],
    flags: ["file", "text", "request", "reader"],
    describe: "list the claims a text makes, as a model points at them: read --file PR.md --json",
  },
  renderText: renderReadText,
  exitCode: () => 0,
  async handler(input, context) {
    const text = await textOf(input, "read");
    const request = input.request === undefined ? undefined : await fileText(input.request, "read the request in");
    const config = await storageOf(context)
      .config()
      .catch(() => NO_CONFIG);
    return readText(text, {
      kinds: sentencesFromConfig(config),
      reader: readerHere(config, context.mode === "plan" ? "regex" : input.reader),
      closed: await branchesAt(context.checkout ?? context.workspace),
      ...(request === undefined ? {} : { request }),
    });
  },
};
