import { rm } from "node:fs/promises";
import { recordId, timestamp } from "@musai/records";
import { type PutItem, readTrustTip } from "@musai/store";
import {
  allowedSignersLine,
  FIXTURE_CORE,
  generateTestKey,
  makeFixtureRepo,
  mintedSorting,
  writeFixtureRecords,
  writeTrustFile,
} from "@musai/test-support";
import { type Attestation, mintAttestation, signAttestation } from "@musai/trust";
import { afterEach, describe, expect, test, vi } from "vitest";
import { openWorkspace, verifiedAttestationFor } from "../src/open-workspace.js";
import { Workspace } from "../src/workspace.js";
import { FIXTURE_CLOCK } from "./fixture-distribution.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the workspace an operation's context opens", () => {
  test("is handed the context's own sink for a subscription's refused answer", async () => {
    const open = vi.spyOn(Workspace, "open").mockRejectedValue(new Error("not opened"));
    const reportSubscription = async (): Promise<void> => {};

    await openWorkspace({
      core: FIXTURE_CORE,
      workspace: "/nowhere",
      scope: "default",
      now: FIXTURE_CLOCK,
      reportSubscription,
    }).catch(() => undefined);

    expect(open.mock.calls[0]![0].onSubscriptionTrace).toBe(reportSubscription);
  });
});

describe("the attestation a subject's principal class is read from", () => {
  const subject = recordId({ example: "a testimony an agent made and a person asserted" });

  /** Mints the agent's making, signed by the workspace's own key, and a reviewer's assertion that
   * sorts before it, writes those `kept` asks for, and reads the subject's attestation back. */
  async function attestationReadFrom(kept: (made: Attestation, asserted: Attestation) => readonly Attestation[]) {
    const repo = await makeFixtureRepo("maker-attestation");
    const reviewer = await generateTestKey("reviewer");
    try {
      await writeTrustFile(repo.ctx, "allowed-signers", allowedSignersLine(repo.key) + allowedSignersLine(reviewer));
      const trust = await readTrustTip(repo.ctx);
      const made = mintAttestation({
        subject,
        principal: repo.key.principal,
        principalClass: "agent",
        via: "model",
        purpose: "made",
        at: timestamp("2026-01-01T00:00:00.000Z"),
        trust,
      });
      const asserted = mintedSorting("before", made, (at) =>
        mintAttestation({
          subject,
          principal: reviewer.principal,
          principalClass: "person",
          via: "signature",
          purpose: "asserted",
          at,
          trust,
        }),
      );
      const signers = new Map([
        [made, repo.key],
        [asserted, reviewer],
      ]);
      const written = kept(made, asserted);
      const items: PutItem[] = [];
      for (const attestation of written) {
        const signature = await signAttestation({ attestation, keyPath: signers.get(attestation)!.keyPath });
        items.push({ kind: "attestation", value: attestation.record, signature });
      }
      await writeFixtureRecords(repo, items);
      using opened = await openWorkspace({
        core: FIXTURE_CORE,
        workspace: repo.workspace,
        scope: repo.scope,
        now: repo.now,
      });
      return { read: await verifiedAttestationFor(opened, subject), made, asserted };
    } finally {
      await repo.cleanup();
      await rm(reviewer.dir, { recursive: true, force: true });
    }
  }

  test("is its maker's, even where an asserter's comes first in hash order", async () => {
    const { read, made } = await attestationReadFrom((made, asserted) => [asserted, made]);
    expect(read).toEqual(made.record);
  });

  test("is an asserter's where nobody attests making the subject", async () => {
    const { read, asserted } = await attestationReadFrom((_, asserted) => [asserted]);
    expect(read).toEqual(asserted.record);
  });
});
