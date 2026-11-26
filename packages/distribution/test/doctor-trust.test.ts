import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { MUSAI_DIR } from "@musai/store";
import { fixedClock, generateTestKey, type TestKey, writeTrustFile } from "@musai/test-support";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { doctorRun } from "../src/ops/doctor.js";
import { workspaceInit } from "../src/ops/workspace.js";

describe("doctor says what the workspace's trust amounts to", () => {
  let workspace: string;
  let context: OperationContext;
  let person: TestKey;

  beforeAll(async () => {
    person = await generateTestKey("person@example.test");
  }, 60_000);

  afterAll(async () => {
    await rm(person.dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-doctor-trust-"));
    context = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock("2026-01-01T00:00:00.000Z"),
      via: "tty",
    };
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("lists each key with its roles and says the workspace's own key is a file an agent here signs with", async () => {
    const made = await runHandler(workspaceInit, { workspace }, context);

    const { trust } = await runHandler(doctorRun, {}, context);

    expect(trust).toContain(`The trust branch lists the workspace's own key ${made.own.principal} as owner any.`);
    expect(trust).toContain(
      "The workspace's own key is a file any process running here as you can sign with, an agent's included",
    );
    expect(trust).toContain("no person's key is registered");
    expect(doctorRun.renderText(await runHandler(doctorRun, {}, context))).toContain(`## Trust\n${trust}`);
  }, 120_000);

  test("says a person's key that is a file here makes a record called theirs a label, and counts revoked keys", async () => {
    await runHandler(workspaceInit, { workspace, key: person.keyPath }, context);
    await writeTrustFile({ gitDir: join(workspace, MUSAI_DIR) }, "revoked-keys", `key:SHA256:${"A".repeat(43)}\n`);

    const { trust } = await runHandler(doctorRun, {}, context);

    expect(trust).toContain(`${person.principal} as owner any`);
    expect(trust).toContain("and revokes 1 key.");
    expect(trust).toContain(
      `${person.principal}'s key is a file at ${person.keyPath}, which an agent here can sign with too, so a record called ${person.principal}'s is a label on this machine`,
    );
  }, 120_000);
});
