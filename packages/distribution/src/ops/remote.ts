import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { type OperationContext, type OperationDescriptor, storageOf } from "@musai/api-core";
import { exitCodeForClass, versionString } from "@musai/records";
import { machineId, type RefExchange } from "@musai/store";

export interface RemoteInput {
  readonly url: string;
}

export interface RemoteOutput {
  readonly url: string;
  readonly refs: readonly RefExchange[];
}

const REF_EXCHANGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ref", "status", "tip"],
  properties: {
    ref: { type: "string" },
    status: { enum: ["new", "moved", "current", "refused"] },
    tip: { type: "string" },
  },
};

const REMOTE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["url"],
  properties: { url: { type: "string", minLength: 1, description: "a git URL, or a path to a repository" } },
};

const REMOTE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["url", "refs"],
  properties: { url: { type: "string" }, refs: { type: "array", items: REF_EXCHANGE_SCHEMA } },
};

/** A path that names a directory here is read against the caller's directory, since git runs
 * inside the store, where a relative path would point elsewhere. */
async function remoteOf(url: string): Promise<string> {
  const held = await stat(url).catch(() => null);
  return held?.isDirectory() === true ? resolve(url) : url;
}

function renderExchange(output: RemoteOutput, verb: string): string {
  if (output.refs.length === 0) {
    return `no writer's ref to ${verb} with ${output.url}`;
  }
  return output.refs.map(({ ref, status, tip }) => `${status} ${ref} ${tip}`).join("\n");
}

/** A refused ref asks a person: a writer's ref only moves forward, so something rewrote it. */
function exchangeExitCode(output: RemoteOutput): number {
  return output.refs.some(({ status }) => status === "refused") ? exitCodeForClass("workspace") : 0;
}

async function exchange(
  input: RemoteInput,
  context: OperationContext,
  move: "fetchOthers" | "pushOwn",
): Promise<RemoteOutput> {
  const storage = storageOf(context);
  const url = await remoteOf(input.url);
  const machine = await machineId(storage.localDir);
  const plan = context.mode === "plan";
  const refs =
    move === "fetchOthers"
      ? await storage.fetchOthers(url, machine, plan, context.now)
      : await storage.pushOwn(url, machine, plan);
  return { url, refs: [...refs].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)) };
}

// Grouped by outcome: a ref's name holds a machine id, which orders nothing a reader needs.
const STATUS_ORDER = ["refused", "new", "moved", "current"];

/** `remote.fetch@1`: every ref a remote holds of a writer on another machine, by its own name. */
export const remoteFetch: OperationDescriptor<RemoteInput, RemoteOutput> = {
  id: "remote.fetch",
  version: versionString("1"),
  input: REMOTE_INPUT_SCHEMA,
  output: REMOTE_OUTPUT_SCHEMA,
  effect: "write",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "tool-unavailable"],
  documentation:
    "Fetches the ref of every scope a remote holds for each writer on another machine, never this machine's own and never forced, after taking the remote's blobs into this workspace's, so no record arrives without the blob it cites; a ref the remote rewound is refused and named.",
  cli: {
    verb: "fetch",
    group: "remote",
    positional: ["url"],
    flags: [],
    describe: "fetch every other writer's records from a remote",
  },
  renderText: (output) => renderExchange(output, "fetch"),
  exitCode: exchangeExitCode,
  handler: (input, context) => exchange(input, context, "fetchOthers"),
};

/** `remote.push@1`: every ref of a writer on this machine, pushed under its own name. */
export const remotePush: OperationDescriptor<RemoteInput, RemoteOutput> = {
  id: "remote.push",
  version: versionString("1"),
  input: REMOTE_INPUT_SCHEMA,
  output: REMOTE_OUTPUT_SCHEMA,
  effect: "irreversible",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "tool-unavailable"],
  documentation:
    "Pushes this workspace's blobs and the ref of every scope each writer on this machine holds to a remote, never another machine's and never forced; a ref the remote holds past this one is refused and named.",
  cli: {
    verb: "push",
    group: "remote",
    positional: ["url"],
    flags: [],
    describe: "push this machine's records to a remote",
  },
  renderText: (output) => renderExchange(output, "push"),
  exitCode: exchangeExitCode,
  handler: (input, context) => exchange(input, context, "pushOwn"),
};
