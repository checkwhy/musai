import { spawnSync } from "node:child_process";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attestOwn,
  installedModules,
  openWorkspace,
  runHandler,
  storageOf,
  workspaceSignerTrust,
} from "@musai/api-core";
import type { ModuleArtefacts } from "@musai/devkit";
import { IndexDb } from "@musai/fold";
import { type ModuleRecord, type PerformedRunRecord, versionString } from "@musai/records";
import { initWorkspace, readTrustBranch, Store } from "@musai/store";
import { blobStoreOf, fixedClock, generateTestKey } from "@musai/test-support";
import { readSignerConfig } from "@musai/trust";
import { afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { installDistributionModule, readDistributionArtefacts } from "../src/distribution.js";
import { doctorRun } from "../src/ops/doctor.js";
import { workspaceInit } from "../src/ops/workspace.js";

const opensshAvailable = spawnSync("ssh-keygen", ["-Y", "check-novalidate"], { stdio: "ignore" }).error === undefined;

const OPERATOR = "operator@example.test";

describe("workspace.init@1", () => {
  let workspace: string;
  let artefacts: ModuleArtefacts;
  const scope = "default";
  const now = fixedClock("2026-01-01T00:00:00.000Z");

  beforeAll(async () => {
    artefacts = await readDistributionArtefacts();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-workspace-init-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(workspace, { recursive: true, force: true });
  });

  /** The workspace's own key and the trust lines that register it, once init has minted it. */
  async function ownKey(): Promise<{
    readonly principal: string;
    readonly "allowed-signers": string;
    readonly roles: string;
  }> {
    return (await workspaceSignerTrust(storageOf({ workspace }).localDir))!;
  }

  test("a workspace it creates has musai.core among its installed modules, the bundle readable through the workspace's blob store", async () => {
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const entry = (await installedModules(opened)).byName.get("musai.core");
    expect(entry).toBeDefined();

    const record = opened.read(entry!.moduleRecordId) as ModuleRecord;
    expect(record.bundle).not.toBeNull();
    expect(await opened.blobs.read(record.bundle!)).toEqual(artefacts.bundleBytes);
  });

  test("init with harness installs the Claude Code harness module beside the core, and a second init commits nothing", async () => {
    await runHandler(workspaceInit, { workspace, harness: true }, { core: MUSAI_CORE, workspace, scope, now });
    const head = () =>
      spawnSync("git", ["--git-dir", join(workspace, ".musai"), "rev-parse", `scope/${scope}`]).stdout.toString();
    const before = head();
    await runHandler(workspaceInit, { workspace, harness: true }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const names = [...(await installedModules(opened)).byName.keys()].sort();
    expect(names).toEqual(["musai.core", "musai.harness-claude"]);
    expect(opened.index.contributionsWithId("musai.harness-claude/transcript")).toHaveLength(1);
    expect(head()).toBe(before);
  });

  test("init with hooks adds them to the local settings of the folder it stands in, and installs the harness they read", async () => {
    const folder = await mkdtemp(join(tmpdir(), "musai-workspace-init-folder-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    vi.stubEnv("HOME", folder);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    const output = await runHandler(
      workspaceInit,
      { workspace, hooks: true },
      { core: MUSAI_CORE, workspace, checkout: folder, scope, now },
    );

    expect(output.hooks).toStrictEqual({
      file: join(folder, ".claude", "settings.local.json"),
      added: ["SessionStart", "PostToolUse", "UserPromptSubmit", "Stop"],
    });
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    expect([...(await installedModules(opened)).byName.keys()].sort()).toEqual(["musai.core", "musai.harness-claude"]);
  });

  test("init with hooks for the user adds them to the person's own settings, and a folder there is already answered", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-workspace-init-home-"));
    const folder = await mkdtemp(join(tmpdir(), "musai-workspace-init-folder-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    vi.stubEnv("HOME", home);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const context = { core: MUSAI_CORE, workspace, checkout: folder, scope, now };

    const output = await runHandler(workspaceInit, { workspace, hooks: true, user: true }, context);
    const again = await runHandler(workspaceInit, { workspace, hooks: true }, context);

    expect(output.hooks).toStrictEqual({
      file: join(home, ".claude", "settings.json"),
      added: ["SessionStart", "PostToolUse", "UserPromptSubmit", "Stop"],
    });
    expect(again.hooks?.added).toEqual([]);
    await expect(runHandler(workspaceInit, { workspace, user: true }, context)).rejects.toThrow(/given with --hooks/);
  });

  test("init without harness installs the core module alone", async () => {
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    expect([...(await installedModules(opened)).byName.keys()]).toEqual(["musai.core"]);
  });

  test("closes every index it folds while creating a workspace", async () => {
    const folded = vi.spyOn(IndexDb.prototype, "fold");
    const closed = vi.spyOn(IndexDb.prototype, "close");

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    const released = new Set<unknown>(closed.mock.contexts);
    expect(folded.mock.contexts.length).toBeGreaterThan(0);
    expect(folded.mock.contexts.filter((index) => !released.has(index))).toEqual([]);
  });

  test("the build receipt of the core module it installs carries observation timestamps pinned to the epoch", async () => {
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const entry = (await installedModules(opened)).byName.get("musai.core");
    const record = opened.read(entry!.moduleRecordId) as ModuleRecord;
    const buildReceipt = opened.read(record.build!) as PerformedRunRecord;

    expect(buildReceipt.observation.startedAt).toBe("1970-01-01T00:00:00.000Z");
    expect(buildReceipt.observation.finishedAt).toBe("1970-01-01T00:00:00.000Z");
  });

  test("initialising an existing workspace that holds no core module installs it, and a second init commits nothing", async () => {
    const { gitDir } = await initWorkspace(workspace, { now });
    const store = new Store({ ctx: { gitDir }, scope, now });

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const entry = (await installedModules(opened)).byName.get("musai.core");
    expect(entry).toBeDefined();
    expect(await opened.blobs.read((opened.read(entry!.moduleRecordId) as ModuleRecord).bundle!)).toEqual(
      artefacts.bundleBytes,
    );
    const tipAfterFirst = await store.tip();

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    expect(await store.tip()).toBe(tipAfterFirst);
  });

  test("initialising a workspace holding another build's core installs this build's, superseding it", async () => {
    const { gitDir } = await initWorkspace(workspace, { now });
    const store = new Store({ ctx: { gitDir }, scope, now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const earlierBuild = { ...artefacts, version: versionString("0") };
    const { moduleRecordId } = await installDistributionModule(earlierBuild, store, blobStoreOf(workspace), index);
    const tipBefore = await store.tip();

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const resolved = (await installedModules(opened)).byName.get("musai.core")!.moduleRecordId;
    expect(resolved).not.toBe(moduleRecordId);
    expect((opened.read(resolved) as ModuleRecord).supersedes).toEqual([moduleRecordId]);
    expect(await store.tip()).not.toBe(tipBefore);

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
    using again = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    expect((await installedModules(again)).byName.get("musai.core")!.moduleRecordId).toBe(resolved);
  });
  test("init naming shipped modules installs them, says so, and a second init installs nothing", async () => {
    const first = await runHandler(
      workspaceInit,
      { workspace, modules: ["musai.world", "musai.story"] },
      { core: MUSAI_CORE, workspace, scope, now },
    );
    expect([...first.installed].sort()).toEqual(["musai.core", "musai.story", "musai.world"]);
    expect(workspaceInit.renderText(first)).toContain("installed this build's");

    const second = await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
    expect(second.installed).toEqual([]);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    expect([...(await installedModules(opened)).byName.keys()].sort()).toEqual([
      "musai.core",
      "musai.story",
      "musai.world",
    ]);
  });

  test("init brings a shipped module the workspace holds another build of to this build's, unnamed", async () => {
    const world = await readDistributionArtefacts("world");
    const { gitDir } = await initWorkspace(workspace, { now });
    const store = new Store({ ctx: { gitDir }, scope, now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const earlier = await installDistributionModule(
      { ...world, version: versionString("0") },
      store,
      blobStoreOf(workspace),
      index,
    );

    const output = await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    expect(output.installed).toContain("musai.world");
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const resolved = (await installedModules(opened)).byName.get("musai.world")!.moduleRecordId;
    expect((opened.read(resolved) as ModuleRecord).supersedes).toEqual([earlier.moduleRecordId]);
  });

  test("init vouches for a shipped install over a build an installer vouched for, and for no other", async () => {
    const world = await readDistributionArtefacts("world");
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now, via: "model" });
    {
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now, via: "model" });
      const earlier = await installDistributionModule(
        { ...world, version: versionString("0") },
        opened.store,
        blobStoreOf(workspace),
        opened.index,
      );
      await attestOwn(
        opened,
        { core: MUSAI_CORE, workspace, scope, now, via: "model" },
        earlier.moduleRecordId,
        "made",
      );
    }
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now, via: "model" });
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now, via: "model" });
    const made = (name: string) =>
      opened.index
        .attestationsBySubject(opened.index.installedModuleRecords().find((held) => held.name === name)!.id)
        .filter(({ record }) => record.purpose === "made").length;
    expect(made("musai.world")).toBe(1);
    expect(made("musai.core")).toBe(0);
  });

  test("a plan's doctor names a shipped module held here as another build; a performing one installs this build's", async () => {
    const world = await readDistributionArtefacts("world");
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
    {
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      await installDistributionModule(
        { ...world, version: versionString("0") },
        opened.store,
        blobStoreOf(workspace),
        opened.index,
      );
    }
    const row = async (mode: "plan" | "perform") =>
      (await runHandler(doctorRun, {}, { core: MUSAI_CORE, workspace, scope, now, mode })).local.find(
        ({ name }) => name === "shipped modules",
      );
    expect(await row("plan")).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^musai\.world here is another build/),
    });
    expect((await row("perform"))?.ok).toBe(true);
    expect((await row("plan"))?.ok).toBe(true);
  });

  test("a shipped module installed, replaced by another build, then installed again resolves to the last install, no earlier one beside it", async () => {
    const world = await readDistributionArtefacts("world");
    await runHandler(
      workspaceInit,
      { workspace, modules: ["musai.world"] },
      { core: MUSAI_CORE, workspace, scope, now },
    );
    const store = new Store({ ctx: { gitDir: join(workspace, ".musai") }, scope, now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    await installDistributionModule({ ...world, version: versionString("0") }, store, blobStoreOf(workspace), index);

    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });

    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const resolved = (await installedModules(opened)).byName.get("musai.world");
    expect(resolved).toBeDefined();
    expect((opened.read(resolved!.moduleRecordId) as ModuleRecord).version).toBe(world.version);
  });

  test("init refuses a module name this build does not ship, naming the ones it does", async () => {
    await expect(
      runHandler(workspaceInit, { workspace, modules: ["musai.nope"] }, { core: MUSAI_CORE, workspace, scope, now }),
    ).rejects.toThrow(/ships no module named musai\.nope; it ships musai\.core/);
  });

  test.skipIf(!opensshAvailable)(
    "init registers the operator's key under its own form, its name beside it, after the workspace's own, and grants both owner",
    async () => {
      const key = await generateTestKey(OPERATOR);
      onTestFinished(() => rm(key.dir, { recursive: true, force: true }));

      const output = await runHandler(
        workspaceInit,
        { workspace, key: key.keyPath },
        { core: MUSAI_CORE, workspace, scope, now, principalName: OPERATOR },
      );

      const trust = await readTrustBranch({ gitDir: join(workspace, ".musai") });
      const own = await ownKey();
      expect(trust.allowedSigners).toBe(
        `${own["allowed-signers"]}${OPERATOR},${key.principal} namespaces="musai" ${key.pubKeyLine}\n`,
      );
      expect(trust.roles).toBe(`${own.roles}${key.principal} owner any\n`);
      expect(output.registered).toEqual({
        principal: key.principal,
        name: OPERATOR,
        key: key.keyPath,
        by: "person",
        agentHeld: false,
      });
    },
  );

  test.skipIf(!opensshAvailable)(
    "init registers a key named by no one under its own form alone, after the workspace's own, and grants both owner",
    async () => {
      const key = await generateTestKey(OPERATOR);
      onTestFinished(() => rm(key.dir, { recursive: true, force: true }));

      const output = await runHandler(
        workspaceInit,
        { workspace, key: key.keyPath },
        { core: MUSAI_CORE, workspace, scope, now },
      );

      const trust = await readTrustBranch({ gitDir: join(workspace, ".musai") });
      const own = await ownKey();
      expect(trust.allowedSigners).toBe(
        `${own["allowed-signers"]}${key.principal} namespaces="musai" ${key.pubKeyLine}\n`,
      );
      expect(trust.roles).toBe(`${own.roles}${key.principal} owner any\n`);
      expect(output.registered).toEqual({
        principal: key.principal,
        name: null,
        key: key.keyPath,
        by: "person",
        agentHeld: false,
      });
    },
  );

  test("init names the workspace's own key as an owner an agent signs with, or says nothing it attests counts while the trust does not list it, and with no key how a person registers theirs", () => {
    const principal = `key:SHA256:${"A".repeat(43)}`;
    const output = { gitDir: "/w/.musai", created: true, registered: null, installed: [] };

    expect(workspaceInit.renderText({ ...output, own: { principal, listed: true } })).toContain(
      `the workspace's own key ${principal} is an owner: an agent on this machine signs with it`,
    );
    expect(workspaceInit.renderText({ ...output, own: { principal, listed: false } })).toContain(
      `not the workspace's own key ${principal}, so nothing an agent here attests counts`,
    );
    expect(workspaceInit.renderText({ ...output, own: { principal, listed: true } })).toContain(
      "`init --key <private key>` registers a person's own key beside it",
    );
  });

  test("init --key says a key file is one an agent here can sign with, and that a removed role retracts nothing signed", () => {
    const principal = `key:SHA256:${"A".repeat(43)}`;
    const registered = { principal, name: null, key: "/k/id", by: "person" as const, agentHeld: false };
    const text = workspaceInit.renderText({
      gitDir: "/w/.musai",
      created: true,
      registered,
      own: { principal, listed: true },
      installed: [],
    });

    expect(text).toContain("a file on this machine, which an agent here can read and sign with as well");
    expect(text).toContain(
      "a key the agent cannot read (held by ssh-agent asking for confirmation, or a hardware key) is what makes it mean the person",
    );
    expect(text).toContain("removing a role retracts nothing the key already signed");
    expect(text).toContain("listing the key in revoked-keys on main is what retracts it");
  });

  test.skipIf(!opensshAvailable)(
    "a person's init --key adds the person beside a key a model registered first, which is recorded as an agent's",
    async () => {
      const [modelKey, personKey] = await Promise.all([generateTestKey("model"), generateTestKey(OPERATOR)]);
      onTestFinished(() => rm(modelKey.dir, { recursive: true, force: true }));
      onTestFinished(() => rm(personKey.dir, { recursive: true, force: true }));

      const byModel = await runHandler(
        workspaceInit,
        { workspace, key: modelKey.keyPath },
        { core: MUSAI_CORE, workspace, scope, now, via: "model" },
      );
      const byPerson = await runHandler(
        workspaceInit,
        { workspace, key: personKey.keyPath },
        { core: MUSAI_CORE, workspace, scope, now, via: "tty" },
      );

      const trust = await readTrustBranch({ gitDir: join(workspace, ".musai") });
      expect(byModel.registered).toMatchObject({ principal: modelKey.principal, by: "agent" });
      expect(byPerson.registered).toMatchObject({ principal: personKey.principal, by: "person" });
      expect(trust.allowedSigners).toContain(
        `# registered through a model or a process: an agent's registration\n${modelKey.principal} `,
      );
      expect(trust.roles).toContain(`${modelKey.principal} owner any\n${personKey.principal} owner any\n`);
      expect(workspaceInit.renderText(byModel)).toContain("record the registration as an agent's");
    },
  );

  test.skipIf(!opensshAvailable)("a model cannot register a key where the trust already names a person's", async () => {
    const [personKey, modelKey] = await Promise.all([generateTestKey(OPERATOR), generateTestKey("model")]);
    onTestFinished(() => rm(modelKey.dir, { recursive: true, force: true }));
    onTestFinished(() => rm(personKey.dir, { recursive: true, force: true }));
    await runHandler(
      workspaceInit,
      { workspace, key: personKey.keyPath },
      { core: MUSAI_CORE, workspace, scope, now, via: "tty" },
    );

    await expect(
      runHandler(
        workspaceInit,
        { workspace, key: modelKey.keyPath },
        { core: MUSAI_CORE, workspace, scope, now, via: "model" },
      ),
    ).rejects.toMatchObject({ reason: "invalid-input", detail: expect.stringContaining("`init --key`") });
    expect((await readTrustBranch({ gitDir: join(workspace, ".musai") })).roles).not.toContain(modelKey.principal);
  });

  test("init naming another directory while MUSAI_WORKSPACE names the workspace sets that one up, never a second", async () => {
    const folder = join(workspace, "folder");
    const output = await runHandler(
      workspaceInit,
      { workspace: folder },
      { workspace, workspaceNamedBy: "MUSAI_WORKSPACE", checkout: folder, scope, now },
    );

    expect(output.gitDir).toBe(join(workspace, ".musai"));
    expect(output.inForce).toEqual({ asked: folder, by: "MUSAI_WORKSPACE" });
    await expect(access(join(folder, ".musai"))).rejects.toThrow();
    expect(workspaceInit.renderText(output)).toContain(
      `MUSAI_WORKSPACE names this workspace for every call, so init set it up rather than make a second one at ${folder}`,
    );
  });

  test("init on a workspace that stands says it already stands", async () => {
    await runHandler(workspaceInit, {}, { workspace, scope, now });
    const output = await runHandler(workspaceInit, {}, { workspace, scope, now });

    expect(output.created).toBe(false);
    expect(workspaceInit.renderText(output)).toMatch(/^the workspace already stands at /);
  });

  test.skipIf(!opensshAvailable)(
    "init --key after the workspace minted its own key keeps that key registered and signs with the person's",
    async () => {
      const key = await generateTestKey(OPERATOR);
      onTestFinished(() => rm(key.dir, { recursive: true, force: true }));
      await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
      const own = await ownKey();

      const output = await runHandler(
        workspaceInit,
        { workspace, key: key.keyPath },
        { core: MUSAI_CORE, workspace, scope, now },
      );

      const trust = await readTrustBranch({ gitDir: join(workspace, ".musai") });
      expect(trust.allowedSigners).toBe(
        `${own["allowed-signers"]}${key.principal} namespaces="musai" ${key.pubKeyLine}\n`,
      );
      expect(trust.roles).toBe(`${own.principal} owner any\n${key.principal} owner any\n`);
      expect(output.registered).toEqual({
        principal: key.principal,
        name: null,
        key: key.keyPath,
        by: "person",
        agentHeld: false,
      });
      expect((await readSignerConfig(storageOf({ workspace }).localDir)).keyPath).toBe(key.keyPath);
    },
  );

  test.skipIf(!opensshAvailable)(
    "a signing key whose public half ssh-keygen cannot read is refused naming the directory to move",
    async () => {
      await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
      const signing = join(storageOf({ workspace }).localDir, "signing");
      await writeFile(join(signing, "key.pub"), "not a key\n");

      await expect(
        runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now }),
      ).rejects.toMatchObject({
        reason: "workspace-incomplete",
        detail: expect.stringContaining(`move ${signing} aside`),
      });
    },
  );

  test("init with no key registers the workspace's own key alone, as owner, and reports it listed", async () => {
    const output = await runHandler(
      workspaceInit,
      { workspace },
      { core: MUSAI_CORE, workspace, scope, now, principalName: OPERATOR },
    );

    const trust = await readTrustBranch({ gitDir: join(workspace, ".musai") });
    const own = await ownKey();
    expect(trust.allowedSigners).toBe(own["allowed-signers"]);
    expect(trust.roles).toBe(`${own.principal} owner any\n`);
    expect(output.registered).toBeNull();
    expect(output.own).toEqual({ principal: own.principal, listed: true });
  });

  test.skipIf(!opensshAvailable)("init refuses a principal the trust files cannot hold, creating nothing", async () => {
    const key = await generateTestKey(OPERATOR);
    onTestFinished(() => rm(key.dir, { recursive: true, force: true }));

    const refusal = await runHandler(
      workspaceInit,
      { workspace, key: key.keyPath },
      { core: MUSAI_CORE, workspace, scope, now, principalName: "Florin Utz" },
    ).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ reason: "invalid-input" });
    await expect(readdir(workspace)).resolves.toEqual([]);
  });

  test.skipIf(!opensshAvailable)("init refuses a name spelled as a key or a pseudonym, creating nothing", async () => {
    const key = await generateTestKey(OPERATOR);
    onTestFinished(() => rm(key.dir, { recursive: true, force: true }));

    for (const name of [key.principal, `pseudonym:k:${"0".repeat(64)}`]) {
      const refusal = await runHandler(
        workspaceInit,
        { workspace, key: key.keyPath },
        { core: MUSAI_CORE, workspace, scope, now, principalName: name },
      ).catch((error: unknown) => error);
      expect(refusal, name).toMatchObject({ reason: "invalid-input" });
    }
    await expect(readdir(workspace)).resolves.toEqual([]);
  });

  test.skipIf(!opensshAvailable)(
    "init refuses a key whose public half is no key, or whose private half is absent, creating nothing",
    async () => {
      const key = await generateTestKey(OPERATOR);
      onTestFinished(() => rm(key.dir, { recursive: true, force: true }));
      await writeFile(`${key.keyPath}.pub`, "garbage line\n");
      const absent = join(key.dir, "absent");
      await writeFile(`${absent}.pub`, `${key.pubKeyLine}\n`);

      for (const named of [key.keyPath, absent]) {
        const refusal = await runHandler(
          workspaceInit,
          { workspace, key: named },
          { core: MUSAI_CORE, workspace, scope, now, principalName: OPERATOR },
        ).catch((error: unknown) => error);
        expect(refusal, named).toMatchObject({ reason: "invalid-input" });
      }
      await expect(readdir(workspace)).resolves.toEqual([]);
    },
  );
});
