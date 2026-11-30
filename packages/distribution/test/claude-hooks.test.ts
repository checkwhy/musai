import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { claudeHooksCheck, hookSettingsFile, installClaudeHooks } from "../src/claude-hooks.js";

let home: string;
let folder: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "musai-hooks-home-"));
  folder = await mkdtemp(join(tmpdir(), "musai-hooks-folder-"));
  vi.stubEnv("HOME", home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
  await rm(folder, { recursive: true, force: true });
});

async function settingsFile(path: string, settings: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(settings));
}

describe("musai's Claude Code hooks", () => {
  test("are added to the folder's local settings beside what they held, once", async () => {
    await settingsFile(hookSettingsFile(folder), { permissions: { allow: ["Bash(ls)"] } });

    expect(await installClaudeHooks(folder)).toStrictEqual({
      file: hookSettingsFile(folder),
      added: ["SessionStart", "PostToolUse", "UserPromptSubmit", "Stop"],
    });
    expect(await installClaudeHooks(folder)).toStrictEqual({ file: hookSettingsFile(folder), added: [] });

    const written = JSON.parse(await readFile(hookSettingsFile(folder), "utf8"));
    expect(written.permissions).toStrictEqual({ allow: ["Bash(ls)"] });
    expect(written.hooks.PostToolUse).toHaveLength(1);
    expect(written.hooks.PostToolUse[0].matcher).toBe("Bash|Edit|Write|MultiEdit|NotebookEdit");
    expect(written.hooks.PostToolUse[0].hooks[0].command).toContain("lab hook post-tool --input - --json");
    expect(written.hooks.Stop[0].hooks[0].command).toContain(JSON.stringify(process.execPath));
    expect(written.hooks.SessionStart[0].hooks[0].command).toContain("lab hook session-start --input - --json");
  });

  test("are named missing where nothing runs them, and stand once added", async () => {
    const missing = await claudeHooksCheck(folder);
    expect(missing).toMatchObject({ name: "claude-code-hooks", ok: false });
    expect(missing.detail).toContain("on SessionStart or PostToolUse or UserPromptSubmit or Stop");
    expect(missing.detail).toContain("`musai init --hooks`");

    await installClaudeHooks(folder);

    expect(await claudeHooksCheck(folder)).toMatchObject({ ok: true });
  });

  test("a hook the user's or the project's settings already run is not added again", async () => {
    await settingsFile(join(home, ".claude", "settings.json"), {
      hooks: {
        Stop: [{ matcher: "*", hooks: [{ type: "command", command: "musai lab hook stop --input - --json" }] }],
      },
    });

    expect((await installClaudeHooks(folder)).added).toStrictEqual(["SessionStart", "PostToolUse", "UserPromptSubmit"]);
  });

  test("an enabled musai plugin runs them all", async () => {
    await settingsFile(join(folder, ".claude", "settings.json"), { enabledPlugins: { "musai@checkwhy": true } });

    expect(await claudeHooksCheck(folder)).toMatchObject({ ok: true });
    expect((await installClaudeHooks(folder)).added).toStrictEqual([]);
  });

  test("a settings file that is no JSON object is refused by name, and left as it was", async () => {
    await settingsFile(hookSettingsFile(folder), ["not", "settings"]);

    await expect(installClaudeHooks(folder)).rejects.toMatchObject({ reason: "invalid-input" });
    expect(await readFile(hookSettingsFile(folder), "utf8")).toBe('["not","settings"]');
  });
});
