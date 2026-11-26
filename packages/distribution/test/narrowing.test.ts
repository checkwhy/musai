import { mkdir, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  type OperationContext,
  OperationError,
  openWorkspace,
  perform,
  planPrincipal,
  realisePlan,
  runHandler,
} from "@musai/api-core";
import { type AdoptionRecord, type ClaimRecord, CURRENT_SCHEMA_VERSIONS, type RecordId } from "@musai/records";
import { namesTree, tracedReading, traceSubject } from "@musai/run";
import { type Checkout, fixedClock, fixWorkspaceKey, makeCheckout, straceRuns } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { labelledClaim, recordedEvaluationMove } from "../src/claim.js";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { narrowAdopt } from "../src/ops/narrow.js";
import { claimTrace } from "../src/ops/trace.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-08T00:00:00.000Z");
/** `context` a second on, so what it makes is later than what `now` made. */
const later = (context: OperationContext): OperationContext => ({
  ...context,
  now: fixedClock("2026-11-08T00:00:01.000Z"),
});
const SRC_SAYS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('src/a.txt','utf8')==='hello'?0:1)"];

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function workspace(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  await fixWorkspaceKey(checkout.dir);
  await mkdir(join(checkout.dir, "src"));
  await writeFile(join(checkout.dir, "src", "a.txt"), "hello");
  return { dir: checkout.dir, context };
}

async function recordedLabel(context: OperationContext, slot: string, evaluation: "recorded" | "perform" = "recorded") {
  const opened = await openWorkspace(context);
  try {
    const labelled = await labelledClaim(opened, slot, evaluation);
    return { label: labelled.status.label, narrowing: labelled.narrowing, moves: labelled.moves };
  } finally {
    opened.close();
  }
}

/** A traced reading of the claim at `slot` that saw `read` on the tree its receipt ran on, made at
 * `context`'s instant as `lab trace` mints one, so these tests weigh it apart from strace. */
async function traced(context: OperationContext, slot: string, read: readonly string[]): Promise<void> {
  const opened = await openWorkspace(context);
  try {
    const labelled = await labelledClaim(opened, slot, "recorded");
    const { recipe, observation } = labelled.runs.get(labelled.concluded!.runs[0]!)!;
    const tree = observation.resolved[recipe.substrates.findIndex(namesTree)]!.digest!.gitTree!;
    const subject = traceSubject(labelled.indexed.id, MUSAI_CORE.module);
    const plan = {
      put: [{ kind: "reading" as const, value: tracedReading(subject, { tree, read }) }],
      attest: [{ subject: { put: 0 }, purpose: "made" as const }],
      needs: [],
    };
    const attesting = { ...context, via: "tty" as const };
    const principal = await planPrincipal(plan, { authority: null }, opened, attesting, undefined);
    await perform(await realisePlan(plan, opened, attesting, "trace.fixture@1", principal), [], opened);
  } finally {
    opened.close();
  }
}

/** Lands an adoption written around the verb, attested through `via` or not at all, as one
 * pushed from another clone arrives. */
async function landed(context: OperationContext, record: AdoptionRecord, via?: "tty" | "process"): Promise<void> {
  const opened = await openWorkspace(context);
  try {
    if (via === undefined) {
      await opened.put([{ kind: "adoption", value: record }]);
      return;
    }
    const plan = {
      put: [{ kind: "adoption" as const, value: record }],
      attest: [{ subject: { put: 0 }, purpose: "made" as const }],
      needs: [],
    };
    const attesting = { ...context, via };
    const principal = await planPrincipal(plan, { authority: null }, opened, attesting, undefined);
    await perform(await realisePlan(plan, opened, attesting, "adoption.fixture@1", principal), [], opened);
  } finally {
    opened.close();
  }
}

/** The adoption the verb would mint for the claim at `slot` with `subjects`, citing `trace`. */
async function adoptionOf(
  context: OperationContext,
  slot: string,
  subjects: string[],
  trace: RecordId,
): Promise<AdoptionRecord> {
  const opened = await openWorkspace(context);
  try {
    const { indexed } = await labelledClaim(opened, slot, "none");
    return {
      kind: "adoption",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
      claims: [{ claim: indexed.id, subjects: subjects.sort() as never, trace }],
      supersedes: [],
    };
  } finally {
    opened.close();
  }
}

/** The id of the latest traced reading of the claim at `slot`. */
async function traceOf(context: OperationContext, slot: string): Promise<RecordId> {
  const opened = await openWorkspace(context);
  try {
    const { indexed } = await labelledClaim(opened, slot, "none");
    return opened.index.latestReading(traceSubject(indexed.id, MUSAI_CORE.module))!.id;
  } finally {
    opened.close();
  }
}

