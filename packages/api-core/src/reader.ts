import type { ContributionEntry } from "@musai/records";
import {
  contributedCli,
  contributedOperationDescriptor,
  type DraftAdmission,
  type DraftCitation,
} from "./contributed.js";
import { invokeAsking, verbRefusal } from "./contribution.js";
import { openWorkspace } from "./open-workspace.js";
import type { InstalledOperation, JsonSchema, OperationDescriptor } from "./registry.js";
import type { Workspace } from "./workspace.js";

/** What a reader answers: a sentence for a person and the data a program reads. */
export interface ReaderAnswer {
  readonly text: string;
  readonly data: unknown;
}

/** Runs a reader through its queries until it answers, refusing an answer that is no answer. */
export async function answerReader(
  opened: Workspace,
  moduleName: string,
  entry: ContributionEntry,
  args: Record<string, unknown>,
): Promise<ReaderAnswer> {
  const response = await invokeAsking(opened, moduleName, entry, args);
  if (!response.ok) {
    throw verbRefusal(entry.id, response.error);
  }
  const { text, data } = response.output as ReaderAnswer;
  return { text, data };
}

const READER_ANSWER_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["text", "data"],
  properties: { text: { type: "string" }, data: {} },
};

/** A module's reader as a verb: it reads the fold through its own queries and writes nothing. */
export function readerDescriptor(
  installed: InstalledOperation,
): OperationDescriptor<Record<string, unknown>, ReaderAnswer> {
  const { id, version, input, documentation } = installed.entry;
  return {
    id,
    version,
    input: input as JsonSchema,
    output: READER_ANSWER_SCHEMA,
    effect: "read",
    authority: null,
    plans: false,
    reasons: ["invalid-input", "invalid-output", "no-such-record", "over-budget"],
    documentation,
    cli: contributedCli(installed),
    renderText: (output) => output.text,
    exitCode: () => 0,
    async handler(readerInput, context) {
      const opened = await openWorkspace(context);
      return answerReader(opened, installed.moduleName, installed.entry, readerInput);
    },
  };
}

/** The descriptor an installed verb runs through, by the kind of contribution behind it. */
export function installedVerbDescriptor(
  installed: InstalledOperation,
  admitDrafts: DraftAdmission,
  citeDrafts?: DraftCitation,
): OperationDescriptor {
  return (
    installed.entry.kind === "reader"
      ? readerDescriptor(installed)
      : contributedOperationDescriptor(installed, admitDrafts, citeDrafts)
  ) as OperationDescriptor;
}
