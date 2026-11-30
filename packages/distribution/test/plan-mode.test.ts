import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { runHandler } from "@musai/api-core";
import { IndexDb } from "@musai/fold";
import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  claimTypesFrom,
  type RecordId,
  type RecordKind,
  slotFor,
} from "@musai/records";
import { type GitContext, initWorkspace, Store } from "@musai/store";
import {
  blobStoreOf,
  declareClaimTypes,
  fixedClock,
  placeWorkspaceKey,
  receiptIds,
  vouchInstall,
} from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { installDistributionModule, readDistributionArtefacts } from "../src/distribution.js";
import { REGISTRY } from "../src/index.js";
import { claimStatus } from "../src/ops/claim.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const opLogDir = join(here, "fixtures", "op-log");
const now = fixedClock("2026-01-01T00:00:00.000Z");

describe("the operation registry", () => {
  test("no exported operation signature accepts a function parameter: every decision is returned as data", () => {
    for (const descriptor of REGISTRY.values()) {
      expect(typeof descriptor.handler).toBe("function");
      // `handler` is the descriptor's one function, and no input it validates carries one.
      expect(descriptor.input).not.toHaveProperty("callback");
    }
  });
});

describe("a verb about one named claim, in plan mode", () => {
  const scope = "default";
  const declaration: ClaimTypeDeclaration = { type: "musai.plan-mode-test/claim@1", identityDimensions: ["id"] };
  let workspace: string;
  let store: Store;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-plan-mode-check-"));
    await placeWorkspaceKey((await initWorkspace(workspace, { now })).gitDir, now);
    store = new Store({
      ctx: { gitDir: join(workspace, ".musai") },
      scope,
      now,
      claimTypes: claimTypesFrom([declaration]),
    });
    await declareClaimTypes(store, [declaration]);
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installDistributionModule(
      await readDistributionArtefacts(),
      store,
      blobStoreOf(workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Puts a claim whose one check, a clean-exit recipe, has never been performed. */
  async function unperformedCheck(id: string): Promise<{ slot: string; claim: RecordId }> {
    const slot = slotFor(declaration, { id });
    const parameters = JSON.stringify({
      recipes: [
        {
          name: "r",
          kind: "run",
          recipe: {
            command: ["node", "-e", "process.exit(0)"],
            workingDirectory: "/",
            environment: {},
            declared: [],
            substrates: [],
            isolation: "hygiene",
          },
        },
      ],
      expectations: [{ kind: "exitCodeIs", recipe: "r", value: 0 }],
    });
    const claim: ClaimRecord = {
      kind: "claim",
      supersedes: [],
      schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
      type: declaration.type,
      about: [],
      slot,
      conditions: { id, "musai.core/declarative": parameters },
      canonical: { statement: id },
      rendering: id,
      evidence: [],
      exclusiveGroup: null,
    };
    const [claimId] = await store.putMany([{ kind: "claim", value: claim }]);
    return { slot, claim: claimId! };
  }

  test("claim.status mints no run receipt and moves no head, where the same call performing mints one", async () => {
    const { slot } = await unperformedCheck("planned-claim");
    const runs = await store.list("run");
    const receipts = await receiptIds(store);
    const tip = await store.tip();

    await runHandler(claimStatus, { claim: slot }, { core: MUSAI_CORE, workspace, scope, now, mode: "plan" });
    expect(await store.list("run")).toEqual(runs);
    expect(await store.tip()).toBe(tip);

    await runHandler(claimStatus, { claim: slot }, { core: MUSAI_CORE, workspace, scope, now, mode: "perform" });
    expect(await receiptIds(store)).toHaveLength(receipts.length + 1);
    expect(await store.tip()).not.toBe(tip);
  }, 60_000);
});

describe("a verb that drives a kernel primitive, in plan mode", () => {
  const scope = "default";
  const OUTSIDE_THE_STORE = [
    "check.run@1",
    "claim.cite@1",
    "claim.script@1",
    "claim.trace@1",
    "docs.check@1",
    "draft.audit@1",
    "hook.post-tool@1",
    "hook.prompt@1",
    "hook.session-start@1",
    "hook.stop@1",
    "key.rotate@1",
    "module.build@1",
    "module.test@1",
    "scribe.run@1",
    "template.apply@1",
    "template.check@1",
    "view@1",
    "workspace.init@1",
  ];
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-plan-mode-tooling-"));
    await initWorkspace(workspace, { now });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Input each verb's schema accepts, so only the mode refuses the call. */
  function validInput(key: string): Record<string, unknown> {
    switch (key) {
      case "check.run@1":
        return { statement: "a sentence", command: ["node"] };
      case "claim.cite@1":
        return { statement: "a sentence", from: ["a.md"] };
      case "docs.check@1":
        return { in: ["docs"] };
      case "scribe.run@1":
        return { source: "story.md" };
      case "draft.audit@1":
        return { text: "A sentence." };
      case "claim.script@1":
        return { claim: "a-claim" };
      case "claim.trace@1":
        return { claims: ["a-claim"] };
      case "template.apply@1":
      case "template.check@1":
        return { template: "fixture-strings/locales" };
      case "hook.post-tool@1":
        return { hook: { tool_name: "Bash", tool_input: { command: "npm test" }, cwd: workspace, session_id: "s" } };
      case "hook.session-start@1":
      case "hook.prompt@1":
        return { hook: { cwd: workspace, session_id: "s" } };
      case "hook.stop@1":
        return { hook: { transcript_path: join(workspace, "transcript.jsonl") } };
      case "workspace.init@1":
        return { workspace: join(workspace, "fresh") };
      case "module.build@1":
      case "module.test@1":
        return { dir: join(workspace, "module") };
      default:
        return {};
    }
  }

  test("those that declare they cannot plan are exactly the verbs writing outside the store", () => {
    const refusing = [...REGISTRY.entries()].filter(([, descriptor]) => !descriptor.plans).map(([key]) => key);
    expect(refusing.sort()).toEqual(OUTSIDE_THE_STORE);
  });

  test.each(OUTSIDE_THE_STORE)("%s is refused invalid-input by name, and the workspace is untouched", async (key) => {
    const store = new Store({ ctx: { gitDir: join(workspace, ".musai") }, scope, now });
    const tip = await store.tip();
    const input = validInput(key);

    await expect(
      runHandler(REGISTRY.get(key)!, input, { core: MUSAI_CORE, workspace, scope, now, mode: "plan" }),
    ).rejects.toMatchObject({
      reason: "invalid-input",
      about: [key],
    });

    expect(await store.tip()).toBe(tip);
    if (key === "workspace.init@1") {
      await expect(access(input["workspace"] as string)).rejects.toThrow();
    }
  });
});

/** One line of the recorded op-log's request file. */
interface RecordedRequest {
  readonly operation: string;
  readonly version: string;
  readonly input: Record<string, unknown>;
}

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else {
      files.push(full);
    }
  }
  return files;
}

