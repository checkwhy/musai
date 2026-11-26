import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SETUP = fileURLToPath(new URL("../../world-module/author/setup.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../../world-module/author/hook.mjs", import.meta.url));
const SETUP_TIMEOUT = 240_000;

describe("a world folder set up for a Claude Code session to build with musai", () => {
  let folder: string;
  let world: string;
  let env: NodeJS.ProcessEnv;

  const setup = () =>
    execa(process.execPath, [SETUP, world, "--world", "harbour", "--no-build"], { env, extendEnv: false });
  const hookOn = (event: object) =>
    execa(process.execPath, [HOOK], {
      env: { ...env, CLAUDE_PROJECT_DIR: world },
      extendEnv: false,
      input: JSON.stringify(event),
    });
  const hook = (file: string) =>
    hookOn({ hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: join(world, file) } });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "musai-author-test-"));
    world = join(folder, "harbour");
    const { MUSAI_WORKSPACE: _workspace, ...rest } = process.env;
    env = rest;
    await setup();
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  test("names the world and the exact musai command in the folder's CLAUDE.md", async () => {
    const claude = await readFile(join(world, "CLAUDE.md"), "utf8");
    expect(claude).toContain("pass `--world harbour` to every `musai.world` verb");
    expect(claude).toContain("packages/distribution/dist/bin/cli.js");
    expect(await readFile(join(world, ".claude", "skills", "musai-world", "SKILL.md"), "utf8")).toContain(
      "name: musai-world",
    );
  });

  test(
    "builds the world after an edit to a proposal and hands the findings back as the edit's context",
    async () => {
      await writeFile(
        join(world, "proposed", "01-tide.md"),
        "# The tide\n\n```canon\npredicate in moves\nmoment dawn\n@dawn\n  mara.In = Docks\n```\n",
      );
      const answered = JSON.parse(String((await hook("proposed/01-tide.md")).stdout)) as {
        readonly hookSpecificOutput: { readonly hookEventName: string; readonly additionalContext: string };
      };
      expect(answered.hookSpecificOutput.hookEventName).toBe("PostToolUse");
      expect(answered.hookSpecificOutput.additionalContext).toContain(
        "proposed/01-tide.md:7: [type/undeclared-predicate] predicate In is declared by no vocabulary in scope; did you mean in?",
      );
    },
    SETUP_TIMEOUT,
  );

  test(
    "builds a proposal on the proposals numbered before it, as they will land",
    async () => {
      await writeFile(
        join(world, "proposed", "02-noon.md"),
        "# Noon\n\n```canon\nmoment noon after dawn\n@noon\n  mara.in = Chapel\n```\n",
      );
      const answered = JSON.parse(String((await hook("proposed/02-noon.md")).stdout)) as {
        readonly hookSpecificOutput: { readonly additionalContext: string };
      };
      const context = answered.hookSpecificOutput.additionalContext;
      expect(context).toContain("--sources proposed/01-tide.md --sources proposed/02-noon.md");
      expect(context).not.toContain("proposed/02-noon.md:4");
    },
    SETUP_TIMEOUT,
  );

  test("stays silent after an edit to anything but canon and proposals", async () => {
    expect(String((await hook("notes/questions.md")).stdout)).toBe("");
  });

  test(
    "brings the folder to the build it runs at a session's start once that build has moved",
    async () => {
      const configPath = join(world, ".claude", "musai-world.json");
      const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
      await writeFile(configPath, JSON.stringify({ ...config, build: "an earlier build" }));
      const answered = JSON.parse(String((await hookOn({ hook_event_name: "SessionStart" })).stdout)) as {
        readonly hookSpecificOutput: { readonly hookEventName: string; readonly additionalContext: string };
      };
      expect(answered.hookSpecificOutput.hookEventName).toBe("SessionStart");
      expect(answered.hookSpecificOutput.additionalContext).toContain("musai here was brought to the build in");
      expect((JSON.parse(await readFile(configPath, "utf8")) as { build: string }).build).toBe(config.build);
    },
    SETUP_TIMEOUT,
  );

  test(
    "keeps the author's CLAUDE.md and canon when run again without the world's name, and its hooks in settings once",
    async () => {
      await writeFile(join(world, "CLAUDE.md"), "# mine\n");
      await execa(process.execPath, [SETUP, world, "--no-build"], { env, extendEnv: false });
      expect(await readFile(join(world, "CLAUDE.md"), "utf8")).toBe("# mine\n");
      const settings = JSON.parse(await readFile(join(world, ".claude", "settings.json"), "utf8")) as {
        readonly hooks: { readonly PostToolUse: readonly unknown[]; readonly SessionStart: readonly unknown[] };
      };
      expect(settings.hooks.PostToolUse).toHaveLength(1);
      expect(settings.hooks.SessionStart).toHaveLength(1);
      expect(
        (JSON.parse(await readFile(join(world, ".claude", "musai-world.json"), "utf8")) as { world: string }).world,
      ).toBe("harbour");
    },
    SETUP_TIMEOUT,
  );
});