/** Adopts the traced inputs of the claim at `slot` through `via`, or withdraws its adoption. */
function narrow(context: OperationContext, slot: string, via: "tty" | "process", withdraw = false) {
  return runHandler(narrowAdopt, { claims: [slot], ...(withdraw ? { withdraw } : {}) }, { ...context, via });
}

test("refuses to narrow a claim whose receipts read no input beside the tree", async () => {
  const { context } = await workspace();
  const checked = await runHandler(checkRun, { statement: "the source says hello", command: SRC_SAYS_HELLO }, context);

  const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);

  expect(refusal instanceof OperationError && refusal.reason).toBe("invalid-input");
});

test("refuses to adopt a narrowing for a claim nothing traced", async () => {
  const { context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );

  const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);

  expect(refusal instanceof OperationError && refusal.reason).toBe("no-evidence");
});

test("refuses a person's adoption while any trace on its receipts' tree read a file the claim's inputs leave out, naming it", async () => {
  const { context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  await traced(later(context), checked.slot, ["README.md", "src/a.txt"]);

  const refusal = await narrow(later(context), checked.slot, "tty").catch((error: unknown) => error);

  expect(refusal instanceof OperationError && refusal.reason).toBe("undeclared-read");
  expect(refusal instanceof OperationError && refusal.detail).toContain("its trace read README.md,");
});

test("a trace taken on another tree than the receipt's is no evidence for an adoption", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);

  await writeFile(join(dir, "README.md"), "a note beside the source");
  await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );

  const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);
  expect(refusal instanceof OperationError && refusal.reason).toBe("no-evidence");
  expect(refusal instanceof OperationError && refusal.detail).toContain("so the trace predates what it reads now");
});

test("a person's adoption leaves an edit outside its inputs fresh and one inside them stale", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  const { adoption, minted } = await narrow(context, checked.slot, "tty");
  expect(minted.map(({ kind }) => kind)).toStrictEqual(["adoption", "attestation"]);

  await writeFile(join(dir, "README.md"), "a note beside the source");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({
    label: "holds",
    narrowing: { state: "adopted", adoption, subjects: ['musai.core/subtree({"path":"src"})#git-tree'] },
  });

  await writeFile(join(dir, "src", "b.txt"), "a second file under src");
  const moved = await recordedLabel(context, checked.slot);
  expect(moved.label).toBe("open");
  expect(moved.moves?.map(({ subject }) => subject)).toStrictEqual(['musai.core/subtree({"path":"src"})#git-tree']);
});

test("an adopted input a read cannot measure again reads unmeasured, never holding", async () => {
  const server = createServer((_request, response) => response.end("one"));
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  const { port } = server.address() as AddressInfo;
  try {
    const { context } = await workspace();
    const checked = await runHandler(
      checkRun,
      {
        statement: "the source says hello",
        command: SRC_SAYS_HELLO,
        input: ["subtree:src", `http:http://localhost:${port}/a`],
      },
      context,
    );
    await traced(context, checked.slot, ["src/a.txt"]);
    await narrow(context, checked.slot, "tty");

    expect((await recordedLabel(context, checked.slot)).label).toBe("open");
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("an adopted index in the tree is measured again, so the claim holds until the index moves", async () => {
  const { dir, context } = await workspace();
  await mkdir(join(dir, "index", "pypi", "demo"), { recursive: true });
  await writeFile(join(dir, "index", "pypi", "demo", "json"), JSON.stringify({ info: { version: "1.0" } }));
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src", "pypi:demo@file:index"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  await narrow(context, checked.slot, "tty");
  await writeFile(join(dir, "README.md"), "a note beside the source");
  expect((await recordedLabel(context, checked.slot)).label).toBe("holds");

  await writeFile(join(dir, "index", "pypi", "demo", "json"), JSON.stringify({ info: { version: "2.0" } }));
  expect((await recordedLabel(context, checked.slot)).label).toBe("open");
});

test("a narrowing adopted for a claim's successor leaves the claim it replaced on the whole tree", async () => {
  const { dir, context } = await workspace();
  const statement = "the source says hello";
  const replaced = await runHandler(checkRun, { statement, command: SRC_SAYS_HELLO, input: ["subtree:src"] }, context);
  const successor = await runHandler(
    checkRun,
    { statement, command: [...SRC_SAYS_HELLO, "--"], input: ["subtree:src"], replace: true },
    context,
  );
  await traced(context, successor.slot, ["src/a.txt"]);
  await narrow(context, successor.slot, "tty");
  await writeFile(join(dir, "README.md"), "a note beside the source");

  const opened = await openWorkspace(context);
  try {
    const record = opened.read(replaced.claim as RecordId) as ClaimRecord;
    const moved = await recordedEvaluationMove(opened, { id: replaced.claim as RecordId, record });
    expect(moved).toMatch(/the working tree `tree` moved/);
  } finally {
    opened.close();
  }
});

test("an agent's adoption through the process channel narrows the claim, its attestation naming an agent", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);

  const adopted = await narrow(context, checked.slot, "process");

  const attestation = adopted.minted.find(({ kind }) => kind === "attestation")!.record;
  expect(attestation).toMatchObject({ principalClass: "agent", via: "process", subject: adopted.adoption });
  await writeFile(join(dir, "README.md"), "a note beside the source");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({
    label: "holds",
    narrowing: { state: "adopted", adoption: adopted.adoption },
  });
});

test("a person's later adoption superseding the first withdraws it: the narrowing reads withdrawn and the claim the whole tree", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  const adopted = await narrow(context, checked.slot, "tty");
  const withdrawn = await narrow(context, checked.slot, "tty", true);

  expect(withdrawn.supersedes).toStrictEqual([adopted.adoption]);
  expect(withdrawn.claims).toStrictEqual([]);
  await writeFile(join(dir, "README.md"), "a note beside the source");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({
    label: "open",
    narrowing: { state: "withdrawn", adoption: withdrawn.adoption },
  });

  const refusal = await narrow(context, checked.slot, "tty", true).catch((error: unknown) => error);
  expect(refusal instanceof OperationError && refusal.reason).toBe("invalid-input");
});

