import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openWorkspace } from "@musai/api-core";
import { buildModule } from "@musai/devkit";
import { IndexDb } from "@musai/fold";
import { initWorkspace, Store } from "@musai/store";
import { blobStoreOf, fixedClock, placeWorkspaceKey, vouchInstall } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const MISDECLARED_MODULE_DIR = fileURLToPath(new URL("./fixtures/misdeclared", import.meta.url));
const CLAIM_TYPE = "misdeclared/noted@1";

describe("a claim type whose canonical schema does not compile", () => {
  let workspace: string;
  const scope = "default";
  const now = fixedClock("2026-08-30T00:00:00.000Z");

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-claim-type-refused-"));
    const { gitDir } = await initWorkspace(workspace, { now });
    await placeWorkspaceKey(gitDir, now);
    const store = new Store({ ctx: { gitDir }, scope, now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    await buildModule(MISDECLARED_MODULE_DIR, store, { blobs: blobStoreOf(workspace), index, now }).then(
      ({ moduleRecordId }) => vouchInstall(store, moduleRecordId),
    );
  }, 180_000);

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("is a refused row the workspace opens with, naming the type", async () => {
    using opened = await openWorkspace({ workspace, scope, now });

    const refused = opened.foldRefusals.filter((refusal) => refusal.contributionId === CLAIM_TYPE);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toContain("does not compile");
    expect(opened.claimTypes.has(CLAIM_TYPE)).toBe(false);
  });
});
