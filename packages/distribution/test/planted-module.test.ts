import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type OperationContext, runHandler } from "@musai/api-core";
import type { RecordKind } from "@musai/records";
import { readTrustBranch, Store } from "@musai/store";
import {
  allowedSignersLine,
  fixedClock,
  generateTestKey,
  makeCheckout,
  type TestKey,
  writeTrustFile,
} from "@musai/test-support";
import { describe, expect, onTestFinished, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { moduleBuild } from "../src/ops/module.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-11T00:00:00.000Z");
const MODULE_DIR = fileURLToPath(new URL("./fixtures/record-need", import.meta.url));
const RULE = "record-need/cites-a-record";
const KINDS: readonly RecordKind[] = ["module", "attestation", "run"];

async function workspace(key?: TestKey): Promise<{ readonly gitDir: string; readonly context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  onTestFinished(() => checkout.cleanup());
  const context: OperationContext = { core: MUSAI_CORE, workspace: checkout.dir, scope, now, via: "tty" };
  const made = await runHandler(
    workspaceInit,
    { workspace: checkout.dir, ...(key === undefined ? {} : { key: key.keyPath }) },
    context,
  );
  return { gitDir: made.gitDir, context };
}

/** Every module, attestation and receipt `from` holds, with their signatures, landed in `to`, as a
 * workspace copied from elsewhere carries them. */
async function copyRecords(from: string, to: string): Promise<void> {
  const source = new Store({ ctx: { gitDir: from }, scope, now });
  const target = new Store({ ctx: { gitDir: to }, scope, now });
  for (const kind of KINDS) {
    for (const id of await source.list(kind)) {
      const value = JSON.parse(new TextDecoder().decode(await source.readBytes(id, kind)));
      const signature = await source.readSidecar(id);
      await target.putMany([{ kind, value, ...(signature === null ? {} : { signature }) }]);
    }
  }
}

async function refusal(context: OperationContext): Promise<string> {
  const refused = await runHandler(checkRun, { statement: "the record is cited", rule: RULE, parameters: "x" }, context)
    .then(() => null)
    .catch((error: unknown) => error as { detail: string });
  expect(refused).not.toBeNull();
  return refused!.detail;
}

describe("a rule a module declares that does not count here is refused with the act that makes it count", () => {
  test("a module copied from another workspace, signed by a key this one does not list, names the build that signs it here", async () => {
    const elsewhere = await workspace();
    await runHandler(moduleBuild, { dir: MODULE_DIR }, elsewhere.context);
    const here = await workspace();
    await copyRecords(elsewhere.gitDir, here.gitDir);

    const detail = await refusal(here.context);
    expect(detail).toContain(
      `no installed module contributes ${RULE}: record-need declares it and does not count here`,
    );
    expect(detail).toContain("its install carries no signature that verifies against a key this workspace lists");
    expect(detail).toContain("if you trust its source, musai lab module build <its source directory> installs it");
  }, 120_000);

  test("a module installed by a key holding no install names who holds it", async () => {
    const delegate = await generateTestKey("delegate");
    onTestFinished(() => rm(delegate.dir, { recursive: true, force: true }));
    const elsewhere = await workspace(delegate);
    await runHandler(moduleBuild, { dir: MODULE_DIR, key: delegate.keyPath }, elsewhere.context);
    const here = await workspace();
    const { allowedSigners } = await readTrustBranch({ gitDir: here.gitDir });
    await writeTrustFile(
      { gitDir: here.gitDir },
      "allowed-signers",
      `${allowedSigners}${allowedSignersLine(delegate)}`,
    );
    await copyRecords(elsewhere.gitDir, here.gitDir);

    const detail = await refusal(here.context);
    expect(detail).toContain(
      `${delegate.principal} installed it, and held no install grant at the trust it signed under`,
    );
    expect(detail).toContain("install is held by");
  }, 120_000);
});