test("a re-adoption supersedes the adoption it replaces, keeping its other claims, and a withdrawal keeps the claims it does not name", async () => {
  const { dir, context } = await workspace();
  await writeFile(join(dir, "uv.lock"), "locked");
  const one = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  const other = await runHandler(
    checkRun,
    { statement: "the source still says hello", command: SRC_SAYS_HELLO, input: ["subtree:src", "lockfile:uv.lock"] },
    context,
  );
  await traced(context, one.slot, ["src/a.txt"]);
  await traced(context, other.slot, ["src/a.txt", "uv.lock"]);
  const both = await runHandler(narrowAdopt, { claims: [one.slot, other.slot] }, { ...context, via: "tty" });
  const again = await narrow(later(context), one.slot, "tty");

  expect(again.supersedes).toStrictEqual([both.adoption]);
  expect(again.claims.map(({ claim }) => claim).sort()).toStrictEqual([one.claim, other.claim].sort());
  expect((await recordedLabel(later(context), one.slot)).narrowing).toMatchObject({ adoption: again.adoption });
  const withdrawn = await narrow(later(context), one.slot, "tty", true);
  expect(withdrawn.supersedes).toStrictEqual([again.adoption]);
  expect(withdrawn.claims.map(({ claim }) => claim)).toStrictEqual([other.claim]);
  expect((await recordedLabel(later(context), other.slot)).narrowing).toMatchObject({
    state: "adopted",
    adoption: withdrawn.adoption,
  });
  expect((await recordedLabel(later(context), one.slot)).narrowing).toMatchObject({ state: "withdrawn" });
});

const SRC = 'musai.core/subtree({"path":"src"})#git-tree';

test("an adoption whose trace another tree's receipt outlived reads lapsed, naming it and the way back, until traced and adopted again", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  const { adoption } = await narrow(context, checked.slot, "tty");

  await writeFile(join(dir, "src", "b.txt"), "a second file under src");
  const rerun = await recordedLabel(context, checked.slot, "perform");
  expect(rerun).toMatchObject({ label: "holds", narrowing: { state: "lapsed", adoption } });
  expect(rerun.narrowing?.reason).toMatch(/run musai lab trace \w+, then musai lab narrow \w+$/);
  expect((await recordedLabel(context, checked.slot)).narrowing).toMatchObject({ state: "lapsed", adoption });

  await traced(later(context), checked.slot, ["src/a.txt"]);
  const again = await narrow(later(context), checked.slot, "tty");
  expect((await recordedLabel(later(context), checked.slot)).narrowing).toMatchObject({
    state: "adopted",
    adoption: again.adoption,
  });
});

test("an adoption no attestation vouches for narrows nothing, and an agent's attestation makes it count", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt"]);
  const record = await adoptionOf(context, checked.slot, [SRC], await traceOf(context, checked.slot));

  await landed(context, record);
  await writeFile(join(dir, "README.md"), "a note beside the source");

  expect(await recordedLabel(context, checked.slot)).toMatchObject({ label: "open", narrowing: undefined });
  await landed(context, record, "process");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({ label: "holds", narrowing: { state: "adopted" } });
});

