import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type AttestationRecord, recordId, timestamp } from "@musai/records";
import { type PutItem, readTrustTip } from "@musai/store";
import {
  allowedSignersLine,
  FIXTURE_CORE,
  type FixtureRepo,
  generateTestKey,
  makeFixtureRepo,
  type TestKey,
  writeFixtureRecords,
  writeTrustFile,
} from "@musai/test-support";
import { type Attestation, mintAttestation, signAttestation } from "@musai/trust";
import { execa } from "execa";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { openWorkspace, verifiedAttestationFor } from "../src/open-workspace.js";

const NAME = "alice";

function personAttestation(example: string, principal: string, trust: string): Attestation {
  return mintAttestation({
    subject: recordId({ example }),
    principal,
    principalClass: "person",
    via: "signature",
    purpose: "made",
    at: timestamp("2026-01-01T00:00:00.000Z"),
    trust,
  });
}

/** Git's exec path lacks `ssh-keygen`, so a verification succeeding there came from the cache. */
async function pathWithoutSshKeygen(): Promise<string> {
  const { stdout } = await execa("git", ["--exec-path"]);
  const execPath = stdout.trim();
  await expect(access(join(execPath, "ssh-keygen"))).rejects.toThrow();
  return execPath;
}

describe("attestation verification", () => {
  let verifiedTwice: Attestation;
  let neverVerified: Attestation;
  let unjudged: Attestation;
  let unsigned: Attestation;
  let forged: Attestation;
  let repo: FixtureRepo;
  let key: TestKey;
  let searchPath: string;

  beforeAll(async () => {
    repo = await makeFixtureRepo("attestation-verification");
    key = await generateTestKey(NAME);
    await writeTrustFile(repo.ctx, "allowed-signers", allowedSignersLine(repo.key) + allowedSignersLine(key));
    const trust = await readTrustTip(repo.ctx);
    verifiedTwice = personAttestation("a record verified once and asked for again", key.principal, trust);
    neverVerified = personAttestation("a record whose attestation nobody has verified yet", key.principal, trust);
    unjudged = personAttestation("a record whose verifier gives no verdict", key.principal, trust);
    unsigned = personAttestation("a record whose attestation carries no signature", key.principal, trust);
    forged = personAttestation("a record whose attestation another key signed", key.principal, trust);
    searchPath = await pathWithoutSshKeygen();
    const items: PutItem[] = [{ kind: "attestation", value: unsigned.record }];
    for (const attestation of [verifiedTwice, neverVerified, unjudged]) {
      const signature = await signAttestation({ attestation, keyPath: key.keyPath });
      items.push({ kind: "attestation", value: attestation.record, signature });
    }
    const forgery = await signAttestation({ attestation: forged, keyPath: repo.key.keyPath });
    items.push({ kind: "attestation", value: forged.record, signature: forgery });
    await writeFixtureRecords(repo, items);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await repo.cleanup();
    await rm(key.dir, { recursive: true, force: true });
  });

  test("an attestation nobody has verified is checked by the OpenSSH binary, and refused where the binary cannot run", async () => {
    using opened = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: repo.workspace,
      scope: repo.scope,
      now: repo.now,
    });
    vi.stubEnv("PATH", searchPath);

    await expect(
      verifiedAttestationFor(opened, (neverVerified.record as AttestationRecord).subject),
    ).rejects.toMatchObject({
      reason: "tool-unavailable",
    });
  });

  test("an attestation whose verifier exits giving no verdict is refused as a tool fault, not as a bad signature", async () => {
    using opened = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: repo.workspace,
      scope: repo.scope,
      now: repo.now,
    });
    const bin = await mkdtemp(join(tmpdir(), "musai-faulting-ssh-keygen-"));
    await writeFile(join(bin, "ssh-keygen"), "#!/bin/sh\nexit 255\n");
    await chmod(join(bin, "ssh-keygen"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"] ?? ""}`);

    try {
      await expect(
        verifiedAttestationFor(opened, (unjudged.record as AttestationRecord).subject),
      ).rejects.toMatchObject({
        reason: "tool-unavailable",
        about: [unjudged.id],
      });
    } finally {
      await rm(bin, { recursive: true, force: true });
    }
  });

  test("an unsigned attestation, or one another listed key signed, is passed over as if absent", async () => {
    using opened = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: repo.workspace,
      scope: repo.scope,
      now: repo.now,
    });
    expect(await verifiedAttestationFor(opened, (unsigned.record as AttestationRecord).subject)).toBeNull();
    expect(await verifiedAttestationFor(opened, (forged.record as AttestationRecord).subject)).toBeNull();
  });

  test("a second verification of the same attestation under the same allowed signers runs no OpenSSH binary", async () => {
    using first = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: repo.workspace,
      scope: repo.scope,
      now: repo.now,
    });
    expect(await verifiedAttestationFor(first, (verifiedTwice.record as AttestationRecord).subject)).toEqual(
      verifiedTwice.record,
    );

    using second = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: repo.workspace,
      scope: repo.scope,
      now: repo.now,
    });
    vi.stubEnv("PATH", searchPath);

    expect(await verifiedAttestationFor(second, (verifiedTwice.record as AttestationRecord).subject)).toEqual(
      verifiedTwice.record,
    );
  });
});
