import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { timestamp } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { verb } from "./installed-verb.js";

const LANDED = `world vell
predicate feels
predicate comes
moment s1
@s1
  "the brewer".comes = "not yet"
  marit.feels = "in a fury" ; because "the brewer".comes = "not yet"
  "old tam" learns "the brewer".comes = "not yet" ; from marit
`;

const NEXT = `world vell
moment s2 after s1
@s2
  marit.feels = calm
`;

describe("a world's records printed back as canon", () => {
  let key: TestKey;
  let workspace: string;
  let context: OperationContext;

  beforeAll(async () => {
    key = await generateTestKey("author");
    workspace = await mkdtemp(join(tmpdir(), "musai-world-printed-"));
    context = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-28T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath, modules: ["musai.world"] }, context);
    await writeFile(join(workspace, "landed.canon"), LANDED);
    await writeFile(join(workspace, "next.canon"), NEXT);
    await verb(context, "musai.world/declare", { world: "vell", sources: ["landed.canon"] });
  }, 240_000);

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  });

  test("reads a cause and a learning back whose subject a space splits", async () => {
    const built = (await verb(context, "musai.world/build", { world: "vell", sources: ["next.canon"] })) as {
      text: string;
    };
    expect(built.text).not.toContain("refused");
    const { text } = (await verb(context, "musai.world/ask", {
      world: "vell",
      question: '?k believes "the brewer".comes = ?v at story-time: s1',
    })) as { text: string };
    expect(text).toContain("k = old tam, v = not yet");
  }, 120_000);
});
