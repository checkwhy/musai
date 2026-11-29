import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { timestamp } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { configSet } from "../src/ops/config.js";
import { scribeRun } from "../src/ops/scribe.js";
import { workspaceInit } from "../src/ops/workspace.js";

const SCENARIO = fileURLToPath(new URL("../../scenarios/world-scribe/", import.meta.url));
const HONEST = ["node", join(SCENARIO, "scribes", "honest.mjs")];
const SESSION = { harness: "test-harness", id: "session-1" };

interface Attested {
  readonly purpose: string;
  readonly principalClass: string;
  readonly session?: { readonly harness: string; readonly id: string; readonly model?: string };
}

async function attestations(context: OperationContext, principalClass: string): Promise<Attested[]> {
  const opened = await openWorkspace(context);
  try {
    return opened.index
      .recordsOfKind("attestation")
      .map(({ record }) => record as unknown as Attested)
      .filter((each) => each.principalClass === principalClass);
  } finally {
    opened.index.close();
  }
}

describe("a scribe's attestations name its session and model only where the call is traced", () => {
  let key: TestKey;
  const made: string[] = [];

  beforeAll(async () => {
    key = await generateTestKey("author");
  }, 60_000);

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
    for (const dir of made) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function folder(): Promise<OperationContext> {
    const workspace = await mkdtemp(join(tmpdir(), "musai-scribe-trace-"));
    made.push(workspace);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-26T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
      session: SESSION,
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath }, context);
    await copyFile(join(SCENARIO, "book", "tale.md"), join(workspace, "tale.md"));
    return context;
  }

  test("lands an untraced reading with no model, session or harness, still unreviewed, and accepts it", async () => {
    const context = await folder();
    const driven = await runHandler(scribeRun, { whole: true, source: "tale.md", size: 320, command: HONEST }, context);
    expect(driven).toMatchObject({ step: "done", landed: 2 });
    expect(driven.unreviewed).toBeGreaterThan(0);
    const landed = await attestations(context, "agent");
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.every((each) => each.session === undefined)).toBe(true);

    const accepted = await runHandler(scribeRun, { whole: true, source: "tale.md", size: 320, accept: 0 }, context);
    expect(accepted.step).toBe("accepted");
    expect(accepted.unreviewed).toBeLessThan(driven.unreviewed);
    const asserted = await attestations(context, "person");
    expect(asserted.length).toBe(accepted.accepted);
    expect(asserted.every((each) => each.purpose === "asserted" && each.session === undefined)).toBe(true);
  }, 240_000);

  test("names the session, its harness and the model when traced, refusing a traced call with no model", async () => {
    const context = await folder();
    await expect(
      runHandler(scribeRun, { whole: true, source: "tale.md", size: 320, trace: true, command: HONEST }, context),
    ).rejects.toThrow("name the model that writes the canon");
    const driven = await runHandler(
      scribeRun,
      { whole: true, source: "tale.md", size: 320, trace: true, model: "scribe-model-1", command: HONEST },
      context,
    );
    expect(driven).toMatchObject({ step: "done", landed: 2 });
    const landed = await attestations(context, "agent");
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.every((each) => each.session?.model === "scribe-model-1")).toBe(true);
    expect(landed.every((each) => each.session?.harness === "test-harness" && each.session.id === "session-1")).toBe(
      true,
    );

    const accepted = await runHandler(
      scribeRun,
      { whole: true, source: "tale.md", size: 320, trace: true, accept: 0 },
      context,
    );
    expect(accepted.step).toBe("accepted");
    expect(accepted.unreviewed).toBeLessThan(driven.unreviewed);
    const asserted = await attestations(context, "person");
    expect(asserted.length).toBe(accepted.accepted);
    expect(asserted.every((each) => each.purpose === "asserted" && each.session?.id === "session-1")).toBe(true);
  }, 240_000);

  test("traces every scribe in a folder whose trust branch sets trace, without the flag", async () => {
    const context = await folder();
    await runHandler(configSet, { key: "trace", value: "true" }, context);
    await runHandler(
      scribeRun,
      { whole: true, source: "tale.md", size: 320, model: "scribe-model-1", command: HONEST },
      context,
    );
    const landed = await attestations(context, "agent");
    expect(landed.length).toBeGreaterThan(0);
    expect(landed.every((each) => each.session?.model === "scribe-model-1")).toBe(true);
  }, 240_000);
});

test("declares over-budget, since a build of a long world can run past its host's limits", () => {
  expect(scribeRun.reasons).toContain("over-budget");
});