test("a person's adoption whose evidence does not stand narrows nothing and reads lapsed: another claim's trace, or a read its subjects leave out", async () => {
  const { dir, context } = await workspace();
  await writeFile(join(dir, "uv.lock"), "locked");
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src", "lockfile:uv.lock"] },
    context,
  );
  const other = await runHandler(
    checkRun,
    { statement: "the source still says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  await traced(context, checked.slot, ["src/a.txt", "uv.lock"]);
  await traced(context, other.slot, ["src/a.txt"]);
  const lock = 'musai.core/lockfile({"path":"uv.lock"})#sha256';

  await landed(
    context,
    await adoptionOf(context, checked.slot, [SRC, lock], await traceOf(context, other.slot)),
    "tty",
  );
  await writeFile(join(dir, "README.md"), "a note beside the source");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({ label: "open", narrowing: { state: "lapsed" } });

  await landed(context, await adoptionOf(context, checked.slot, [SRC], await traceOf(context, checked.slot)), "tty");
  expect(await recordedLabel(context, checked.slot)).toMatchObject({ label: "open", narrowing: { state: "lapsed" } });
});

const traceable = await straceRuns();

describe.skipIf(!traceable)("a trace, where strace runs", () => {
  test("mints a traced reading of the files the claim's run read and no receipt, naming what its inputs leave out", async () => {
    const { context } = await workspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["lockfile:README.md"] },
      context,
    );

    const output = await runHandler(claimTrace, { claims: [checked.slot] }, { ...context, via: "process" });

    expect(output.minted.map(({ kind }) => kind)).toStrictEqual(["reading", "attestation"]);
    expect(output.traced).toMatchObject([{ claim: checked.claim, read: ["src/a.txt"], outside: ["src/a.txt"] }]);
  });

  test("a directory the claim's run listed outside its input refuses the adoption, naming it", async () => {
    const { dir, context } = await workspace();
    await mkdir(join(dir, "docs"));
    await writeFile(join(dir, "docs", "guide.md"), "a guide");
    const listsDocs = ["node", "-e", "require('fs').readdirSync('docs'); require('fs').readFileSync('src/a.txt')"];
    const checked = await runHandler(
      checkRun,
      { statement: "the source reads beside the docs", command: listsDocs, input: ["subtree:src"] },
      context,
    );
    const traced = await runHandler(claimTrace, { claims: [checked.slot] }, { ...context, via: "process" });
    expect(traced.traced[0]!.outside).toStrictEqual(["docs/"]);

    const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);
    expect(refusal instanceof OperationError && refusal.reason).toBe("undeclared-read");
    expect(refusal instanceof OperationError && refusal.detail).toContain("its trace read docs/,");
  });

  test("a tracked symlink the claim's run read through is read, so a narrowing leaving it out is refused", async () => {
    const { dir, context } = await workspace();
    await writeFile(join(dir, "real.txt"), "real");
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "f"), "f");
    await symlink("real.txt", join(dir, "link"));
    await symlink("sub", join(dir, "dlink"));
    const readsThrough = ["node", "-e", "require('fs').readFileSync('link'); require('fs').readFileSync('dlink/f')"];
    const checked = await runHandler(
      checkRun,
      { statement: "the links read", command: readsThrough, input: ["lockfile:real.txt", "subtree:sub"] },
      context,
    );
    const traced = await runHandler(claimTrace, { claims: [checked.slot] }, { ...context, via: "process" });
    expect(traced.traced[0]).toMatchObject({
      read: ["dlink", "link", "real.txt", "sub/f"],
      outside: ["dlink", "link"],
    });

    const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);
    expect(refusal instanceof OperationError && refusal.reason).toBe("undeclared-read");
    expect(refusal instanceof OperationError && refusal.detail).toContain("its trace read dlink, link,");
  });

  test("a trace from before the claim's run read more names nothing it reads now, so narrowing waits on a new one", async () => {
    const { dir, context } = await workspace();
    await writeFile(join(dir, "src", "list.txt"), "src/a.txt\n");
    const readsListed = [
      "node",
      "-e",
      "for (const p of require('fs').readFileSync('src/list.txt','utf8').split('\\n')) if (p) require('fs').readFileSync(p)",
    ];
    const statement = "every listed file reads";
    const checked = await runHandler(checkRun, { statement, command: readsListed, input: ["subtree:src"] }, context);
    await runHandler(claimTrace, { claims: [checked.slot] }, { ...context, via: "process" });

    await writeFile(join(dir, "src", "list.txt"), "src/a.txt\nREADME.md\n");
    await writeFile(join(dir, "README.md"), "a note beside the source");
    await runHandler(checkRun, { statement, command: readsListed, input: ["subtree:src"] }, context);

    const refusal = await narrow(context, checked.slot, "tty").catch((error: unknown) => error);
    expect(refusal instanceof OperationError && refusal.reason).toBe("no-evidence");
    const retraced = await runHandler(claimTrace, { claims: [checked.slot] }, { ...context, via: "process" });
    expect(retraced.traced[0]!.outside).toStrictEqual(["README.md"]);
  });
});
