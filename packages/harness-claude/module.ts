interface EnvelopeRequest {
  readonly protocol: number;
  readonly contribution: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
}

interface ContributionEntry {
  readonly kind: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
  readonly output: unknown;
  readonly documentation: string;
}

type Entry = Record<string, unknown>;

interface Block {
  readonly type?: unknown;
  readonly text?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly input?: unknown;
  readonly tool_use_id?: unknown;
  readonly is_error?: unknown;
  readonly content?: unknown;
}

interface ToolResult {
  readonly isError: boolean;
  readonly text: string;
  readonly detail: unknown;
}

/** `exitCode` is null where the command did not run to an end in the foreground. */
interface SessionCommand {
  readonly command: string;
  readonly cwd: string | null;
  readonly exitCode: number | null;
}

interface SessionFile {
  readonly path: string;
  readonly content: string;
}

interface SessionCall {
  readonly tool: string;
  readonly input: unknown;
  readonly result: string | null;
}

interface Session {
  readonly harness: string;
  readonly version: string | null;
  readonly model: string | null;
  readonly brief: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly reply: string;
  readonly commands: readonly SessionCommand[];
  readonly files: readonly SessionFile[];
  readonly calls: readonly SessionCall[];
}

const MODULE_NAME = "musai.harness-claude";

const TRANSCRIPT_ID = MODULE_NAME + "/transcript";

const HARNESS = "claude-code";

/** Claude Code writes a refused or failing Bash call's result as an error naming the exit code. */
const EXIT_CODE = /^(?:Error: )?Exit code (\d+)/;

const NULLABLE_STRING = { type: ["string", "null"] };

const SESSION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["harness", "version", "model", "brief", "startedAt", "finishedAt", "reply", "commands", "files", "calls"],
  properties: {
    harness: { type: "string" },
    version: NULLABLE_STRING,
    model: NULLABLE_STRING,
    brief: { type: "string" },
    startedAt: { type: "string" },
    finishedAt: { type: "string" },
    reply: { type: "string" },
    commands: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["command", "cwd", "exitCode"],
        properties: { command: { type: "string" }, cwd: NULLABLE_STRING, exitCode: { type: ["integer", "null"] } },
      },
    },
    files: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["path", "content"],
        properties: { path: { type: "string" }, content: { type: "string" } },
      },
    },
    calls: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tool", "input", "result"],
        properties: { tool: { type: "string" }, input: {}, result: NULLABLE_STRING },
      },
    },
  },
};

const CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "parser",
    id: TRANSCRIPT_ID,
    version: "1",
    input: {
      type: "object",
      additionalProperties: false,
      required: ["transcript"],
      properties: { transcript: { type: "string" } },
    },
    output: {
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          required: ["session"],
          properties: { session: { anyOf: [SESSION_SCHEMA, { type: "null" }] } },
        },
        {
          type: "object",
          additionalProperties: false,
          required: ["refusal"],
          properties: { refusal: { type: "string", minLength: 1 } },
        },
      ],
    },
    documentation:
      "reads a Claude Code session transcript's last turn: the person's message, the commands, files and MCP calls the turn made, and the closing reply",
  },
];

function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function entriesOf(jsonl: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of jsonl.split("\n")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (isObject(parsed)) {
        entries.push(parsed);
      }
    } catch {
      // A torn or blank line is not an entry.
    }
  }
  return entries;
}

function messageOf(entry: Entry): Record<string, unknown> | null {
  const message = entry["message"];
  return isObject(message) ? message : null;
}

function blocksOf(entry: Entry): Block[] {
  const content = messageOf(entry)?.["content"];
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return Array.isArray(content) ? content.filter((block): block is Block => isObject(block)) : [];
}

function isConversationEntry(entry: Entry): boolean {
  return (entry["type"] === "user" || entry["type"] === "assistant") && messageOf(entry) !== null;
}

/** A tool's result arrives as a user entry, and an injected one is marked meta. */
function isPersonsMessage(entry: Entry): boolean {
  return (
    entry["type"] === "user" &&
    entry["isMeta"] !== true &&
    !blocksOf(entry).some((block) => block.type === "tool_result")
  );
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((block) => isObject(block) && block["type"] === "text" && typeof block["text"] === "string")
    .map((block) => (block as Record<string, string>)["text"])
    .join("\n");
}

