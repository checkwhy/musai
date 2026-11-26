import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler, verifiedAttestationsFor } from "@musai/api-core";
import type { RecordId } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { claimStatus } from "../src/ops/claim.js";
import { rulingMake } from "../src/ops/ruling.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { checkedClaim } from "./checked-claim.js";

const agentAvailable =
  spawnSync("ssh-agent", ["-h"], { stdio: "ignore" }).error === undefined &&
  spawnSync("ssh-add", ["-h"], { stdio: "ignore" }).error === undefined;

/** Polls for the agent's socket, since `ssh-agent -D` says nothing when it is ready. */
async function socketMade(path: string): Promise<void> {
  for (let tries = 0; tries < 100; tries++) {
    if ((await stat(path).catch(() => null))?.isSocket() === true) {
      return;
    }
    await new Promise((settle) => setTimeout(settle, 50));
  }
  throw new Error(`ssh-agent made no socket at ${path}`);
}

describe.skipIf(!agentAvailable)("a person's key held by ssh-agent alone", () => {
  let dir: string;
  let key: TestKey;
  let agent: ChildProcess;
  let workspace: string;
  let context: OperationContext;
  const socketBefore = process.env["SSH_AUTH_SOCK"];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "musai-agent-held-"));
    key = await generateTestKey("person@example.test");
    const socket = join(dir, "agent.sock");
    agent = spawn("ssh-agent", ["-D", "-a", socket], { stdio: "ignore" });
    await socketMade(socket);
    await execa("ssh-add", ["-q", key.keyPath], { env: { SSH_AUTH_SOCK: socket }, extendEnv: false });
    await rm(key.keyPath);
    process.env["SSH_AUTH_SOCK"] = socket;
    workspace = join(dir, "workspace");
    context = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock("2026-10-06T00:00:00.000Z"),
      via: "tty",
      principalName: "person",
    };
  }, 60_000);

  afterAll(async () => {
    if (socketBefore === undefined) {
      delete process.env["SSH_AUTH_SOCK"];
    } else {
      process.env["SSH_AUTH_SOCK"] = socketBefore;
    }
    agent.kill();
    await rm(dir, { recursive: true, force: true });
    await rm(key.dir, { recursive: true, force: true });
  });

  test("registers through init --key, signs a person's ruling through the agent, and the ruling decides", async () => {
    const made = await runHandler(workspaceInit, { workspace, key: `${key.keyPath}.pub` }, context);
    expect(made.registered).toMatchObject({ principal: key.principal, key: key.keyPath, agentHeld: true });
    expect(workspaceInit.renderText(made)).toContain("held by the ssh-agent at SSH_AUTH_SOCK");

    const claim = await checkedClaim(context, "the held key's claim");
    const ruled = await runHandler(
      rulingMake,
      { claim, verdict: "fails", reason: "the person's word, signed by their agent", key: key.keyPath },
      context,
    );
    const ruling = ruled.minted.find((item) => item.kind === "ruling")!.id as RecordId;

    using opened = await openWorkspace(context);
    expect((await verifiedAttestationsFor(opened, ruling)).map(({ principal }) => principal)).toEqual([key.principal]);
    expect((await runHandler(claimStatus, { claim }, context)).label).toBe("fails");
  }, 300_000);
});
