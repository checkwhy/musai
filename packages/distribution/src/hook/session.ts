import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { actingPrincipal, invokeContribution, otherBuilds, type Workspace } from "@musai/api-core";
import {
  BRIEF_MEDIA_TYPE,
  CREW_MEDIA_TYPE,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  hexOfRecordId,
  isPlainObject,
  isTimestamp,
  isVersionString,
  MODEL_MEDIA_TYPE,
  namedSubject,
  type PerformedRunRecord,
  type RecordId,
  type RunRecipe,
  rawId,
  readEntryFor,
  type ShippedModule,
  type Timestamp,
  timestampFrom,
  versionString,
} from "@musai/records";
import { everyDistributionArtefact, installDistributionModule } from "../distribution.js";
import { inside } from "../paths.js";

/** A command the session ran; `exitCode` is null where it ran to no end in the foreground. */
export interface SessionCommand {
  readonly command: string;
  readonly cwd: string | null;
  readonly exitCode: number | null;
}

/** A session's last turn as a transcript parser reads it, in no harness's shape. */
export interface Session {
  readonly harness: string;
  readonly version: string | null;
  readonly model: string | null;
  readonly brief: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly reply: string;
  readonly commands: readonly SessionCommand[];
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly calls: readonly { readonly tool: string; readonly input: unknown; readonly result: string | null }[];
}

/** The harness module that read the session, which the session run names as its crew. */
export interface ParsedSession {
  readonly session: Session | null;
  readonly module: string;
  readonly moduleRecord: RecordId;
  readonly parser: string;
}

export type SessionReading = ParsedSession | { readonly refusal: string };

/** A parser answers for a harness when its id ends here, so a second harness is a second module. */
const TRANSCRIPT_PARSER = "/transcript";

const execFileAsync = promisify(execFile);

function isSession(value: unknown): value is Session {
  return (
    isPlainObject(value) &&
    typeof value["harness"] === "string" &&
    typeof value["brief"] === "string" &&
    typeof value["startedAt"] === "string" &&
    typeof value["reply"] === "string" &&
    Array.isArray(value["commands"]) &&
    Array.isArray(value["files"]) &&
    Array.isArray(value["calls"])
  );
}

/** A transcript spells its instants as its harness does; a record carries them in one form. */
function inRecordForm(session: Session | null): Session | null {
  if (session === null) {
    return null;
  }
  const { startedAt, finishedAt } = session;
  return {
    ...session,
    startedAt: timestampFrom(startedAt) ?? startedAt,
    finishedAt: typeof finishedAt === "string" ? (timestampFrom(finishedAt) ?? finishedAt) : finishedAt,
  };
}

function transcriptParsers(opened: Workspace) {
  return opened.index
    .contributionsOf("parser")
    .filter((contribution) => contribution.entry.id.endsWith(TRANSCRIPT_PARSER));
}

/** Installs the Claude Code harness where no transcript parser is, and this musai's build of each
 * module the workspace holds another build of, so a hook's workspace runs without `init`. */
export async function installShippedBuilds(
  opened: Workspace,
  shipped: readonly ShippedModule[],
  withHarness = true,
): Promise<boolean> {
  const stale = new Set(otherBuilds(opened.index, (id) => opened.read(id), shipped));
  const harness = withHarness && transcriptParsers(opened).length === 0;
  if (!harness && stale.size === 0) {
    return false;
  }
  const artefacts = Object.entries(await everyDistributionArtefact()).filter(
    ([key, module]) => stale.has(module.name) || (harness && key === "harness"),
  );
  for (const [, module] of artefacts) {
    await installDistributionModule(module, opened.store, opened.blobs, opened.index);
  }
  return true;
}

/** Each installed transcript parser is asked in id order; the first not to refuse answers. */
export async function readSession(opened: Workspace, transcript: string): Promise<SessionReading> {
  const parsers = transcriptParsers(opened);
  const refusals: string[] = [];
  for (const { moduleName, moduleRecord, entry } of parsers) {
    const response = await invokeContribution(opened, moduleName, entry, { transcript });
    const output = response.ok ? response.output : undefined;
    if (isPlainObject(output) && typeof output["refusal"] === "string") {
      refusals.push(`${entry.id}: ${output["refusal"]}`);
    } else if (isPlainObject(output) && (output["session"] === null || isSession(output["session"]))) {
      return { session: inRecordForm(output["session"]), module: moduleName, moduleRecord, parser: entry.id };
    } else {
      refusals.push(`${entry.id}: ${response.ok ? "it answered no session" : response.error.message}`);
    }
  }
  return { refusal: refusals.join("; ") };
}

function digestOf(bytes: Uint8Array): string {
  return hexOfRecordId(rawId(bytes));
}

const encoded = (text: string) => new TextEncoder().encode(text);

