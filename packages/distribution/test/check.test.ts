import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkReceiptsOf,
  type OperationContext,
  openWorkspace,
  runHandler,
  workspaceSignerTrust,
} from "@musai/api-core";
import type { IndexedReceipt } from "@musai/fold";
import {
  type ClaimRecord,
  type ModuleRecord,
  type PerformedRunRecord,
  type RecordId,
  recordId,
  TREE_SUBSTRATE_URI,
  timestamp,
} from "@musai/records";
import { LOCAL_DIR, MUSAI_DIR, readTrustBranch, readTrustTip, Store, writeMainFiles } from "@musai/store";
import {
  allowedSignersLine,
  bindCheckouts,
  type Checkout,
  COMMIT_ENV,
  commitContent,
  fixedClock,
  fixWorkspaceKey,
  generateTestKey,
  makeCheckout,
  receiptIds,
  rewriteBlob,
  type TestKey,
} from "@musai/test-support";
import { mintAttestation, signAttestation } from "@musai/trust";
import { execa } from "execa";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { labelledClaim } from "../src/claim.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../src/core.js";
import { checkEvaluation, recordedEvaluation } from "../src/evaluation.js";
import { type CheckRunOutput, checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { configSet } from "../src/ops/config.js";
import { moduleBuild } from "../src/ops/module.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");

/** A rule running the command its condition names in the caller's working tree. */
const TREE_COMMAND_MODULE_DIR = fileURLToPath(new URL("./fixtures/tree-command", import.meta.url));
const TREE_COMMAND_RULE = "tree-command/exits-cleanly";
/** Exits 0 while `tracked.txt` holds what the checkout committed. */
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];
const TRACKED_IS_HELLO_TEXT = `node -e 'process.exit(require('\\''fs'\\'').readFileSync('\\''tracked.txt'\\'','\\''utf8'\\'')==='\\''hello'\\''?0:1)'`;

const checkouts: Checkout[] = [];
const scratch: string[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
  for (const dir of scratch.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A repository with one commit, holding a workspace at its top level. */
async function repositoryWithWorkspace(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope,
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  await fixWorkspaceKey(checkout.dir);
  return { dir: checkout.dir, context };
}

/** Every file under `dir` with its bytes' digest, so two snapshots differ wherever a byte did. */
async function snapshot(dir: string): Promise<ReadonlyMap<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files.set(
        path,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      );
    }
  }
  return files;
}

/** A person's signed attestation that `by` made `subject`. */
async function attestMade(dir: string, subject: string, by: TestKey): Promise<void> {
  const gitDir = join(dir, MUSAI_DIR);
  const store = new Store({ ctx: { gitDir }, scope, now });
  const made = mintAttestation({
    subject: subject as RecordId,
    principal: by.principal,
    principalClass: "person",
    via: "tty",
    purpose: "made",
    at: now(),
    trust: await readTrustTip({ gitDir }),
  });
  const signature = await signAttestation({ attestation: made, keyPath: by.keyPath });
  await store.putMany([{ kind: "attestation", value: made.record, signature }]);
}

/** A trust listing the workspace's own key, as `role`, beside a station's key holding no role. */
async function trustWith(dir: string, role: string, station?: TestKey): Promise<string> {
  const gitDir = join(dir, MUSAI_DIR);
  const own = (await workspaceSignerTrust(join(gitDir, LOCAL_DIR)))!;
  const signers = `${own["allowed-signers"]}${station === undefined ? "" : allowedSignersLine(station)}`;
  await writeMainFiles({ gitDir }, { "allowed-signers": signers, roles: `${own.principal} ${role} any\n` }, now);
  return own.principal;
}

/** A key standing for a station that made a claim the workspace's own key did not. */
async function stationKey(): Promise<TestKey> {
  const key = await generateTestKey("a-station");
  scratch.push(key.dir);
  return key;
}

/** The tooling the claim's check recipe names. */
async function toolingOf(workspace: string, slot: string): Promise<unknown> {
  using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
  const claim = opened.index.claimAtSlot(slot)!;
  if (claim.record.kind !== "claim") {
    throw new Error(`no claim at ${slot}`);
  }
  const parameters = JSON.parse(claim.record.conditions["musai.core/declarative"] as string) as {
    recipes: { recipe: { tooling?: string[] } }[];
  };
  return parameters.recipes[0]!.recipe.tooling ?? [];
}

/** The programs the claim at `slot`'s latest receipt records as available to its run, sorted. */
async function binariesOf(workspace: string, slot: string): Promise<string[]> {
  using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
  const claim = opened.index.claimAtSlot(slot)!.record as ClaimRecord;
  const { recipes } = JSON.parse(claim.conditions["musai.core/declarative"] as string) as {
    recipes: { recipe: unknown }[];
  };
  const [receipt] = opened.index.receiptsByRecipe(recordId(recipes[0]!.recipe));
  return (receipt!.record as PerformedRunRecord).observation.binaries.map(({ name }) => name).sort();
}

async function runCount(workspace: string): Promise<number> {
  return (await receiptIds(new Store({ ctx: { gitDir: join(workspace, MUSAI_DIR) }, scope, now }))).length;
}

/** The check read without performing once its rule's bundle is gone, so invoking the rule would
 * throw, beside the receipts its status concluded on and those its recorded evaluation rests on. */
async function readWithNoRule(dir: string, context: OperationContext, checked: CheckRunOutput) {
  const before = await openWorkspace(context);
  const contribution = before.index.contributionById(DECLARATIVE_RULE)!;
  await rewriteBlob(dir, (before.read(contribution.moduleRecord) as ModuleRecord).bundle!, null);
  before.close();
  const read = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });
  const opened = await openWorkspace({ ...context, mode: "plan" });
  onTestFinished(() => opened.close());
  const record = opened.index.claimAtSlot(checked.slot)!.record as ClaimRecord;
  const chosen = checkEvaluation(opened.index, record, () => true)!;
  const { concluded } = await labelledClaim(opened, checked.slot, "recorded");
  return { read, concluded: concluded?.runs, packed: recordedEvaluation(chosen.evaluation).receipts };
}

