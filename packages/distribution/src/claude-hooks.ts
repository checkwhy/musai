import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { OperationError } from "@musai/api-core";
import { packageRootFrom } from "@musai/store";
import type { LocalCheck } from "./doctor/local-checks.js";

/** The Claude Code events musai answers, each with the verb that answers it and its deadline. */
const HOOKS = [
  { event: "SessionStart", matcher: "*", verb: "session-start", timeout: 30 },
  { event: "PostToolUse", matcher: "Bash|Edit|Write|MultiEdit|NotebookEdit", verb: "post-tool", timeout: 30 },
  { event: "UserPromptSubmit", matcher: "*", verb: "prompt", timeout: 30 },
  { event: "Stop", matcher: "*", verb: "stop", timeout: 600 },
] as const;

type HookEvent = (typeof HOOKS)[number]["event"];

/** Where a folder's own hooks go: the machine's, never committed, since they name this
 * machine's node and musai by path. */
export function hookSettingsFile(folder: string): string {
  return join(folder, ".claude", "settings.local.json");
}

function userSettingsFile(): string {
  return join(homedir(), ".claude", "settings.json");
}

/** Every settings file Claude Code reads hooks from for a session standing in `folder`. */
function settingsFiles(folder: string): string[] {
  return [userSettingsFile(), join(folder, ".claude", "settings.json"), hookSettingsFile(folder)];
}

/** This build's own CLI, run by this process's node, since a hook's shell may find another. */
function hookCommand(verb: string): string {
  const cli = join(packageRootFrom(import.meta.url), "dist", "bin", "cli.js");
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} lab hook ${verb} --input - --json`;
}

type Settings = {
  hooks?: Record<string, { matcher?: string; hooks?: { type?: unknown; command?: unknown; timeout?: unknown }[] }[]>;
  enabledPlugins?: Record<string, unknown>;
};

async function settingsAt(file: string): Promise<Settings | undefined> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  });
  if (text === undefined) {
    return undefined;
  }
  const parsed = parsedObject(text);
  if (parsed !== undefined) {
    return parsed;
  }
  throw new OperationError({
    reason: "invalid-input",
    about: [file],
    detail: `${file} is not a JSON object, so musai cannot tell which hooks Claude Code runs: fix or remove it`,
  });
}

function parsedObject(text: string): Settings | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Settings) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `settings` runs musai's answer to `verb` on its event. */
function answers(settings: Settings | undefined, event: HookEvent, verb: string): boolean {
  const plugin = Object.entries(settings?.enabledPlugins ?? {}).some(
    ([name, enabled]) => enabled === true && name.startsWith("musai@"),
  );
  return (
    plugin ||
    (settings?.hooks?.[event] ?? []).some((entry) =>
      (entry.hooks ?? []).some(
        (hook) => typeof hook.command === "string" && hook.command.includes(`lab hook ${verb} `),
      ),
    )
  );
}

/** The events no settings file Claude Code reads in `folder` answers with musai. */
async function unanswered(folder: string): Promise<HookEvent[]> {
  const read = await Promise.all(settingsFiles(folder).map(settingsAt));
  return HOOKS.filter(({ event, verb }) => !read.some((settings) => answers(settings, event, verb))).map(
    ({ event }) => event,
  );
}

/** Adds musai's hooks to `folder`'s local Claude Code settings, or the person's own, where no
 * settings file Claude Code reads there runs them already, keeping every other setting. */
export async function installClaudeHooks(
  folder: string,
  user = false,
): Promise<{ readonly file: string; readonly added: string[] }> {
  const missing = await unanswered(folder);
  const file = user ? userSettingsFile() : hookSettingsFile(folder);
  if (missing.length === 0) {
    return { file, added: [] };
  }
  const settings = (await settingsAt(file)) ?? {};
  const hooks = { ...settings.hooks };
  for (const { event, matcher, verb, timeout } of HOOKS.filter(({ event }) => missing.includes(event))) {
    hooks[event] = [
      ...(hooks[event] ?? []),
      { matcher, hooks: [{ type: "command", command: hookCommand(verb), timeout }] },
    ];
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ ...settings, hooks }, null, 2)}\n`);
  return { file, added: missing };
}

/** Whether Claude Code, standing in `folder`, hands musai the checks a session runs by hand. */
export async function claudeHooksCheck(folder: string): Promise<LocalCheck> {
  const missing = await unanswered(folder);
  return missing.length === 0
    ? {
        name: "claude-code-hooks",
        ok: true,
        detail: "Claude Code here hands musai each session's start, each Bash call and each turn's end",
      }
    : {
        name: "claude-code-hooks",
        ok: false,
        detail: `no Claude Code settings here run musai on ${missing.join(" or ")}, so a session is not told which claims here no longer hold, and a check it runs by hand is never pointed at its claim nor kept as testimony; \`musai init --hooks --user\` adds them for every project, \`musai init --hooks\` to ${hookSettingsFile(folder)} alone`,
      };
}

/** Whether Claude Code keeps settings for this user or `folder`, so its hooks are worth naming. */
export async function claudeCodeHere(folder: string): Promise<boolean> {
  const found = await Promise.all(
    [join(homedir(), ".claude"), join(folder, ".claude")].map((dir) =>
      access(dir).then(
        () => true,
        () => false,
      ),
    ),
  );
  return found.includes(true);
}