/** The brief by digest, the harness module as the crew, and the model by name. */
export function sessionRecipe(parsed: ParsedSession, session: Session): RunRecipe {
  return {
    command: ["ask", parsed.parser],
    workingDirectory: ".",
    environment: {},
    declared: [],
    substrates: [
      {
        name: "brief",
        mediaType: BRIEF_MEDIA_TYPE,
        digest: { sha256: digestOf(canonicalBytes({ brief: session.brief })) },
      },
      { name: "crew", mediaType: CREW_MEDIA_TYPE, digest: { sha256: hexOfRecordId(parsed.moduleRecord) } },
      { name: "model", mediaType: MODEL_MEDIA_TYPE, uri: `${session.harness}:model/${session.model ?? "unrecorded"}` },
    ],
    isolation: "none",
  };
}

type ReadingDraft = { readonly kind: "reading"; readonly value: Record<string, unknown> };

function reading(module: string, kind: string, args: unknown, value: unknown): ReadingDraft {
  return {
    kind: "reading",
    value: {
      kind: "reading",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.reading,
      subject: namedSubject(module, kind, args, "transcript"),
      value,
    },
  };
}

/** Whether git tracks the path, so its bytes are already the tree's; an untracked or ignored
 * file, or one where git cannot answer, may hold a secret and reaches no record. */
async function tracked(root: string, path: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["-C", root, "ls-files", "--error-unmatch", "--", path]);
    return true;
  } catch {
    return false;
  }
}

/** The file's bytes, where the session was shown all of them and they have not moved since. */
async function wholeFileRead(root: string, path: string, shown: string): Promise<Uint8Array | null> {
  try {
    const bytes = new Uint8Array(await readFile(join(root, path)));
    return new TextDecoder().decode(bytes) === shown ? bytes : null;
  } catch {
    return null;
  }
}

/** A musai tool's input names claims and records; another server's may carry anything. */
const MUSAI_TOOL = /^mcp__[^_].*__musai_/;

/** What the session read inside the root that a stranger can compare: a tracked file it was shown
 * whole, by its bytes; a check it ran to an exit; each musai tool it called, by the result. */
async function sessionReadings(
  parsed: ParsedSession,
  session: Session,
  root: string,
  isCheck: (command: string) => boolean,
): Promise<{ readonly drafts: ReadingDraft[]; readonly checks: MintedSession["checks"] }> {
  const drafts: ReadingDraft[] = [];
  const checks: MintedSession["checks"][number][] = [];
  for (const file of session.files) {
    const path = await inside(root, file.path);
    const bytes = path === null || !(await tracked(root, path)) ? null : await wholeFileRead(root, path, file.content);
    if (bytes !== null) {
      drafts.push(reading(parsed.module, "file", { path }, `sha256:${digestOf(bytes)}`));
    }
  }
  for (const { command, cwd, exitCode } of session.commands) {
    const directory = cwd === null ? null : await inside(root, cwd);
    if (directory !== null && exitCode !== null && isCheck(command)) {
      drafts.push(reading(parsed.module, "command", { command, directory }, exitCode));
      checks.push({ command, directory, exitCode });
    }
  }
  for (const { tool, input, result } of session.calls.filter((call) => MUSAI_TOOL.test(call.tool))) {
    const consumed = result === null ? null : `sha256:${digestOf(encoded(result))}`;
    drafts.push(reading(parsed.module, "call", { tool, input }, consumed));
  }
  return { drafts, checks };
}

/** The session run, and the checks its reads hold, which a verdict on it may stand on. */
export interface MintedSession {
  readonly run: RecordId;
  readonly checks: readonly { readonly command: string; readonly directory: string; readonly exitCode: number }[];
}

/** Mints the session as a foreign performer's testimony: its readings, then the run citing them. */
export async function mintSessionRun(
  opened: Workspace,
  parsed: ParsedSession,
  session: Session,
  root: string,
  principalName: string | undefined,
  isCheck: (command: string) => boolean,
): Promise<MintedSession> {
  const principal = (await actingPrincipal(opened, principalName ?? session.harness, undefined))!;
  const { drafts, checks } = await sessionReadings(parsed, session, root, isCheck);
  const readingIds = drafts.length === 0 ? [] : await opened.put(drafts);
  const startedAt = session.startedAt as Timestamp;
  const run: PerformedRunRecord = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "testimony",
    performer: {
      kind: "foreign",
      principal,
      tool: session.harness,
      version: isVersionString(session.version) ? session.version : versionString("unrecorded"),
    },
    determinism: "nondeterministic",
    supersedes: [],
    recipe: sessionRecipe(parsed, session),
    observation: {
      resolved: [],
      isolationHeld: "none",
      binaries: [],
      bindings: [],
      output: session.reply,
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt,
      finishedAt: isTimestamp(session.finishedAt) ? session.finishedAt : startedAt,
      reads: [...new Set(readingIds)].map((id) => readEntryFor(id)),
      cost: {},
    },
  };
  const [id] = await opened.put([{ kind: "run", value: run }]);
  return { run: id!, checks };
}