describe("the recorded operation log", () => {
  test("replays through the real handlers and reconciles byte-for-byte against its recorded outputs", async () => {
    const declaration = { type: "musai.op-log-fixture/claim@1", identityDimensions: ["id"] };
    const claimTypes = claimTypesFrom([declaration]);
    const workspace = await mkdtemp(join(tmpdir(), "musai-op-log-replay-"));
    try {
      const { gitDir } = await initWorkspace(workspace, { now });
      await placeWorkspaceKey(gitDir, now);
      const ctx: GitContext = { gitDir };
      const store = new Store({ ctx, scope: "default", now, claimTypes });
      await declareClaimTypes(store, [declaration]);

      const recordFiles = await walkFiles(join(opLogDir, "records"));
      for (const file of recordFiles) {
        const rel = relative(join(opLogDir, "records"), file);
        const kind = rel.split("/")[0] as RecordKind;
        const bytes = new TextEncoder().encode((await readFile(file, "utf8")).trimEnd());
        await store.placeMany([{ kind, bytes }]);
      }

      const requestFiles = (await readdir(join(opLogDir, "requests"))).filter((name) => name.endsWith(".request.json"));
      expect(requestFiles.length).toBeGreaterThan(0);

      for (const requestFile of requestFiles) {
        const requestPath = join(opLogDir, "requests", requestFile);
        const responsePath = requestPath.replace(/\.request\.json$/, ".response.json");
        const request = JSON.parse(await readFile(requestPath, "utf8")) as RecordedRequest;
        const recordedResponseBytes = (await readFile(responsePath, "utf8")).trimEnd();

        const descriptor = REGISTRY.get(`${request.operation}@${request.version}`);
        expect(descriptor, `registry entry for ${request.operation}@${request.version}`).toBeDefined();

        const output = await runHandler(descriptor!, request.input, {
          core: MUSAI_CORE,
          workspace,
          scope: "default",
          mode: "perform",
          now,
        });
        const replayedBytes = new TextDecoder().decode(canonicalBytes(output));

        expect(replayedBytes).toBe(recordedResponseBytes);
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