function resultsOf(turn: readonly Entry[]): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>();
  for (const entry of turn) {
    if (entry["type"] !== "user") {
      continue;
    }
    for (const block of blocksOf(entry)) {
      if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
        results.set(block.tool_use_id, {
          isError: block.is_error === true,
          text: textOf(block.content),
          detail: entry["toolUseResult"],
        });
      }
    }
  }
  return results;
}

function exitCodeOf(input: Record<string, unknown>, result: ToolResult | undefined): number | null {
  if (input["run_in_background"] === true || result === undefined) {
    return null;
  }
  if (!result.isError) {
    return 0;
  }
  const match = EXIT_CODE.exec(result.text);
  return match === null ? null : Number(match[1]);
}

/** Claude Code keeps a read file's text apart from the numbered lines the model was shown. */
function fileContentOf(result: ToolResult): string {
  const file = isObject(result.detail) ? result.detail["file"] : undefined;
  return isObject(file) && typeof file["content"] === "string" ? file["content"] : result.text;
}

function sessionOf(all: readonly Entry[]): Session | null {
  const start = all.findLastIndex(isPersonsMessage);
  const opening = all[start];
  if (opening === undefined || typeof opening["timestamp"] !== "string") {
    return null;
  }
  const turn = all.slice(start + 1);
  const results = resultsOf(turn);
  const commands: SessionCommand[] = [];
  const files: SessionFile[] = [];
  const calls: SessionCall[] = [];
  let model: string | null = null;
  let finishedAt = opening["timestamp"];
  let closing: string[] = [];
  for (const entry of turn) {
    if (typeof entry["timestamp"] === "string") {
      finishedAt = entry["timestamp"];
    }
    if (entry["type"] !== "assistant") {
      continue;
    }
    model = stringOr(messageOf(entry)?.["model"]) ?? model;
    for (const block of blocksOf(entry)) {
      if (block.type === "text" && typeof block.text === "string") {
        closing.push(block.text);
        continue;
      }
      if (block.type !== "tool_use") {
        continue;
      }
      closing = [];
      const input = isObject(block.input) ? block.input : {};
      const result = typeof block.id === "string" ? results.get(block.id) : undefined;
      if (block.name === "Bash" && typeof input["command"] === "string") {
        commands.push({ command: input["command"], cwd: stringOr(entry["cwd"]), exitCode: exitCodeOf(input, result) });
      } else if (block.name === "Read" && typeof input["file_path"] === "string") {
        if (result !== undefined && !result.isError) {
          files.push({ path: input["file_path"], content: fileContentOf(result) });
        }
      } else if (typeof block.name === "string" && block.name.startsWith("mcp__")) {
        calls.push({
          tool: block.name,
          input: block.input ?? null,
          result: result === undefined || result.isError ? null : result.text,
        });
      }
    }
  }
  return {
    harness: HARNESS,
    version: stringOr(opening["version"]),
    model,
    brief: textOf(messageOf(opening)?.["content"]),
    startedAt: opening["timestamp"],
    finishedAt,
    reply: closing.join("\n"),
    commands,
    files,
    calls,
  };
}

/** A transcript in another harness's shape is a refusal the caller names, never an empty turn. */
function parseTranscript(input: { readonly transcript: string }): Uint8Array {
  const entries = entriesOf(input.transcript);
  if (!entries.some(isConversationEntry)) {
    return respond({
      refusal: "the transcript is not Claude Code's: none of its lines is a user or assistant entry carrying a message",
    });
  }
  return respond({ session: sessionOf(entries.filter((entry) => entry["isSidechain"] !== true)) });
}

export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond(CONTRIBUTIONS);
  }
  if (request.contribution === "parser" && request.id === TRANSCRIPT_ID) {
    return parseTranscript(request.input as { readonly transcript: string });
  }
  return respondError(
    "unknown-contribution",
    { id: request.id, contribution: request.contribution },
    request.id + " names a contribution this module does not answer",
  );
}
