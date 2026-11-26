import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, recordId, timestamp } from "@musai/records";
import { generateTestKey, type TestKey, writeAllowedSigners } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { type Attestation, mintAttestation } from "../src/attestation.js";
import { signAttestation } from "../src/sign.js";
import { keyCustody } from "../src/signing-key.js";
import { verifyAttestation } from "../src/verify.js";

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

function attestationBy(key: TestKey): Attestation {
  return mintAttestation({
    subject: recordId({ example: "a record signed where an agent and a file both hold its key" }),
    principal: key.principal,
    principalClass: "person",
    via: "signature",
    purpose: "asserted",
    at: timestamp("2026-01-01T00:00:00.000Z"),
    trust: "a".repeat(40),
  });
}

describe.skipIf(!agentAvailable)("a key an ssh-agent holds beside a private key file", () => {
  let dir: string;
  let key: TestKey;
  let other: TestKey;
  let agent: ChildProcess;
  let silent: Server | undefined;
  const socketBefore = process.env["SSH_AUTH_SOCK"];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "musai-agent-signing-"));
    key = await generateTestKey("person@example.test");
    other = await generateTestKey("other@example.test");
    const socket = join(dir, "agent.sock");
    agent = spawn("ssh-agent", ["-D", "-a", socket], { stdio: "ignore" });
    await socketMade(socket);
    await execa("ssh-add", ["-q", key.keyPath], { env: { SSH_AUTH_SOCK: socket }, extendEnv: false });
    // The file holds another key's private half, so a signature tells which of the two made it.
    await copyFile(other.keyPath, key.keyPath);
    process.env["SSH_AUTH_SOCK"] = socket;
  }, 60_000);

  afterEach(() => {
    silent?.close();
    silent = undefined;
  });

  afterAll(async () => {
    if (socketBefore === undefined) {
      delete process.env["SSH_AUTH_SOCK"];
    } else {
      process.env["SSH_AUTH_SOCK"] = socketBefore;
    }
    agent.kill();
    await rm(dir, { recursive: true, force: true });
    await rm(key.dir, { recursive: true, force: true });
    await rm(other.dir, { recursive: true, force: true });
  });

  test("is signed for by the agent, not the file", async () => {
    const attestation = attestationBy(key);
    const signature = await signAttestation({ attestation, keyPath: key.keyPath });

    expect(await keyCustody(key.keyPath)).toBe("agent-beside-file");
    await expect(
      verifyAttestation({
        attestation,
        signedBytes: canonicalBytes(attestation.record),
        signature,
        allowedSignersPath: await writeAllowedSigners(dir, `${key.principal} ${key.pubKeyLine}\n`),
      }),
    ).resolves.toMatchObject({ principal: key.principal, good: true });
  }, 60_000);

  test("is signed for by the file where the agent's socket never answers, and says so", async () => {
    const socket = join(dir, "silent.sock");
    silent = createServer(() => {});
    await new Promise<void>((listening) => silent!.listen(socket, listening));
    const held = process.env["SSH_AUTH_SOCK"];
    process.env["SSH_AUTH_SOCK"] = socket;
    try {
      expect(await keyCustody(key.keyPath)).toBe("file-agent-silent");
    } finally {
      process.env["SSH_AUTH_SOCK"] = held;
    }
  }, 60_000);
});
