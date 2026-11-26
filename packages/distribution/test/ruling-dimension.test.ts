import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHandler } from "@musai/api-core";
import { IndexDb } from "@musai/fold";
import { installModule } from "@musai/modules";
import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  type ContributionEntry,
  CURRENT_SCHEMA_VERSIONS,
  claimTypesFrom,
  type RecordId,
  recordId,
  slotFor,
  timestamp,
  versionString,
} from "@musai/records";
import { initWorkspace, readTrustTip, Store } from "@musai/store";
import {
  blobStoreOf,
  declareClaimTypes,
  fixedClock,
  manifestWithContributions,
  placeWorkspaceKey,
  type TestKey,
  vouchInstall,
} from "@musai/test-support";
import { mintAttestation, signAttestation } from "@musai/trust";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { claimStatus } from "../src/ops/claim.js";

const MODULE_NAME = "builds";
const now = fixedClock("2026-08-31T00:00:00.000Z");
const scope = "default";

const CLAIM_TYPE = "musai.ruling-dimension-test/claim@1";
const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: CLAIM_TYPE, identityDimensions: ["id"] };

/** A `build` dimension read as exact decimals, so "10" lies past "9", unlike in text order. */
const BUILD: ContributionEntry = {
  kind: "dimension",
  id: `${MODULE_NAME}/build`,
  version: versionString("1"),
  input: { name: "build", type: "ordered", data: { order: "numeric" } },
  output: true,
  documentation: "the build a claim was measured at, numbered from one",
};

function claimAtBuild(id: string, build: string): ClaimRecord {
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CLAIM_TYPE,
    about: [],
    slot: slotFor(CLAIM_DECLARATION, { id }),
    conditions: { id, build },
    canonical: { statement: id },
    rendering: id,
    evidence: [],
    exclusiveGroup: null,
  };
}

/** A policy from build 9 on, with a made attestation `by` signs vouching for it. */
async function vouchedPolicyFromBuildNine(store: Store, by: TestKey, at: string): Promise<RecordId> {
  const [policy] = await store.putMany([
    {
      kind: "ruling",
      value: {
        kind: "ruling",
        schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
        over: { type: CLAIM_TYPE, scope: { build: { kind: "from", value: "9" } } },
        verdict: "fails",
        reason: "every build from 9 on is out of support",
        reads: [],
        supersedes: [],
      },
    },
  ]);
  const attestation = mintAttestation({
    subject: policy!,
    principal: by.principal,
    principalClass: "person",
    via: "signature",
    purpose: "made",
    at: timestamp(at),
    trust: await readTrustTip({ gitDir: store.gitDir }),
  });
  const signature = await signAttestation({ attestation, keyPath: by.keyPath });
  await store.putMany([{ kind: "attestation", value: attestation.record, signature }]);
  return policy!;
}

describe("a policy is applied under the dimensions the workspace's installed modules declare", () => {
  let workspace: string;
  let store: Store;
  let key: TestKey;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-ruling-dimension-"));
    await initWorkspace(workspace, { now });
    const gitDir = join(workspace, ".musai");
    key = await placeWorkspaceKey(gitDir, now);
    store = new Store({ ctx: { gitDir }, scope, now, claimTypes: claimTypesFrom([CLAIM_DECLARATION]) });
    await declareClaimTypes(store, [CLAIM_DECLARATION]);
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installModule(
      MODULE_NAME,
      versionString("1.0.0"),
      manifestWithContributions([BUILD]),
      new TextEncoder().encode(`bundle for ${MODULE_NAME}`),
      recordId({ marker: `build-for-${MODULE_NAME}` }),
      store,
      blobStoreOf(workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("a claim at build 10 sees a policy over every build from 9 on", async () => {
    await store.putMany([{ kind: "claim", value: claimAtBuild("tenth", "10") }]);
    await store.putMany([
      {
        kind: "ruling",
        value: {
          kind: "ruling",
          schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
          over: { type: CLAIM_TYPE, scope: { build: { kind: "from", value: "9" } } },
          verdict: "fails",
          reason: "every build from 9 on is out of support",
          reads: [],
          supersedes: [],
        },
      },
    ]);

    // An unvouched policy leaves claims it bears on contested; numeric order puts 10 past 9.
    const status = await runHandler(
      claimStatus,
      { claim: slotFor(CLAIM_DECLARATION, { id: "tenth" }) },
      { workspace, scope, now },
    );
    expect(status.label).toBe("open");
    expect(status.reason).toBe("contested-authority");
  });

  // Only the declared numeric order puts build 10 inside a policy from build 9 on.

  test("a vouched policy over every build from 9 on decides a claim at build 10 and leaves one at build 8 open", async () => {
    await store.putMany([
      { kind: "claim", value: claimAtBuild("tenth", "10") },
      { kind: "claim", value: claimAtBuild("eighth", "8") },
    ]);
    await vouchedPolicyFromBuildNine(store, key, "2026-08-31T00:00:00.000Z");

    const statusOf = (id: string) =>
      runHandler(claimStatus, { claim: slotFor(CLAIM_DECLARATION, { id }) }, { workspace, scope, now });

    expect((await statusOf("tenth")).label).toBe("fails");
    expect((await statusOf("eighth")).label).toBe("open");
  });
});
