import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Workspace } from "@musai/api-core";
import { buildAdmissionWorkspace, installedModules, invokeContribution, openWorkspace } from "@musai/api-core";
import { buildModule } from "@musai/devkit";
import { IndexDb } from "@musai/fold";
import { BlobCorruptedError, type ContributionEntry, type ModuleRecord } from "@musai/records";
import { initWorkspace, SLOTS_CONFIG_KEY, Store } from "@musai/store";
import {
  blobStoreOf,
  cachedBlobPath,
  fixedClock,
  placeWorkspaceKey,
  rewriteBlob,
  vouchInstall,
  writeTrustFile,
} from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { installDistributionModule, readDistributionArtefacts } from "../src/distribution.js";
import { repoGitDir } from "./repo-git-dir.js";

const RENDERS_FIXTURE_DIR = fileURLToPath(new URL("./fixtures/renders", import.meta.url));
const MODULE_NAME = "renders";
const RENDERED = "the renders module's own greeting, answered for real.";
const SWAPPED = "the renders module's own greeting, answered by a bundle swapped under its record.";
const now = fixedClock("2026-08-31T00:00:00.000Z");

describe("a contribution invocation admits a module's bundle only by the id its module record names", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-admission-bundle-"));
    await placeWorkspaceKey((await initWorkspace(workspace, { now })).gitDir, now);
    const store = new Store({ ctx: { gitDir: join(workspace, ".musai") }, scope: "default", now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    await buildModule(RENDERS_FIXTURE_DIR, store, {
      blobs: blobStoreOf(workspace),
      index,
      sourceGitDir: await repoGitDir(),
      now,
    }).then(({ moduleRecordId }) => vouchInstall(store, moduleRecordId));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function installedRenders(opened: Workspace): Promise<{ record: ModuleRecord; entry: ContributionEntry }> {
    const installed = await installedModules(opened);
    const record = opened.read(installed.byName.get(MODULE_NAME)!.moduleRecordId) as ModuleRecord;
    const entry = record.manifest.contributions.find((contribution) => contribution.kind === "parser")!;
    return { record, entry };
  }

  test("loads the bundle its module record names when the materialised copy was swapped", async () => {
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope: "default", now });
    const { record, entry } = await installedRenders(opened);

    const answered = await invokeContribution(opened, MODULE_NAME, entry, {});
    expect(answered).toMatchObject({ ok: true, output: { content: RENDERED } });

    const bundleFile = cachedBlobPath(workspace, record.bundle!);
    const original = await readFile(bundleFile, "utf8");
    expect(original).toContain(RENDERED);
    await writeFile(bundleFile, original.replace(RENDERED, SWAPPED));

    const again = await invokeContribution(opened, MODULE_NAME, entry, {});
    expect(again).toMatchObject({ ok: true, output: { content: RENDERED } });
  });

  test("refuses by name a bundle whose bytes were swapped in the store under its module record", async () => {
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope: "default", now });
    const { record, entry } = await installedRenders(opened);
    const original = await readFile(await opened.blobs.materialise(record.bundle!), "utf8");
    await rewriteBlob(workspace, record.bundle!, new TextEncoder().encode(original.replace(RENDERED, SWAPPED)));

    const refusal = await invokeContribution(opened, MODULE_NAME, entry, {}).then(
      (response) => response,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(BlobCorruptedError);
    expect(refusal).toMatchObject({ reason: "record-corrupted", expectedId: record.bundle });
  });
});

describe("the invocation limits an admission workspace hands the parsers it admits through", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-admission-limits-"));
    await placeWorkspaceKey((await initWorkspace(workspace, { now })).gitDir, now);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function invocationLimits(): Promise<Awaited<ReturnType<typeof buildAdmissionWorkspace>>["invocationLimits"]> {
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope: "default", now });
    return (await buildAdmissionWorkspace(opened, await installedModules(opened))).invocationLimits;
  }

  test("a fold declaring no invocation-limits slot hands none, so a host bounds a parser by its own fallback", async () => {
    expect(await invocationLimits()).toBeUndefined();
  });

  test("a fold holding the core module hands the limits the project layer assigns", async () => {
    const store = new Store({ ctx: { gitDir: join(workspace, ".musai") }, scope: "default", now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installDistributionModule(
      await readDistributionArtefacts(),
      store,
      blobStoreOf(workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
    expect(await invocationLimits()).toEqual({ timeLimitMs: 2000, memoryLimitMb: 64 });

    await writeTrustFile(
      { gitDir: join(workspace, ".musai") },
      "config.json",
      JSON.stringify({
        [SLOTS_CONFIG_KEY]: { [MUSAI_CORE.slots.invocationLimits]: { timeLimitMs: 300, memoryLimitMb: 16 } },
      }),
    );

    expect(await invocationLimits()).toEqual({ timeLimitMs: 300, memoryLimitMb: 16 });
  });
});