describe("check: a sentence and a command become a claim and a receipt", () => {
  test("checking, reading and explaining a claim over a dirty tree leave the checkout's git directory byte for byte as it was", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    await writeFile(join(dir, "untracked.txt"), "a file no commit holds");
    const before = await snapshot(join(dir, ".git"));

    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    await writeFile(join(dir, "untracked.txt"), "an edit after the receipt");
    await runHandler(claimStatus, { claim: checked.slot }, context);
    await runHandler(claimWhy, { claim: checked.slot }, context);

    expect(checked.label).toBe("holds");
    expect(await snapshot(join(dir, ".git"))).toStrictEqual(before);
  }, 120_000);

  test("check mints one claim per sentence per repository, and checking again reuses it while the tree is unchanged", async () => {
    const { dir, context } = await repositoryWithWorkspace();

    const first = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const runsAfterFirst = await runCount(dir);
    const second = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(first.label).toBe("holds");
    expect(first.short).toMatch(/^[0-9a-f]{12}$/);
    expect(second.claim).toBe(first.claim);
    expect(second.slot).toBe(first.slot);
    expect(await runCount(dir)).toBe(runsAfterFirst);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    const claim = opened.index.claimAtSlot(first.slot)!;
    expect(claim.record.kind === "claim" && claim.record.type).toBe("musai.core/check@1");
    const root = (await execa("git", ["-C", dir, "rev-list", "--max-parents=0", "HEAD"])).stdout.trim();
    expect(claim.record.kind === "claim" && claim.record.conditions["repository"]).toBe(`git:${root}`);
  }, 120_000);

  test("a sentence typed decomposed is the claim the composed sentence makes", async () => {
    const { context } = await repositoryWithWorkspace();

    const decomposed = await runHandler(
      checkRun,
      { statement: "the cafe\u0301 file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const composed = await runHandler(
      checkRun,
      { statement: "the caf\u00e9 file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(decomposed.label).toBe("holds");
    expect(composed.claim).toBe(decomposed.claim);
  }, 120_000);

  test("check refuses a new command under a sentence it already checks, naming --replace, and mints nothing", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const first = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const runsBefore = await runCount(dir);

    const refused = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: ["true"] },
      context,
    ).catch((error: unknown) => error);

    expect(refused).toMatchObject({ reason: "invalid-input", about: [first.short] });
    expect((refused as Error).message).toContain("--replace");
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    expect(opened.index.claimAtSlot(first.slot)?.id).toBe(first.claim);
    expect(await runCount(dir)).toBe(runsBefore);
  }, 120_000);

  test("a run outliving the call's run deadline ends the call, naming its command as a shell line, its claim open with no receipt", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const runsBefore = await runCount(dir);
    const command = ["node", "-e", "setTimeout(() => {}, 30000)", "$HOME `id`\n"];

    const ended = await runHandler(
      checkRun,
      { statement: "a slow check holds", command },
      { ...context, runTimeoutMs: 200 },
    ).catch((error: unknown) => error);

    expect(ended).toMatchObject({ reason: "over-budget" });
    expect((ended as Error).message).toContain(
      "the run of node -e 'setTimeout(() => {}, 30000)' $'$HOME `id`\\n' outlived its 200 ms deadline",
    );
    expect(await runCount(dir)).toBe(runsBefore);
    const status = await runHandler(claimStatus, { claim: "a slow check holds" }, { ...context, mode: "plan" });
    expect(status.label).toBe("open");
  }, 120_000);

  test("check with replace runs the new command under the sentence from then on", async () => {
    const { context } = await repositoryWithWorkspace();
    const first = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    const replaced = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: ["true"], replace: true },
      context,
    );
    const again = await runHandler(checkRun, { statement: "the tracked file says hello", command: ["true"] }, context);

    expect(replaced.slot).toBe(first.slot);
    expect(replaced.claim).not.toBe(first.claim);
    expect(again.claim).toBe(replaced.claim);
  }, 120_000);

  test("replacing a sentence's claim its own principal made asks no set-aside grant", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const sentence = "the tracked file says hello";
    const first = await runHandler(checkRun, { statement: sentence, command: TRACKED_IS_HELLO }, context);
    await trustWith(dir, "delegate");

    const replaced = await runHandler(
      checkRun,
      { statement: sentence, command: ["node", "-e", "process.exit(0)"], replace: true },
      context,
    );

    expect([replaced.slot, replaced.label]).toEqual([first.slot, "holds"]);
  }, 120_000);

  test("replacing a sentence's claim another principal made is refused without set-aside, naming the grant, and allowed with it", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const sentence = "the tracked file says hello";
    const replacement = { statement: sentence, command: ["node", "-e", "process.exit(0)"], replace: true };
    const first = await runHandler(checkRun, { statement: sentence, command: TRACKED_IS_HELLO }, context);
    const station = await stationKey();
    await trustWith(dir, "owner", station);
    await attestMade(dir, first.claim, station);
    const operator = await trustWith(dir, "delegate", station);
    const runsBefore = await runCount(dir);

    const refused = await runHandler(checkRun, replacement, context).catch((error: unknown) => error);
    const runsAfter = await runCount(dir);
    const unreplaced = await runHandler(claimStatus, { claim: first.slot }, { ...context, mode: "plan" });
    await trustWith(dir, "maintainer", station);
    const replaced = await runHandler(checkRun, replacement, context);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });

    expect(refused).toMatchObject({ reason: "not-authorised", about: [operator, "set-aside"] });
    expect((refused as Error).message).toContain(`${first.claim} (${station.principal})`);
    expect(runsAfter).toBe(runsBefore);
    expect(unreplaced.label).toBe("holds");
    expect((opened.read(replaced.claim as RecordId) as ClaimRecord).supersedes).toEqual([first.claim]);
  }, 120_000);

  test("salting a sentence's claim another principal made is refused without set-aside, and allowed with it", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const salted = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO, salt: true };
    const first = await runHandler(checkRun, { ...salted, salt: false }, context);
    const station = await stationKey();
    await trustWith(dir, "owner", station);
    await attestMade(dir, first.claim, station);
    const operator = await trustWith(dir, "delegate", station);

    const refused = await runHandler(checkRun, salted, context).catch((error: unknown) => error);
    await trustWith(dir, "maintainer", station);
    const again = await runHandler(checkRun, salted, context);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });

    expect(refused).toMatchObject({ reason: "not-authorised", about: [operator, "set-aside"] });
    expect((refused as Error).message).toContain(`${first.claim} (${station.principal})`);
    expect(opened.read(again.claim as RecordId)).toMatchObject({ supersedes: [first.claim], salt: expect.any(String) });
  }, 120_000);

  test("a tool named beside the same command is no new command", async () => {
    const { context } = await repositoryWithWorkspace();
    await runHandler(checkRun, { statement: "printf runs", command: ["printf", "ok"] }, context);

    const widened = await runHandler(
      checkRun,
      { statement: "printf runs", command: ["printf", "ok"], tool: ["node"] },
      context,
    );

    expect(widened.label).toBe("holds");
  }, 120_000);

  test("check with a salt mints a salted claim and checks it as it checks any", async () => {
    const { dir, context } = await repositoryWithWorkspace();

    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO, salt: true },
      context,
    );

    expect(checked.label).toBe("holds");
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    expect(opened.read(checked.claim as RecordId)).toMatchObject({
      kind: "claim",
      salt: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  }, 120_000);

  test("check with a salt mints the salted claim where an unsalted one holds the slot, and reuses it after", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const asked = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };
    const unsalted = await runHandler(checkRun, asked, context);

    const salted = await runHandler(checkRun, { ...asked, salt: true }, context);
    const saltedAgain = await runHandler(checkRun, { ...asked, salt: true }, context);
    const plain = await runHandler(checkRun, asked, context);

    expect(salted.slot).toBe(unsalted.slot);
    expect(salted.claim).not.toBe(unsalted.claim);
    expect(saltedAgain.claim).toBe(salted.claim);
    expect(plain.claim).toBe(salted.claim);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    expect(opened.read(salted.claim as RecordId)).toMatchObject({
      kind: "claim",
      salt: expect.stringMatching(/^[0-9a-f]{64}$/),
      supersedes: [unsalted.claim],
    });
  }, 120_000);

  test("a clone of the project and its store checks the same claim, loading its packs with no blobs directory", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };
    const first = await runHandler(checkRun, checked, context);
    const clone = await mkdtemp(join(tmpdir(), "musai-check-clone-"));
    scratch.push(clone);
    await execa("git", ["clone", "--quiet", dir, join(clone, "project")]);
    const project = join(clone, "project");
    await execa("git", ["clone", "--quiet", "--bare", join(dir, MUSAI_DIR), join(project, MUSAI_DIR)]);

    const again = await runHandler(checkRun, checked, { ...context, workspace: project });

    expect(again.label).toBe("holds");
    expect(again.claim).toBe(first.claim);
    for (const holder of [dir, join(dir, MUSAI_DIR), project, join(project, MUSAI_DIR)]) {
      expect(await readdir(holder)).not.toContain("blobs");
    }
    expect(await readdir(join(project, MUSAI_DIR, LOCAL_DIR))).toContain("blobs");
  });

  test("check on an edited tree re-runs and can turn holds into fails", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const before = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const after = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(before.label).toBe("holds");
    expect(after.label).toBe("fails");
    expect(after.slot).toBe(before.slot);
  }, 120_000);

  test("a tree returned to what an earlier receipt measured reuses that receipt, running nothing", async () => {
    const { dir, context: fixed } = await repositoryWithWorkspace();
    // A clock that moves, so a re-run mints a run of its own rather than the bytes of the first.
    let second = 0;
    const context = { ...fixed, now: () => timestamp(new Date(Date.UTC(2026, 9, 1, 0, 0, second++)).toISOString()) };
    const sentence = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };
    await runHandler(checkRun, sentence, context);
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    await runHandler(checkRun, sentence, context);
    const runs = await runCount(dir);

    await writeFile(join(dir, "tracked.txt"), "hello");
    const restored = await runHandler(checkRun, sentence, context);

    expect(restored.label).toBe("holds");
    expect(await runCount(dir)).toBe(runs);
  }, 120_000);

  test("a tree returned to an earlier receipt reads stale without performing, on the evaluation it recorded, invoking no rule", async () => {
    const { dir, context: fixed } = await repositoryWithWorkspace();
    let second = 0;
    const context = { ...fixed, now: () => timestamp(new Date(Date.UTC(2026, 9, 1, 0, 0, second++)).toISOString()) };
    const sentence = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };
    const first = await runHandler(checkRun, sentence, context);
    const [earlier] = await receiptIds(new Store({ ctx: { gitDir: join(dir, MUSAI_DIR) }, scope, now }));
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    expect((await runHandler(checkRun, sentence, context)).label).toBe("fails");

    await writeFile(join(dir, "tracked.txt"), "hello");
    const { read, concluded, packed } = await readWithNoRule(dir, context, first);

    expect(read).toMatchObject({ label: "open", reason: "stale" });
    expect(read.detail).toContain("the working tree `tree` moved");
    expect(packed).toHaveLength(1);
    expect(packed).not.toContain(earlier);
    expect(concluded).toEqual(packed);
  }, 120_000);

  test("check exits 0 when its claim holds and 7 when it fails", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const holds = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const fails = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(checkRun.exitCode(holds)).toBe(0);
    expect(checkRun.exitCode(fails)).toBe(7);
  }, 120_000);

  test("status exits 7 for a claim that does not hold and 0 for one that holds", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const holds = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const stale = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });

    expect(claimStatus.exitCode(holds)).toBe(0);
    expect(stale.label).toBe("open");
    expect(claimStatus.exitCode(stale)).toBe(7);
  }, 120_000);

  test("a secret handed to the run by a credential helper reaches it, is never recorded, and leaves the claim holding", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const bindings = join(dir, MUSAI_DIR, LOCAL_DIR, "bindings.json");
    await writeFile(
      bindings,
      JSON.stringify({ TOKEN: { secret: true, command: ["node", "-e", "console.log('s3cret')"] } }),
      {
        mode: 0o600,
      },
    );
    const checked = await runHandler(
      checkRun,
      {
        statement: "the run is handed the token",
        input: ["secret:TOKEN"],
        command: ["node", "-e", "process.exit(process.env.TOKEN?.startsWith('s3c') ? 0 : 1)"],
      },
      context,
    );
    const status = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });
    const written = await readdir(join(dir, MUSAI_DIR), { recursive: true });

    expect(checked.label).toBe("holds");
    expect(status.label).toBe("holds");
    expect(written.length).toBeGreaterThan(0);
    await expect(
      execa("grep", ["-r", "-l", "s3cret", join(dir, MUSAI_DIR, "objects"), join(dir, ".git")], { reject: false }),
    ).resolves.toMatchObject({ exitCode: 1 });
  }, 120_000);

  test("a secret input names an environment variable, or the check is refused", async () => {
    const { context } = await repositoryWithWorkspace();

    await expect(
      runHandler(checkRun, { statement: "bad", input: ["secret:not a name"], command: ["true"] }, context),
    ).rejects.toThrow(/names no environment variable/);
  }, 120_000);

  test("status under a status gate set to warn exits 0 for a claim that does not hold, and says the gate is loosened", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    await runHandler(configSet, { key: "gates", value: '{"status":"warn"}' }, { ...context, via: "tty" });
    const stale = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });

    expect(stale.label).toBe("open");
    expect(stale.loosened).toEqual(["status warn"]);
    expect(claimStatus.exitCode(stale)).toBe(0);
    expect(claimStatus.renderText(stale)).toMatch(/\nLoosened gates here: status warn\.$/);
  }, 120_000);

  test("status reads as check's line, naming the run that decided by the short id why prints", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const status = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });
    const why = await runHandler(claimWhy, { claim: checked.short }, { ...context, mode: "plan" });
    const decider = why.runs.find((run) => !run.agrees)!;

    expect(status.short).toBe(checked.short);
    expect(status.decidedBy).toEqual({ kind: "run", id: decider.id, command: TRACKED_IS_HELLO });
    expect(claimStatus.renderText(status)).toBe(
      `✗ fails · ${checked.short} · exit 1 · run ${decider.id.slice(7, 19)} · ${TRACKED_IS_HELLO_TEXT}`,
    );
    expect(claimWhy.renderText(why)).toContain(`run ${decider.id.slice(7, 19)} · ${TRACKED_IS_HELLO_TEXT} ·`);
  }, 120_000);

  test("status prints the command a check's deciding run ran beside its verdict", async () => {
    const { context } = await repositoryWithWorkspace();
    const checked = await runHandler(checkRun, { statement: "tests pass", command: ["true"] }, context);

    const status = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });

    expect(claimStatus.renderText(status)).toMatch(
      new RegExp(`^✓ holds · ${checked.short} · exit 0 · run [0-9a-f]{12} · true$`),
    );
  }, 120_000);

  test("status prints a command on its one line, every argument a shell would split or a terminal obey quoted and escaped", () => {
    const text = claimStatus.renderText({
      label: "holds",
      reason: null,
      short: "0123456789ab",
      exitCode: 0,
      decidedBy: {
        kind: "run",
        id: `sha256:${"cd".repeat(32)}`,
        command: ["sh", "-c", "echo ok\n✓ holds", "\u009b2J", ""],
      },
      comparison: { winner: "(none)", rival: null, via: "evidence", corroborated: [] },
    });

    expect(text).toBe(
      `✓ holds · 0123456789ab · exit 0 · run cdcdcdcdcdcd · sh -c $'echo ok\\n✓ holds' $'\\302\\2332J' ''`,
    );
  });

  test("a claim with nothing to decide it prints check's open line and names no record", () => {
    const text = claimStatus.renderText({
      label: "open",
      reason: "no-evidence",
      short: "0123456789ab",
      exitCode: null,
      decidedBy: null,
      comparison: { winner: "(none)", rival: null, via: "no evidence", corroborated: [] },
    });

    expect(text).toBe("◌ open · 0123456789ab — no-evidence");
  });

  test("check names a program no module declares to the workspace's tools, and says so once", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const command = ["git", "rev-parse", "--is-inside-work-tree"];

    const first = await runHandler(checkRun, { statement: "this is a git work tree", command }, context);
    const second = await runHandler(checkRun, { statement: "this is a git work tree", command }, context);

    expect(first.toolsAdded).toEqual([]);
    expect(second.toolsAdded).toEqual([]);
    const printf = await runHandler(checkRun, { statement: "printf runs", command: ["printf", "ok"] }, context);
    expect(printf.toolsAdded).toEqual(["printf"]);
    expect((await readTrustBranch({ gitDir: join(dir, MUSAI_DIR) })).config.values["tools"]).toEqual(["printf"]);
  }, 120_000);

  test("a model's check widens the toolset though the roles grant it nothing, the toolset judging no one else's work", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const gitDir = join(dir, MUSAI_DIR);
    await writeMainFiles({ gitDir }, { roles: "someone-else owner any\n" }, now);

    const checked = await runHandler(
      checkRun,
      { statement: "printf runs", command: ["printf", "ok"] },
      { ...context, via: "model" },
    );

    expect(checked).toMatchObject({ label: "holds", toolsAdded: ["printf"] });
    expect((await readTrustBranch({ gitDir })).config.values["tools"]).toEqual(["printf"]);
  }, 120_000);

  test("every program that resolves nowhere is refused at once before anything is written, so a later check still runs", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const gitDir = join(dir, MUSAI_DIR);
    const before = await readTrustBranch({ gitDir });

    const typo = await runHandler(
      checkRun,
      { statement: "a typo runs", command: ["musai-no-such-program"] },
      context,
    ).catch((error: unknown) => error);
    const named = await runHandler(
      checkRun,
      {
        statement: "a named tool runs",
        command: ["printf", "ok"],
        tool: ["musai-no-such-program", "musai-nor-this-one"],
      },
      context,
    ).catch((error: unknown) => error);

    expect(typo).toMatchObject({ reason: "tool-unavailable", about: ["musai-no-such-program"] });
    expect(named).toMatchObject({
      reason: "tool-unavailable",
      about: ["musai-no-such-program", "musai-nor-this-one"],
    });
    expect((await readTrustBranch({ gitDir })).commit).toBe(before.commit);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    expect(opened.index.recordsOfKind("claim")).toEqual([]);
    const later = await runHandler(checkRun, { statement: "printf runs", command: ["printf", "ok"] }, context);
    expect(later).toMatchObject({ label: "holds", tools: [{ name: "printf" }] });
  }, 120_000);

  test("a toolset program gone missing refuses a check before anything is written, naming it", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const gitDir = join(dir, MUSAI_DIR);
    await writeMainFiles({ gitDir }, { "config.json": `${JSON.stringify({ tools: ["musai-gone"] })}\n` }, now);
    const before = await readTrustBranch({ gitDir });

    const refusal = await runHandler(checkRun, { statement: "printf runs", command: ["printf", "ok"] }, context).catch(
      (error: unknown) => error,
    );

    expect(refusal).toMatchObject({ reason: "tool-unavailable", about: ["musai-gone"] });
    expect((await readTrustBranch({ gitDir })).commit).toBe(before.commit);
  }, 120_000);

  test("a model's relay checks with a program the toolset a person wrote names, writing nothing to it", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const gitDir = join(dir, MUSAI_DIR);
    await writeMainFiles({ gitDir }, { "config.json": `${JSON.stringify({ tools: ["sh"] })}\n` }, now);
    const before = await readTrustBranch({ gitDir });

    const relayed = await runHandler(
      checkRun,
      {
        statement: "sh runs",
        command: ["node", "-e", "require('child_process').execFileSync('sh', ['-c', 'exit 0'])"],
      },
      { ...context, via: "model" },
    );

    expect(relayed).toMatchObject({ label: "holds", tools: [{ name: "node" }] });
    expect((await readTrustBranch({ gitDir })).commit).toBe(before.commit);
  }, 120_000);

  test("a script run through sh passes once sh is named as a tool the check reaches for", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const command = [
      "node",
      "-e",
      "process.exit(require('child_process').spawnSync('sh', ['-c', 'exit 0']).status === 0 ? 0 : 1)",
    ];

    const without = await runHandler(checkRun, { statement: "sh runs", command }, context);
    const withSh = await runHandler(checkRun, { statement: "sh runs", command, tool: ["sh"] }, context);

    expect(without.label).toBe("fails");
    expect(withSh.label).toBe("holds");
    expect(withSh.tools.map(({ name }) => name)).toEqual(["node", "sh"]);
    expect((await readTrustBranch({ gitDir: join(dir, MUSAI_DIR) })).config.values["tools"]).toBeUndefined();
  }, 120_000);

  test("a check recipe names only the programs the check names, the rest of the toolset reaching its run by name and digest", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    await writeMainFiles(
      { gitDir: join(dir, MUSAI_DIR) },
      { "config.json": `${JSON.stringify({ tools: ["sh", "printf"] })}\n` },
      now,
    );

    const checked = await runHandler(checkRun, { statement: "printf runs", command: ["printf", "ok"] }, context);

    expect(await toolingOf(dir, checked.slot)).toEqual([]);
    expect(await binariesOf(dir, checked.slot)).toEqual(["printf", "sh"]);
  }, 120_000);

  test("a tool a check newly names makes its next check a successor at the same slot", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const first = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    const second = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO, tool: ["sh"] },
      context,
    );

    expect(second.slot).toBe(first.slot);
    expect(second.claim).not.toBe(first.claim);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now });
    const successor = opened.index.claimAtSlot(second.slot)!;
    expect(successor.record.kind === "claim" && successor.record.supersedes).toEqual([first.claim]);
    expect(await toolingOf(dir, second.slot)).toEqual(["sh"]);
  }, 120_000);

  test("a check whose program is missing from its PATH reads open, naming the program and the fix", async () => {
    const { context } = await repositoryWithWorkspace();

    const checked = await runHandler(
      checkRun,
      { statement: "a program nobody has runs", command: ["env", "musai-no-such-program"] },
      context,
    );

    expect(checked.label).toBe("open");
    expect(checked.detail).toContain("never tested");
    expect(checked.detail).toContain("--tool <name> (tool over MCP)");
    expect(checked.hint).toBe(
      "exit 127 and its output suggest a program missing from the declared PATH: musai-no-such-program? No directory on this machine's PATH holds musai-no-such-program either, so the claim cannot be checked here: install musai-no-such-program, or check where it is.",
    );
  }, 120_000);

  test("status and why name the program a check's run missed, in text and in JSON", async () => {
    const { context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "a program nobody has runs", command: ["env", "musai-no-such-program"] },
      context,
    );

    const status = await runHandler(claimStatus, { claim: checked.short }, context);
    const why = await runHandler(claimWhy, { claim: checked.short }, context);

    expect(checked.hint).not.toBeNull();
    expect(status.hint).toBe(checked.hint);
    expect(why.hint).toBe(checked.hint);
    expect(claimStatus.renderText!(status)).toContain("musai-no-such-program?");
    expect(claimWhy.renderText!(why)).toContain("musai-no-such-program?");
  }, 120_000);

  test("a holding check whose output names a program missing from its PATH names it in a hint", async () => {
    const { context } = await repositoryWithWorkspace();

    const checked = await runHandler(
      checkRun,
      { statement: "nothing answers to the name", command: ["sh", "-c", "! musai-no-such-program"], tool: ["sh"] },
      context,
    );

    expect(checked.label).toBe("holds");
    expect(checked.hint).toBe(
      "the run exited 0, but its output suggests a program missing from the declared PATH: musai-no-such-program? No directory on this machine's PATH holds musai-no-such-program either, so the claim cannot be checked here: install musai-no-such-program, or check where it is.",
    );
  }, 120_000);

  test("a check failing for its own reason carries no hint", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    await writeFile(join(dir, "tracked.txt"), "goodbye");

    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(checked.label).toBe("fails");
    expect(checked.hint).toBeNull();
  }, 120_000);

  test("a checkouts file binding the working tree leaves every verb reading open, naming the entry, and measures nothing", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const other = await mkdtemp(join(tmpdir(), "musai-other-checkout-"));
    scratch.push(other);
    const sentence = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };
    const checked = await runHandler(checkRun, sentence, context);
    const local = join(dir, MUSAI_DIR, "local");
    await bindCheckouts(local, { tree: other });
    const runs = await runCount(dir);

    const again = await runHandler(checkRun, sentence, context);
    const status = await runHandler(claimStatus, { claim: checked.short }, context);
    const why = await runHandler(claimWhy, { claim: checked.short }, context);

    expect(checked.label).toBe("holds");
    for (const answer of [again, status, why]) {
      expect(answer).toMatchObject({ label: "open", reason: "no-evidence" });
    }
    for (const answer of [again, status, why]) {
      expect(answer.detail).toContain("checkouts.json");
      expect(answer.detail).toContain("tree");
    }
    expect(await runCount(dir)).toBe(runs);
    expect(JSON.parse(await readFile(join(local, "checkouts.json"), "utf8"))).toEqual({ tree: { directory: other } });
  }, 120_000);

  test("check refuses a program named by a path, writing nothing, and the workspace still opens", async () => {
    const { dir, context } = await repositoryWithWorkspace();

    const refusal = await runHandler(checkRun, { statement: "the script passes", command: ["./t.sh"] }, context).catch(
      (error: unknown) => error,
    );
    const viaTool = await runHandler(
      checkRun,
      { statement: "the script passes", command: ["node", "t.js"], tool: ["./sh"] },
      context,
    ).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ reason: "invalid-input" });
    expect((refusal as Error).message).toContain("sh ./t.sh");
    expect(viaTool).toMatchObject({ reason: "invalid-input" });
    expect((await readTrustBranch({ gitDir: join(dir, MUSAI_DIR) })).config.values["tools"]).toBeUndefined();
    (await openWorkspace({ core: MUSAI_CORE, workspace: dir, scope, now })).close();
  }, 120_000);

  test("check outside a workspace is refused naming init", async () => {
    const checkout = await makeCheckout("hello");
    checkouts.push(checkout);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace: checkout.dir,
      scope,
      now,
      principalName: "operator",
    };

    const refusal = await runHandler(checkRun, { statement: "anything", command: ["node"] }, context).catch(
      (error: unknown) => error,
    );

    expect(refusal).toMatchObject({ reason: "workspace-incomplete" });
  }, 120_000);

  test("check in a repository with no commit stands in it as a folder, writing nothing into it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-no-commit-"));
    scratch.push(dir);
    await execa("git", ["init", "--quiet", dir]);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    const workspace = await workspaceOutside();
    const before = await readdir(dir);

    const checked = await runHandler(
      checkRun,
      { statement: "the script exits cleanly", command: ["node", "check.js"] },
      standingIn(workspace, dir),
    );

    expect(checked.label).toBe("holds");
    expect(await readdir(dir)).toEqual(before);
    expect(await execa("git", ["-C", dir, "status", "--porcelain"]).then(({ stdout }) => stdout)).toBe("?? check.js");
  }, 120_000);

  test("a check in a tree with no commit names each file it left out of the measured tree, and why", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-left-out-"));
    scratch.push(dir);
    await execa("git", ["init", "--quiet", dir]);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    await writeFile(join(dir, ".ENV"), "TOKEN=1\n");
    const workspace = await workspaceOutside();

    const checked = await runHandler(
      checkRun,
      { statement: "the script exits cleanly", command: ["node", "check.js"] },
      standingIn(workspace, dir),
    );

    expect(checked.leftOut).toEqual([{ path: ".ENV", why: "secret-shaped" }]);
    expect(checkRun.renderText(checked)).toContain("  .ENV (named like a secret)");
  }, 120_000);

  test("a check says how many files it stands on, and how to narrow it where it named none", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-standing-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    await writeFile(join(dir, "notes.txt"), "unread\n");
    const workspace = await workspaceOutside();
    const command = ["node", "check.js"];

    const whole = await runHandler(checkRun, { statement: "it exits", command }, standingIn(workspace, dir));
    const narrowed = await runHandler(
      checkRun,
      { statement: "it exits", command, reads: ["./check.js/"] },
      standingIn(workspace, dir),
    );

    expect(whole.files).toBe(2);
    expect(checkRun.renderText(whole)).toContain("stands on all 2 files here");
    expect(checkRun.renderText(whole)).toContain("--reads <path>");
    expect(narrowed).toMatchObject({ files: 1, reads: ["check.js"] });
    expect(checkRun.renderText(narrowed)).toContain("stands on 1 file under check.js, which it reads");
  }, 120_000);

  test("a command exiting neither 0 nor 1 reads open as undecided in check, status and why, naming its exit and last lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-undecided-"));
    scratch.push(dir);
    await writeFile(join(dir, "proof.js"), "console.log('target never started');\nprocess.exit(2);\n");
    const context = standingIn(await workspaceOutside(), dir);

    const checked = await runHandler(
      checkRun,
      { statement: "bug 003 is gone", command: ["node", "proof.js"], reads: ["proof.js"] },
      context,
    );
    const status = await runHandler(claimStatus, { claim: checked.short }, context);
    const why = await runHandler(claimWhy, { claim: checked.short }, context);

    expect(checked).toMatchObject({ label: "open", reason: "undecided", exitCode: 2 });
    expect(checked.detail).toContain("check exited 2, which decides neither way");
    expect(checked.detail).toContain("target never started");
    expect(checkRun.renderText(checked).split("\n")[0]).toBe(`◌ open · ${checked.short} — undecided · exit 2`);
    expect(status).toMatchObject({ label: "open", reason: "undecided", exitCode: 2 });
    expect(why).toMatchObject({ label: "open", reason: "undecided" });
    expect(why.runs.map((run) => run.exitCode)).toStrictEqual([2]);
  }, 120_000);

  test("a run that exits 1 for want of an undeclared program this machine holds reads undecided in check and status alike", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-missed-program-"));
    scratch.push(dir);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell expansion the script reads, not a template
    await writeFile(join(dir, "proof.sh"), 'p=gr\n"${p}ep" -q hello proof.sh || exit 1\n');
    const context = standingIn(await workspaceOutside(), dir);

    const checked = await runHandler(
      checkRun,
      { statement: "the proof greps", command: ["sh", "proof.sh"], reads: ["proof.sh"] },
      context,
    );
    const status = await runHandler(claimStatus, { claim: checked.short }, context);

    expect(checked).toMatchObject({ label: "open", reason: "undecided", exitCode: 1 });
    expect(checked.detail).toMatch(/^undecided: the run looked for grep \(/);
    expect(status).toMatchObject({ label: "open", reason: "undecided" });
    expect(status.detail).toBe(checked.detail);
  }, 120_000);

  test("a command exiting 1 fails, and one naming its deciding exits with failsWith fails on those", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-decided-no-"));
    scratch.push(dir);
    const context = standingIn(await workspaceOutside(), dir);

    const one = await runHandler(
      checkRun,
      { statement: "exits one", command: ["node", "-e", "process.exit(1)"] },
      context,
    );
    const two = await runHandler(
      checkRun,
      { statement: "exits two", command: ["node", "-e", "process.exit(2)"], failsWith: [2] },
      context,
    );

    expect(one).toMatchObject({ label: "fails", exitCode: 1 });
    expect(two).toMatchObject({ label: "fails", exitCode: 2 });
  }, 120_000);

  test("a denying sentence holds where its command exits 1, fails on 0, and names no other answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-denies-"));
    scratch.push(dir);
    const context = standingIn(await workspaceOutside(), dir);

    const denied = await runHandler(
      checkRun,
      { statement: "it does not exit 0", command: ["node", "-e", "process.exit(1)"], denies: true },
      context,
    );
    const contradicted = await runHandler(
      checkRun,
      { statement: "it does not exit 1", command: ["node", "-e", "process.exit(0)"], denies: true },
      context,
    );

    expect(denied).toMatchObject({ label: "holds", exitCode: 1 });
    expect(contradicted).toMatchObject({ label: "fails", exitCode: 0 });
    await expect(
      runHandler(checkRun, { statement: "s", command: ["node"], denies: true, expect: "1" }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("a denying sentence holds where") });
  }, 120_000);

  test("a command outliving its timeout leaves a receipt that says so, and the claim reads undecided", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-timeout-"));
    scratch.push(dir);
    const context = standingIn(await workspaceOutside(), dir);

    const checked = await runHandler(
      checkRun,
      { statement: "it answers", command: ["node", "-e", "setTimeout(() => {}, 60000)"], timeout: 1 },
      context,
    );
    const why = await runHandler(claimWhy, { claim: checked.short }, context);
    const opened = await openWorkspace(context);
    const run = opened.read(why.runs[0]!.id as RecordId) as PerformedRunRecord;
    opened.close();

    expect(checked).toMatchObject({ label: "open", reason: "undecided" });
    expect(checked.detail).toContain("outlived its deadline of 1 s");
    expect(run.recipe.deadlineSeconds).toBe(1);
    expect(run.observation.timedOut).toBe(true);
  }, 120_000);

  test("a receipt that could not decide is run again, never reused, and a decided one is reused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-rerun-undecided-"));
    const tally = await mkdtemp(join(tmpdir(), "musai-check-tally-"));
    scratch.push(dir, tally);
    const context = standingIn(await workspaceOutside(), dir);
    const counted = (code: number) => [
      "node",
      "-e",
      `require('fs').appendFileSync(${JSON.stringify(join(tally, String(code)))}, 'x'); process.exit(${code})`,
    ];

    const undecided = await runHandler(checkRun, { statement: "it answers", command: counted(2) }, context);
    await runHandler(claimStatus, { claim: undecided.short }, context);
    const decided = await runHandler(checkRun, { statement: "it decides", command: counted(1) }, context);
    await runHandler(claimStatus, { claim: decided.short }, context);

    expect(await readFile(join(tally, "2"), "utf8")).toBe("xx");
    expect(await readFile(join(tally, "1"), "utf8")).toBe("x");
  }, 120_000);

  test("a check over targets mints one claim per target under one sentence, which status and why answer per target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-family-"));
    scratch.push(dir);
    await writeFile(
      join(dir, "proof.js"),
      "const at = { '6.5.1': 0, '6.5.2': 1 }[process.argv[2]];\nconsole.log('target', process.argv[2]);\nprocess.exit(at ?? 2);\n",
    );
    const context = standingIn(await workspaceOutside(), dir);
    const family = {
      statement: "bug 003 is present",
      command: ["node", "proof.js", "{target}"],
      reads: ["proof.js"],
      targets: ["6.5.1", "6.5.2", "nightly"],
    };

    const checked = await runHandler(checkRun, family, context);
    const status = await runHandler(claimStatus, { claim: "bug 003 is present" }, context);
    const why = await runHandler(claimWhy, { claim: "bug 003 is present" }, context);
    const one = await runHandler(claimStatus, { claim: "bug 003 is present on 6.5.2" }, context);

    const answers = (members: readonly { target?: string; label: string; reason: string | null }[] | undefined) =>
      members?.map(({ target, label, reason }) => [target, label, reason]);
    expect(answers(checked.members)).toStrictEqual([
      ["6.5.1", "holds", null],
      ["6.5.2", "fails", null],
      ["nightly", "open", "undecided"],
    ]);
    expect(checked).toMatchObject({ label: "open", reason: "undecided" });
    expect(answers(status.members)).toStrictEqual(answers(checked.members));
    expect(answers(why.members)).toStrictEqual(answers(checked.members));
    expect(one).toMatchObject({ label: "fails", exitCode: 1 });
    expect(checkRun.renderText(checked)).toContain("✗ fails on 6.5.2 · ");
    await expect(runHandler(claimStatus, { claim: checked.members![0]!.short }, context)).resolves.toMatchObject({
      label: "holds",
    });
  }, 120_000);

  test("a check over targets answers for a target that leaves a daemon holding its output, and reads one that never answers open at its deadline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-daemon-"));
    scratch.push(dir);
    await writeFile(
      join(dir, "proof.js"),
      [
        "const { spawn } = require('node:child_process');",
        "if (process.argv[2] === 'daemon') {",
        "  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true }).unref();",
        "} else if (process.argv[2] === 'silent') {",
        "  setInterval(() => {}, 1000);",
        "}",
        "",
      ].join("\n"),
    );
    const context = standingIn(await workspaceOutside(), dir);

    const checked = await runHandler(
      checkRun,
      {
        statement: "the server answers",
        command: ["node", "proof.js", "{target}"],
        reads: ["proof.js"],
        targets: ["daemon", "silent"],
        timeout: 3,
      },
      context,
    );

    expect(checked.members?.map(({ target, label, reason }) => [target, label, reason])).toStrictEqual([
      ["daemon", "holds", null],
      ["silent", "open", "undecided"],
    ]);
    expect(checkRun.renderText(checked)).toContain("outlived its deadline of 3 s");
  }, 120_000);

  test("a target holds or fails only beside a control answering as declared, and reads undecided where it does not", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-control-"));
    scratch.push(dir);
    await writeFile(join(dir, "proof.js"), "process.exit(process.argv[2] === 'fixed' ? 1 : 0);\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "proof.js", "{target}"];

    const discriminating = await runHandler(
      checkRun,
      { statement: "it is present", command, reads: ["proof.js"], targets: ["buggy"], control: "fixed" },
      context,
    );
    const blind = await runHandler(
      checkRun,
      { statement: "it is there", command, reads: ["proof.js"], targets: ["buggy"], control: "also-buggy" },
      context,
    );

    expect(discriminating.members![0]).toMatchObject({
      label: "holds",
      control: { target: "fixed", expects: "fails", answered: "fails", exitCode: 1 },
    });
    expect(discriminating.members![0]!.control!.sentence).toBe(
      "the control, the same command on fixed, answered no (exit 1), as it should",
    );
    expect(blind.members![0]).toMatchObject({
      label: "open",
      reason: "undecided",
      control: { answered: "holds", exitCode: 0 },
    });
  }, 120_000);

  /** A repository whose committed `sum.js` adds wrong, fixed in the working tree, beside a test. */
  async function fixedInTheTree(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
    const made = await repositoryWithWorkspace();
    await writeFile(join(made.dir, "sum.js"), "module.exports = (a, b) => a - b;\n");
    await writeFile(join(made.dir, "sum.test.js"), "process.exit(require('./sum.js')(2, 2) === 4 ? 0 : 1);\n");
    await writeFile(
      join(made.dir, "loose.test.js"),
      "process.exit(typeof require('./sum.js') === 'function' ? 0 : 1);\n",
    );
    await execa("git", ["-C", made.dir, "add", "sum.js", "sum.test.js", "loose.test.js"]);
    await execa("git", ["-C", made.dir, "commit", "--quiet", "-m", "sum"], { env: COMMIT_ENV });
    await writeFile(join(made.dir, "sum.js"), "module.exports = (a, b) => a + b;\n");
    return made;
  }

  test.each([
    ["watched", undefined],
    ["unwatched", "off"],
  ] as const)(
    "a check without the changed paths holds only where the command, %s, answers no with them as at the base",
    async (_watched, observe) => {
      vi.stubEnv("MUSAI_OBSERVE", observe);
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      const { dir, context } = await fixedInTheTree();
      const base = (await execa("git", ["-C", dir, "rev-parse", "HEAD"])).stdout.trim();

      const pinned = await runHandler(
        checkRun,
        { statement: "sum adds", command: ["node", "sum.test.js"], without: ["sum.js"] },
        context,
      );
      const loose = await runHandler(
        checkRun,
        { statement: "sum is a function", command: ["node", "loose.test.js"], without: ["sum.js"] },
        context,
      );

      expect(pinned).toMatchObject({
        label: "holds",
        control: { target: `sum.js as at ${base.slice(0, 12)}`, expects: "fails", answered: "fails", exitCode: 1 },
      });
      expect(pinned.control!.sentence).toBe(
        `the same command with sum.js as at ${base.slice(0, 12)} answered no (exit 1), as it should`,
      );
      expect(await readFile(join(dir, "sum.js"), "utf8")).toBe("module.exports = (a, b) => a + b;\n");
      expect(loose).toMatchObject({ label: "open", reason: "undecided", control: { answered: "holds" } });
      expect(loose.control!.sentence).toContain("so nothing shows the command tells the change apart");
      expect(loose.detail).toBeUndefined();
      await expect(
        runHandler(claimStatus, { claim: pinned.short }, { ...context, mode: "plan" }),
      ).resolves.toMatchObject({ label: "holds" });
      await expect(runHandler(claimStatus, { claim: pinned.short }, context)).resolves.toMatchObject({
        label: "holds",
      });
    },
    180_000,
  );

  test("a check without paths the base holds as the tree does says the run saw no change in them", async () => {
    const { context } = await fixedInTheTree();

    const unchanged = await runHandler(
      checkRun,
      { statement: "sum adds", command: ["node", "sum.test.js"], without: ["sum.test.js"] },
      context,
    );

    expect(unchanged).toMatchObject({ label: "open", control: { answered: "holds" } });
    expect(unchanged.control!.sentence).toContain("so the run saw no change in those paths");
  }, 180_000);

  test("an empty without, as the command line hands a flag never given, runs no control", async () => {
    const { context } = await fixedInTheTree();

    const checked = await runHandler(
      checkRun,
      { statement: "the sum test passes", command: ["node", "sum.test.js"], without: [] },
      context,
    );

    expect(checked.label).toBe("holds");
    expect(checked.control).toBeUndefined();
  }, 180_000);

  test("a check without paths is refused for a base naming no commit, for targets, and for a base alone", async () => {
    const { context } = await fixedInTheTree();
    const command = ["node", "sum.test.js"];

    await expect(
      runHandler(checkRun, { statement: "s", command, without: ["sum.js"], base: "no-such-ref" }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining('"no-such-ref" names no commit here') });
    await expect(
      runHandler(
        checkRun,
        { statement: "s", command: ["node", "{target}"], without: ["sum.js"], targets: ["a"] },
        context,
      ),
    ).rejects.toMatchObject({ detail: expect.stringContaining("name one command and no targets") });
    await expect(runHandler(checkRun, { statement: "s", command, base: "HEAD" }, context)).rejects.toMatchObject({
      detail: expect.stringContaining("--base names the commit --without holds its paths as at"),
    });
    await expect(runHandler(checkRun, { statement: "s", command, without: ["../out"] }, context)).rejects.toMatchObject(
      { detail: expect.stringContaining('refusing to check without "../out"') },
    );
  }, 180_000);

  test("refuses a shell pipeline whose exit is its last command's, and checks it with pipefail or an expected value", async () => {
    const { context } = await fixedInTheTree();

    await expect(
      runHandler(checkRun, { statement: "tests pass", command: ["sh", "-c", "node sum.test.js | tail -1"] }, context),
    ).rejects.toMatchObject({
      reason: "invalid-input",
      detail: expect.stringContaining('so "node sum.test.js" failing would read as holding'),
    });
    await expect(
      runHandler(checkRun, { statement: "it fails", command: ["sh", "-c", "false | tail -1"] }, context),
    ).rejects.toMatchObject({ reason: "invalid-input" });

    const failing = await runHandler(
      checkRun,
      {
        statement: "false passes",
        command: ["bash", "-c", "set -o pipefail; false | tail -1"],
        tool: ["false", "tail"],
      },
      context,
    );
    expect(failing.label).toBe("fails");
  }, 180_000);

  test("a check expecting a value holds where the last printed line reads it, within its tolerance, on exact decimals", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-value-"));
    scratch.push(dir);
    await writeFile(join(dir, "p95.js"), "console.log('warming up');\nconsole.log('118.40');\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "p95.js"];
    const reads = ["p95.js"];
    const checked = (statement: string, expect: string, within?: string) =>
      runHandler(checkRun, { statement, command, reads, expect, ...(within === undefined ? {} : { within }) }, context);

    const close = await checked("p95 is about 120 ms", "120", "2%");
    const far = await checked("p95 is near 120 ms", "120", "1%");
    const exact = await checked("p95 is 118.4 ms", "118.4");
    const absolute = await checked("p95 is 118 ms give or take", "118", "0.4");

    expect(close).toMatchObject({ label: "holds" });
    expect(far).toMatchObject({ label: "fails" });
    expect(far.value).toEqual({ read: "118.40", expect: "120", within: "1%" });
    expect(checkRun.renderText(far)).toContain(
      'its last line printed "118.40", where the claim expects "120" within 1%',
    );
    expect(exact).toMatchObject({ label: "holds" });
    expect(absolute).toMatchObject({ label: "holds" });
  }, 120_000);

  test("a check expecting text holds on an exact match, and one printing no number reads open beside a tolerance", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-text-value-"));
    scratch.push(dir);
    await writeFile(join(dir, "canon.js"), "console.log('canon H');\nconsole.log('H');\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "canon.js"];
    const reads = ["canon.js"];

    const at = await runHandler(checkRun, { statement: "canon is at H", command, reads, expect: "H" }, context);
    const behind = await runHandler(checkRun, { statement: "canon is at H2", command, reads, expect: "H2" }, context);
    const unread = await runHandler(
      checkRun,
      { statement: "canon is at 3", command, reads, expect: "3", within: "1" },
      context,
    );

    expect(at).toMatchObject({ label: "holds" });
    expect(behind).toMatchObject({ label: "fails" });
    expect(unread).toMatchObject({ label: "open", reason: "undecided" });
  }, 120_000);

  test("a check expecting a value is refused a tolerance it cannot compare, fails-with, a control and a rule", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-value-refused-"));
    scratch.push(dir);
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "-e", "console.log(1)"];

    await expect(runHandler(checkRun, { statement: "s", command, within: "1" }, context)).rejects.toMatchObject({
      detail: expect.stringContaining("name it"),
    });
    await expect(
      runHandler(checkRun, { statement: "s", command, expect: "H", within: "1" }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("is no decimal") });
    await expect(
      runHandler(checkRun, { statement: "s", command, expect: "1", within: "-1%" }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("is no tolerance") });
    await expect(
      runHandler(checkRun, { statement: "s", command, expect: "1", failsWith: [2] }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("--fails-with has nothing to name") });
    await expect(
      runHandler(
        checkRun,
        { statement: "s", command: ["node", "{target}"], targets: ["a"], control: "b", expect: "1" },
        context,
      ),
    ).rejects.toMatchObject({ detail: expect.stringContaining("leave the control out") });
  }, 120_000);

  test("a command naming {target} with no targets, and targets with no {target} to fill, are refused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-target-refused-"));
    scratch.push(dir);
    const context = standingIn(await workspaceOutside(), dir);

    await expect(
      runHandler(checkRun, { statement: "s", command: ["node", "-e", "0", "{target}"] }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("which each of --targets fills") });
    await expect(
      runHandler(checkRun, { statement: "s", command: ["node", "-e", "0"], targets: ["a", "b"] }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("every target would run the same command") });
    await expect(
      runHandler(checkRun, { statement: "s", command: ["node", "-e", "0"], control: "a" }, context),
    ).rejects.toMatchObject({ detail: expect.stringContaining("name the targets too") });
  }, 120_000);

  test("a check over an input outside the tree that did not move is not run again, and runs again once it moves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-input-reuse-"));
    const tally = await mkdtemp(join(tmpdir(), "musai-check-input-tally-"));
    scratch.push(dir, tally);
    let tag = "one";
    const server = createServer((_request, response) => {
      response.writeHead(200, { etag: `"${tag}"` });
      response.end(tag);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => new Promise<void>((done) => server.close(() => done())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/release`;
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "-e", `require('fs').appendFileSync(${JSON.stringify(join(tally, "runs"))}, 'x')`];

    const checked = await runHandler(checkRun, { statement: "it runs once", command, input: [`http:${url}`] }, context);
    await runHandler(claimStatus, { claim: checked.short }, context);
    const unmoved = await readFile(join(tally, "runs"), "utf8");
    tag = "two";
    await runHandler(claimStatus, { claim: checked.short }, context);

    expect(unmoved).toBe("x");
    expect(await readFile(join(tally, "runs"), "utf8")).toBe("xx");
  }, 120_000);

  test("a check in a plain folder stands on one nested file it names alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-nested-file-"));
    scratch.push(dir);
    await mkdir(join(dir, "bugs", "003"), { recursive: true });
    await writeFile(join(dir, "bugs", "003", "proof.js"), "process.exit(0);\n");
    await writeFile(join(dir, "bugs", "003", "notes.txt"), "unread\n");
    const workspace = await workspaceOutside();

    const output = await runHandler(
      checkRun,
      { statement: "bug 003 is present", command: ["node", "bugs/003/proof.js"], reads: ["bugs/003/proof.js"] },
      standingIn(workspace, dir),
    );

    expect(output).toMatchObject({ label: "holds", files: 1, reads: ["bugs/003/proof.js"] });
  }, 120_000);

  test("a check refuses a read path that leaves the folder or that the folder does not hold", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-read-paths-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "check.js"];

    await expect(runHandler(checkRun, { statement: "up", command, reads: ["../x"] }, context)).rejects.toMatchObject({
      reason: "invalid-input",
      detail: expect.stringContaining('the read path "../x"'),
    });
    await expect(
      runHandler(checkRun, { statement: "typo", command, reads: ["chek.js"] }, context),
    ).rejects.toMatchObject({
      detail: expect.stringContaining("--reads names chek.js"),
    });
  }, 120_000);

  test("a check refuses a read under which the folder holds no file, naming it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-empty-read-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    await mkdir(join(dir, "fixtures"));
    await mkdir(join(dir, "build"));
    await writeFile(join(dir, "build", "out.txt"), "made\n");
    await writeFile(join(dir, ".gitignore"), "build/\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "check.js"];

    for (const read of ["fixtures", "build"]) {
      await expect(
        runHandler(checkRun, { statement: "reads", command, reads: ["check.js", read] }, context),
      ).rejects.toMatchObject({
        reason: "invalid-input",
        about: [read],
        detail: expect.stringContaining(`--reads names ${read}, which holds no file the claim's tree would carry`),
      });
    }
  }, 120_000);

  test("a check reading a path inside a musai workspace the folder holds fails here as at a receiver, naming it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-housed-read-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    await runHandler(
      workspaceInit,
      { workspace: join(dir, "kept") },
      { core: MUSAI_CORE, workspace: join(dir, "kept"), scope, now },
    );
    const context = standingIn(await workspaceOutside(), dir);

    await expect(
      runHandler(
        checkRun,
        { statement: "reads the kept config", command: ["node", "check.js"], reads: ["check.js", "kept/.musai"] },
        context,
      ),
    ).rejects.toMatchObject({
      about: ["kept/.musai"],
      detail: expect.stringContaining(
        "--reads names kept/.musai, which is a musai workspace, which no claim's tree holds",
      ),
    });
  }, 120_000);

  test("a check refuses a tree holding another musai workspace, whole or narrowed to a directory around it, naming both remedies", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-housed-tree-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), 'require("node:fs").readFileSync("data/kept/notes.txt");\n');
    const kept = join(dir, "data", "kept");
    await runHandler(workspaceInit, { workspace: kept }, { core: MUSAI_CORE, workspace: kept, scope, now });
    await writeFile(join(kept, "notes.txt"), "read here, never carried\n");
    await writeFile(join(dir, "data", "input.txt"), "carried\n");
    const context = standingIn(await workspaceOutside(), dir);
    const command = ["node", "check.js"];

    for (const reads of [undefined, ["check.js", "data"]]) {
      await expect(
        runHandler(
          checkRun,
          { statement: "reads the kept notes", command, ...(reads === undefined ? {} : { reads }) },
          context,
        ),
      ).rejects.toMatchObject({
        reason: "invalid-input",
        about: ["data/kept/.musai"],
        detail: expect.stringMatching(
          /holds the musai workspace data\/kept\/\.musai, which no claim's tree carries.*name the files the command reads with --reads, leaving it out, or move it out of /,
        ),
      });
    }
    const narrowed = await runHandler(
      checkRun,
      {
        statement: "reads the input",
        command: ["node", "-e", "process.exit(0)"],
        reads: ["check.js", "data/input.txt"],
      },
      context,
    );
    expect(narrowed.label).toBe("holds");
  }, 120_000);

  test("a check reads a file inside a bare repository that is no workspace, and stands on it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-check-lookalike-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), 'require("node:fs").readFileSync("evil/payload.txt");\n');
    await execa("git", ["init", "--bare", "--quiet", "--initial-branch", "main", join(dir, "evil")]);
    const evil = { cwd: join(dir, "evil"), env: COMMIT_ENV };
    const tree = (await execa("git", ["--git-dir", ".", "mktree"], { ...evil, input: "" })).stdout;
    const commit = (await execa("git", ["--git-dir", ".", "commit-tree", tree, "-m", "seed"], evil)).stdout;
    await execa("git", ["--git-dir", ".", "update-ref", "refs/heads/main", commit], evil);
    await writeFile(join(dir, "evil", "payload.txt"), "carried\n");
    const context = standingIn(await workspaceOutside(), dir);

    const checked = await runHandler(
      checkRun,
      { statement: "the payload reads", command: ["node", "check.js"], reads: ["check.js", "evil/payload.txt"] },
      context,
    );

    expect(checked).toMatchObject({ label: "holds", files: 2 });
    expect(checked.leftOut).toBeUndefined();
  }, 120_000);

  test("a check refuses a tracked link among its reads whose target leaves the tree, naming it", async () => {
    const checkout = await makeCheckout("hello");
    checkouts.push(checkout);
    await writeFile(join(checkout.dir, "check.js"), "process.exit(0);\n");
    await symlink("/etc/hostname", join(checkout.dir, "host"));
    await mkdir(join(checkout.dir, "data"));
    await symlink("../../outside", join(checkout.dir, "data", "up"));
    await execa("git", ["-C", checkout.dir, "add", "."]);
    await execa("git", ["-C", checkout.dir, "commit", "--quiet", "-m", "links"], { env: COMMIT_ENV });
    const context = standingIn(await workspaceOutside(), checkout.dir);

    for (const [read, link] of [
      ["host", "host"],
      ["data", "data/up"],
    ] as const) {
      await expect(
        runHandler(
          checkRun,
          { statement: "linked", command: ["node", "check.js"], reads: ["check.js", read] },
          context,
        ),
      ).rejects.toMatchObject({
        about: [link],
        detail: expect.stringContaining(`--reads names the link ${link}, which `),
      });
    }
  }, 120_000);

  test("status says when no receipt matched the files and the command ran again for this answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-status-ran-"));
    scratch.push(dir);
    await writeFile(join(dir, "check.js"), "process.exit(0);\n");
    const context = standingIn(await workspaceOutside(), dir);
    const checked = await runHandler(checkRun, { statement: "it exits", command: ["node", "check.js"] }, context);

    const unmoved = await runHandler(claimStatus, { claim: checked.short }, context);
    await writeFile(join(dir, "check.js"), "process.exit(0); // moved\n");
    const moved = await runHandler(claimStatus, { claim: checked.short }, context);

    expect(unmoved.reran).toBeUndefined();
    expect(moved.reran).toBe(true);
    expect(claimStatus.renderText(moved)).toContain("so its command ran again just now");
  }, 120_000);

  test("a checked claim read without performing answers as its last receipt, spawning nothing", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const runs = await runCount(dir);

    const read = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });

    expect(read.label).toBe("holds");
    expect(await runCount(dir)).toBe(runs);
  }, 120_000);

  test("a check whose command writes into the tree it read names what it wrote in a hint", async () => {
    const { context } = await repositoryWithWorkspace();
    const output = await runHandler(
      checkRun,
      {
        statement: "the build writes its output",
        command: ["node", "-e", "require('fs').writeFileSync('out.txt','x')"],
      },
      context,
    );

    expect(output.label).toBe("holds");
    expect(output.hint).toBe(
      "the tree moved while the command ran, so the claim reads stale from now on: out.txt; ignore it in git, or have the command write it outside the tree",
    );
  }, 120_000);

  test("a check whose command leaves the tree as it read it carries no hint", async () => {
    const { context } = await repositoryWithWorkspace();
    const output = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(output).toMatchObject({ label: "holds", hint: null });
  }, 120_000);

  test("a check answered by a receipt it reuses performs nothing and carries no hint", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    await runHandler(checkRun, { statement: "the tracked file says hello", command: TRACKED_IS_HELLO }, context);
    const runs = await runCount(dir);

    const again = await runHandler(
      checkRun,
      { statement: "the tracked file still says hello", command: TRACKED_IS_HELLO },
      context,
    );

    expect(again).toMatchObject({ label: "holds", hint: null });
    expect(await runCount(dir)).toBe(runs);
  }, 120_000);

  test("a checked claim reads stale when the tree it read moves and nothing has re-run it", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const runs = await runCount(dir);

    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const read = await runHandler(claimStatus, { claim: checked.short }, { ...context, mode: "plan" });

    expect(read).toMatchObject({ label: "open", reason: "stale" });
    expect(await runCount(dir)).toBe(runs);
  }, 120_000);

  test("a check whose tree moved reads stale without performing, on the evaluation it recorded, invoking no rule", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const { read, concluded, packed } = await readWithNoRule(dir, context, checked);

    expect(read).toMatchObject({ label: "open", reason: "stale" });
    expect(read.detail).toContain("the working tree `tree` moved");
    expect(packed).toHaveLength(1);
    expect(concluded).toEqual(packed);
  }, 120_000);

  test("why answers a failing check with its sentence, command, exit code and the output's last lines", async () => {
    const { context } = await repositoryWithWorkspace();
    const command = ["node", "-e", "for (let i = 1; i <= 7; i++) console.log('line ' + i); process.exit(1)"];
    const checked = await runHandler(checkRun, { statement: "seven lines are printed", command }, context);

    const why = await runHandler(claimWhy, { claim: checked.short }, { ...context, mode: "plan" });
    const text = claimWhy.renderText(why);

    expect(why).toMatchObject({ statement: "seven lines are printed", label: "fails", short: checked.short });
    expect("runs" in why && why.runs).toMatchObject([
      { command, exitCode: 1, outputTail: ["line 3", "line 4", "line 5", "line 6", "line 7"] },
    ]);
    expect(text.split("\n")[0]).toBe(`✗ fails · seven lines are printed (${checked.short})`);
    expect(text).toContain(
      `· node -e 'for (let i = 1; i <= 7; i++) console.log('\\''line '\\'' + i); process.exit(1)' · exit 1`,
    );
    expect(text).toContain("line 7");
    expect("derivation" in why).toBe(false);
  }, 120_000);

  test("why --full answers the derivation tree with each run's details beneath its run", async () => {
    const { context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );

    const why = await runHandler(claimWhy, { claim: checked.short, full: true }, { ...context, mode: "plan" });
    const lines = claimWhy.renderText(why).split("\n");

    expect("derivation" in why && why.derivation?.label).toBe("claim");
    const runLine = lines.findIndex((line) => /^\s+run sha256:/.test(line));
    expect(runLine).toBeGreaterThan(0);
    expect(lines[runLine + 1]).toMatch(/^\s+node -e .+ · exit 0 · tree [0-9a-f]{12}$/);
  }, 120_000);

  test("why names the tree that moved, with the digest its receipt recorded and the one it measures", async () => {
    const { dir, context } = await repositoryWithWorkspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const committed = (await execa("git", ["-C", dir, "rev-parse", "HEAD^{tree}"])).stdout.trim();

    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const why = JSON.stringify(await runHandler(claimWhy, { claim: checked.short }, { ...context, mode: "plan" }));

    expect(why).toContain("the working tree `tree` moved");
    expect(why).toContain(committed);
  }, 120_000);
});

/** A workspace in a directory no repository holds, initialised by a caller standing in none. */
async function workspaceOutside(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "musai-workspace-outside-"));
  scratch.push(workspace);
  await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  await fixWorkspaceKey(workspace);
  return workspace;
}

/** A call into `workspace` from a caller standing in `checkout`. */
function standingIn(workspace: string, checkout: string): OperationContext {
  return { core: MUSAI_CORE, workspace, checkout, scope, now, principalName: "operator" };
}

async function subjectOf(dir: string): Promise<string> {
  const roots = await execa("git", ["-C", dir, "rev-list", "--max-parents=0", "--reverse", "HEAD"]);
  return `git:${roots.stdout.split("\n")[0]!.trim()}`;
}

describe("check: the working tree is the one the caller stands in", () => {
  test("a check from inside a repository into a workspace outside it holds, binding nothing and leaving the checkout's git directory as it was", async () => {
    const checkout = await makeCheckout("hello");
    checkouts.push(checkout);
    const workspace = await workspaceOutside();
    const context = standingIn(workspace, checkout.dir);
    const before = await snapshot(join(checkout.dir, ".git"));

    const checked = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
      context,
    );
    const status = await runHandler(claimStatus, { claim: checked.short }, context);

    expect(checked.label).toBe("holds");
    expect(status.label).toBe("holds");
    expect(await snapshot(join(checkout.dir, ".git"))).toStrictEqual(before);
    await expect(readFile(join(workspace, MUSAI_DIR, LOCAL_DIR, "checkouts.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 120_000);

  test("two worktrees of one repository check one sentence into one workspace, each measured where its caller stands", async () => {
    const checkout = await makeCheckout("hello");
    checkouts.push(checkout);
    const linked = await mkdtemp(join(tmpdir(), "musai-linked-worktree-"));
    scratch.push(linked);
    await execa("git", ["-C", checkout.dir, "worktree", "add", "--quiet", "-b", "linked", join(linked, "tree")]);
    const second = join(linked, "tree");
    await writeFile(join(second, "tracked.txt"), "goodbye");
    const workspace = await workspaceOutside();
    const sentence = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };

    const first = await runHandler(checkRun, sentence, standingIn(workspace, checkout.dir));
    const afterwards = fixedClock("2026-10-01T00:00:01.000Z");
    const other = await runHandler(checkRun, sentence, { ...standingIn(workspace, second), now: afterwards });
    const runs = await runCount(workspace);
    const readFirst = await runHandler(
      claimStatus,
      { claim: first.short },
      { ...standingIn(workspace, checkout.dir), mode: "plan" },
    );
    const readSecond = await runHandler(
      claimStatus,
      { claim: first.short },
      { ...standingIn(workspace, second), mode: "plan" },
    );
    const statusFirst = await runHandler(claimStatus, { claim: first.short }, standingIn(workspace, checkout.dir));
    const statusSecond = await runHandler(claimStatus, { claim: first.short }, standingIn(workspace, second));

    expect(first.label).toBe("holds");
    expect(other).toMatchObject({ label: "fails", claim: first.claim });
    expect(readFirst).toMatchObject({ label: "open", reason: "stale" });
    expect(readSecond.label).toBe("fails");
    expect(statusFirst.label).toBe("holds");
    expect(statusSecond.label).toBe("fails");
    expect(await runCount(workspace)).toBe(runs);
  }, 240_000);

  test("a claim of one repository read from a checkout of another is open as inapplicable, naming both, and runs nothing there", async () => {
    const mine = await makeCheckout("hello");
    const theirs = await makeCheckout("another repository");
    checkouts.push(mine, theirs);
    const workspace = await workspaceOutside();
    const writesMarker = ["node", "-e", "require('fs').writeFileSync('ran.txt', 'ran')"];
    const checked = await runHandler(
      checkRun,
      { statement: "the command writes its marker", command: writesMarker },
      standingIn(workspace, mine.dir),
    );
    const runs = await runCount(workspace);

    const read = await runHandler(
      claimStatus,
      { claim: checked.short },
      { ...standingIn(workspace, theirs.dir), mode: "plan" },
    );
    const performed = await runHandler(claimStatus, { claim: checked.short }, standingIn(workspace, theirs.dir));
    const why = await runHandler(claimWhy, { claim: checked.short }, standingIn(workspace, theirs.dir));

    expect(await subjectOf(theirs.dir)).not.toBe(await subjectOf(mine.dir));
    for (const answer of [read, performed]) {
      expect(answer).toMatchObject({ label: "open", reason: "inapplicable" });
      expect(answer.detail).toContain(await subjectOf(mine.dir));
      expect(answer.detail).toContain(await subjectOf(theirs.dir));
      expect(answer.detail).toContain("run it from a checkout of that repository");
    }
    expect(why).toMatchObject({ label: "open" });
    expect(await runCount(workspace)).toBe(runs);
    await expect(readFile(join(theirs.dir, "ran.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);

  test("a program admitted by a check in one repository leaves another repository's check unchanged, its claim and receipt reused", async () => {
    const a = await makeCheckout("hello");
    const b = await makeCheckout("another repository");
    checkouts.push(a, b);
    const workspace = await workspaceOutside();
    const inA = standingIn(workspace, a.dir);
    const inB = standingIn(workspace, b.dir);
    const bSentence = {
      statement: "the tracked file exists",
      command: ["node", "-e", "require('fs').statSync('tracked.txt')"],
    };
    const first = await runHandler(checkRun, bSentence, inB);
    const admitted = await runHandler(
      checkRun,
      { statement: "the tracked file reads", command: ["cat", "tracked.txt"] },
      inA,
    );
    const runs = await runCount(workspace);

    const again = await runHandler(checkRun, bSentence, inB);

    expect(admitted.tools.map(({ name }) => name)).toEqual(["cat"]);
    expect(first.label).toBe("holds");
    expect(again).toMatchObject({ label: "holds", claim: first.claim });
    expect(await runCount(workspace)).toBe(runs);
  }, 240_000);

  test("one sentence and command checked in two repositories of one workspace hold in each, neither read stale by the other's receipt, and a sentence names the caller's", async () => {
    const a = await makeCheckout("hello");
    const b = await makeCheckout("goodbye");
    checkouts.push(a, b);
    await commitContent(b.dir, "hello");
    const workspace = await workspaceOutside();
    const inA = standingIn(workspace, a.dir);
    const inB = standingIn(workspace, b.dir);
    const sentence = { statement: "the tracked file says hello", command: TRACKED_IS_HELLO };

    const first = await runHandler(checkRun, sentence, inA);
    const second = await runHandler(checkRun, sentence, inB);
    const inAAgain = await runHandler(claimStatus, { claim: sentence.statement }, inA);
    const inBAgain = await runHandler(claimStatus, { claim: sentence.statement }, inB);
    const readInA = await runHandler(claimStatus, { claim: first.short }, { ...inA, mode: "plan" });

    expect(await subjectOf(a.dir)).not.toBe(await subjectOf(b.dir));
    expect([first.label, second.label]).toEqual(["holds", "holds"]);
    expect(first.slot).not.toBe(second.slot);
    expect(inAAgain).toMatchObject({ label: "holds", short: first.short });
    expect(inBAgain).toMatchObject({ label: "holds", short: second.short });
    expect(readInA.label).toBe("holds");
  }, 240_000);

  test("one module rule's check in two repositories of one workspace runs two recipes, neither counting the other's receipt", async () => {
    const a = await makeCheckout("hello");
    const b = await makeCheckout("goodbye");
    checkouts.push(a, b);
    await commitContent(b.dir, "hello");
    const workspace = await workspaceOutside();
    const inA = standingIn(workspace, a.dir);
    const inB = standingIn(workspace, b.dir);
    await runHandler(moduleBuild, { dir: TREE_COMMAND_MODULE_DIR }, { ...inA, via: "tty" });
    const sentence = {
      statement: "the tracked file says hello",
      rule: TREE_COMMAND_RULE,
      parameters: JSON.stringify(TRACKED_IS_HELLO),
    };

    const first = await runHandler(checkRun, sentence, inA);
    const second = await runHandler(checkRun, sentence, inB);
    using opened = await openWorkspace(inA);
    const receiptsOf = (claim: RecordId) =>
      checkReceiptsOf(opened.index, DECLARATIVE_RULE, claim, opened.read(claim) as ClaimRecord);
    const [inAReceipts, inBReceipts] = [receiptsOf(first.claim as RecordId), receiptsOf(second.claim as RecordId)];
    const treesOf = (receipts: readonly IndexedReceipt[]) =>
      receipts.flatMap(({ record }) => record.recipe.substrates.filter(({ uri }) => uri === TREE_SUBSTRATE_URI));

    expect([first.label, second.label]).toEqual(["holds", "holds"]);
    expect(inAReceipts).toHaveLength(1);
    expect(inBReceipts).toHaveLength(1);
    expect(inAReceipts[0]!.recipeId).not.toBe(inBReceipts[0]!.recipeId);
    expect(treesOf(inAReceipts)).toEqual([
      { name: "tree", uri: TREE_SUBSTRATE_URI, annotations: { repository: await subjectOf(a.dir) } },
    ]);
    expect(treesOf(inBReceipts)).toEqual([
      { name: "tree", uri: TREE_SUBSTRATE_URI, annotations: { repository: await subjectOf(b.dir) } },
    ]);
  }, 240_000);

  test("a claim of a repository read from a directory in no repository is open as inapplicable, naming its subject, and runs nothing", async () => {
    const mine = await makeCheckout("hello");
    checkouts.push(mine);
    const workspace = await workspaceOutside();
    const nowhere = await mkdtemp(join(tmpdir(), "musai-no-repository-"));
    scratch.push(nowhere);
    const writesMarker = ["node", "-e", "require('fs').writeFileSync('ran.txt', 'ran')"];
    const checked = await runHandler(
      checkRun,
      { statement: "the command writes its marker", command: writesMarker },
      standingIn(workspace, mine.dir),
    );
    const runs = await runCount(workspace);

    const read = await runHandler(
      claimStatus,
      { claim: checked.short },
      { ...standingIn(workspace, nowhere), mode: "plan" },
    );
    const performed = await runHandler(claimStatus, { claim: checked.short }, standingIn(workspace, nowhere));
    const why = await runHandler(claimWhy, { claim: checked.short }, standingIn(workspace, nowhere));

    for (const answer of [read, performed]) {
      expect(answer).toMatchObject({ label: "open", reason: "inapplicable" });
      expect(answer.detail).toContain(await subjectOf(mine.dir));
      expect(answer.detail).toContain("run it from a checkout of that repository");
    }
    expect(why).toMatchObject({ label: "open", reason: "inapplicable" });
    expect(why.detail).toContain(await subjectOf(mine.dir));
    expect(await runCount(workspace)).toBe(runs);
    await expect(readFile(join(nowhere, "ran.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);
});
