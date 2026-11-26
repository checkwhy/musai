import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, openWorkspace } from "@musai/api-core";
import { buildModule } from "@musai/devkit";
import { callTool } from "@musai/mcp";
import { CURRENT_SCHEMA_VERSIONS, type PerformedRunRecord, type RecordId, recordId, slotFor } from "@musai/records";
import { RUNNER_PERFORMER } from "@musai/run";
import { initWorkspace, MUSAI_DIR, readTrustTip } from "@musai/store";
import { blobStoreOf, fixedClock, placeWorkspaceKey, type TestKey } from "@musai/test-support";
import { mintAttestation } from "@musai/trust";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { MUSAI_CORE, TRIPLE_DECLARATION } from "../../src/core.js";
import { MUSAI } from "../../src/musai.js";
import { vouchForModules } from "../vouch.js";

const STAMPER_FIXTURE_DIR = fileURLToPath(new URL("./fixtures/stamper", import.meta.url));
const CORE_MODULE_DIR = fileURLToPath(new URL("../../../core-module", import.meta.url));
const now = fixedClock("2026-09-22T00:00:00.000Z");

/** A triple claim as a pack drafts one: a record value with no id. */
function claimDraft(subject: string): Record<string, unknown> {
  const conditions = { subject, predicate: "asserts", object: "a-fixture-object" };
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: "triple@1",
    about: [],
    slot: slotFor(TRIPLE_DECLARATION, conditions),
    conditions,
    canonical: conditions,
    rendering: `${subject} asserts a-fixture-object`,
    evidence: [],
    exclusiveGroup: null,
  };
}

/** A well-formed sealed value. No verb mints one, and no workspace key here could open it. */
const SEALED_TEXT = {
  $sealed: {
    alg: "aes-256-gcm",
    keyId: "a-key-this-workspace-never-held",
    ciphertext: "bm90LXRleHQtYW55Ym9keS1tZWFudC10by1yZWFk",
    digest: "b".repeat(64),
  },
};

/** A command run, which a claim's evidence rests on. */
function commandRun(): PerformedRunRecord {
  const instant = now();
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism: "nondeterministic",
    performer: RUNNER_PERFORMER,
    recipe: {
      command: [],
      workingDirectory: "/",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "hygiene",
    },
    observation: {
      resolved: [],
      isolationHeld: "hygiene",
      binaries: [],
      bindings: [],
      output: "the receipt a fixture claim rests on",
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: instant,
      finishedAt: instant,
      reads: [],
      cost: {},
    },
  };
}

/** A plan drafting one claim and asserting it, as a pack's writing operation answers. */
function assertedClaimPlan(subject: string): Record<string, unknown> {
  return {
    put: [{ kind: "claim", value: claimDraft(subject) }],
    attest: [{ subject: { put: 0 }, purpose: "asserted" }],
    needs: [],
  };
}

interface Minted {
  readonly id: RecordId;
  readonly kind: string;
  readonly record: Record<string, unknown>;
}

describe("a pack's operation contribution called as a tool answers with a plan the kernel realises and applies", () => {
  let workspace: string;
  const scope = "default";
  let context: OperationContext;
  /** The workspace's own key, which a model's call signs with. */
  let own: TestKey;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-mcp-contributed-operation-"));
    own = await placeWorkspaceKey((await initWorkspace(workspace, { now })).gitDir, now);
    context = { core: MUSAI_CORE, workspace, scope, now, via: "model", principalName: "a-client" };
    const { stdout } = await execa("git", ["rev-parse", "--absolute-git-dir"], { cwd: STAMPER_FIXTURE_DIR });
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    await buildModule(CORE_MODULE_DIR, opened.store, {
      blobs: blobStoreOf(workspace),
      index: opened.index,
      sourceGitDir: stdout.trim(),
      now,
    });
    await buildModule(STAMPER_FIXTURE_DIR, opened.store, {
      blobs: blobStoreOf(workspace),
      index: opened.index,
      sourceGitDir: stdout.trim(),
      now,
    });
    await vouchForModules(opened.store, own, now());
  }, 60_000);

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  async function tip(): Promise<string | null> {
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    return await opened.store.tip();
  }

  /** A stored ruling over a stored claim. */
  async function aRuling(): Promise<{ readonly claim: RecordId; readonly ruling: RecordId }> {
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    const [claimId] = await opened.put([{ kind: "claim", value: claimDraft("ruled") }]);
    const ruled = await callTool(MUSAI, context, "ruling_make", {
      claim: claimId!,
      verdict: "holds",
      reason: "a ruling for a pack's plan to reach for",
    });
    const ruling = (ruled.structuredContent as { minted: Minted[] }).minted.find((item) => item.kind === "ruling");
    return { claim: claimId!, ruling: ruling!.id };
  }

  test("in plan mode it answers what it would mint, attested under the session's channel and principal, and writes nothing", async () => {
    const before = await tip();

    const result = await callTool(MUSAI, context, "stamper_answers", {
      answer: assertedClaimPlan("previewed"),
      plan: true,
    });

    const { minted, receipts } = result.structuredContent as { minted: Minted[]; receipts: RecordId[] };
    expect(receipts).toEqual([]);
    expect(minted.map((item) => item.kind)).toEqual(["claim", "attestation"]);
    expect(minted[1]).toMatchObject({
      kind: "attestation",
      record: {
        subject: minted[0]!.id,
        purpose: "asserted",
        principal: own.principal,
        principalClass: "agent",
        via: "model",
      },
    });
    expect(await tip()).toBe(before);
  });

  test("performing writes exactly what plan mode showed, in one commit", async () => {
    const answer = assertedClaimPlan("performed");
    const planned = await callTool(MUSAI, context, "stamper_answers", { answer, plan: true });
    const before = await tip();

    const performed = await callTool(MUSAI, context, "stamper_answers", { answer });

    expect(performed.structuredContent).toEqual(planned.structuredContent);
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
    expect(await opened.store.tip()).not.toBe(before);
    for (const item of (performed.structuredContent as { minted: Minted[] }).minted) {
      expect(await opened.store.read(item.id, item.kind as "claim" | "attestation")).toEqual(item.record);
    }
  });

  test("a stale expected head is refused before the pack is invoked, and nothing is written", async () => {
    const stale = await tip();
    await callTool(MUSAI, context, "stamper_answers", { answer: assertedClaimPlan("moving") });
    const moved = await tip();

    const refusal = await callTool(MUSAI, context, "stamper_answers", {
      answer: assertedClaimPlan("stale"),
      expectHead: stale,
    }).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ reason: "head-moved" });
    expect(await tip()).toBe(moved);
  });

  test("an operation declaring a read whose plan writes is refused invalid-output, naming it, even on a stale head, and nothing is written", async () => {
    const stale = await tip();
    await callTool(MUSAI, context, "stamper_answers", { answer: assertedClaimPlan("moving") });
    const moved = await tip();

    const refusal = await callTool(MUSAI, context, "stamper_answers-as-read", {
      answer: assertedClaimPlan("read-that-writes"),
      expectHead: stale,
    }).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["stamper/answers-as-read@1"] });
    expect(await tip()).toBe(moved);
  });

  describe("a pack's plan attests only what it drafts, and only as its maker or asserter", () => {
    test.each(["released", "revoked"])(
      "an attestation asking for %s is refused at the module boundary, and nothing is written",
      async (purpose) => {
        const before = await tip();
        const answer = {
          put: [{ kind: "claim", value: claimDraft(purpose) }],
          attest: [{ subject: { put: 0 }, purpose }],
          needs: [],
        };

        const refusal = await callTool(MUSAI, context, "stamper_answers", { answer }).catch((error: unknown) => error);

        expect(refusal).toMatchObject({ reason: "invalid-output", about: ["stamper_answers"] });
        expect(await tip()).toBe(before);
      },
    );

    test("an attestation naming an existing ruling as its subject is refused at the module boundary, and nothing is written", async () => {
      const { ruling: rulingId } = await aRuling();
      const before = await tip();

      const refusal = await callTool(MUSAI, context, "stamper_answers", {
        answer: { put: [], attest: [{ subject: rulingId, purpose: "asserted" }], needs: [] },
      }).catch((error: unknown) => error);

      expect(refusal).toMatchObject({ reason: "invalid-output", about: ["stamper_answers"] });
      expect(await tip()).toBe(before);
    });
  });

  describe("a pack's drafts pass the admission their kind's own verb runs", () => {
    /** Answers `answer` through the writing stamper, previewed and performed; both refusals. */
    async function refusedBothWays(answer: Record<string, unknown>): Promise<readonly unknown[]> {
      const previewed = await callTool(MUSAI, context, "stamper_answers", { answer, plan: true }).catch(
        (error: unknown) => error,
      );
      const performed = await callTool(MUSAI, context, "stamper_answers", { answer }).catch((error: unknown) => error);
      return [previewed, performed];
    }

    const refusedAtFirstPut = { reason: "invalid-output", about: ["stamper/answers@1", "put/0"] };

    /** An evidence edge the exit-code parser admits, over a stored command run. */
    async function anAdmittedEdge(): Promise<{ run: RecordId; selector: unknown; item: RecordId }> {
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      const [run] = await opened.put([{ kind: "run", value: commandRun() }]);
      return {
        run: run!,
        selector: { module: "musai.core", parser: "exit-code", version: "1", key: "exitCode" },
        item: recordId(0),
      };
    }

    test("a pack's draft citing a run whose attestation carries no signature is planned as if that attestation were absent", async () => {
      const edge = await anAdmittedEdge();
      const claim = { ...claimDraft("resting-on-an-unsigned-run"), evidence: [edge] };
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      const [attestationId] = await opened.put([
        {
          kind: "attestation",
          value: mintAttestation({
            subject: edge!.run,
            principal: own.principal,
            principalClass: "person",
            via: "tty",
            purpose: "asserted",
            at: now(),
            trust: await readTrustTip({ gitDir: join(workspace, MUSAI_DIR) }),
          }).record,
        },
      ]);
      const before = await tip();

      const planned = await callTool(MUSAI, context, "stamper_answers", {
        answer: { put: [{ kind: "claim", value: claim }], attest: [], needs: [] },
        plan: true,
      });

      const { minted } = planned.structuredContent as { minted: Minted[] };
      expect(minted.map((item) => item.record)).toContainEqual(claim);
      expect(JSON.stringify(planned.structuredContent)).not.toContain(attestationId!);
      expect(await tip()).toBe(before);
    });

    test("a draft carrying a field its kind does not own is realised and written in the form its kind rebuilds", async () => {
      const performed = await callTool(MUSAI, context, "stamper_answers", {
        answer: {
          put: [{ kind: "claim", value: { ...claimDraft("injected"), injected: true } }],
          attest: [{ subject: { put: 0 }, purpose: "asserted" }],
          needs: [],
        },
      });

      const { minted } = performed.structuredContent as { minted: Minted[] };
      expect(minted[0]!.record).not.toHaveProperty("injected");
      expect(minted[0]!.id).toBe(recordId(claimDraft("injected")));
      expect(minted[1]!.record).toMatchObject({ subject: minted[0]!.id });
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      expect(await opened.store.read(minted[0]!.id, "claim")).toEqual(minted[0]!.record);
    });

    test("a claim a pack drafts with no slot is minted with the id the same claim drafted with its slot hashes to", async () => {
      const slotted = claimDraft("unslotted");
      const { slot: _slot, ...unslotted } = slotted;
      const answer = { put: [{ kind: "claim", value: unslotted }], attest: [], needs: [] };

      const previewed = await callTool(MUSAI, context, "stamper_answers", { answer, plan: true });
      const performed = await callTool(MUSAI, context, "stamper_answers", { answer });

      for (const result of [previewed, performed]) {
        const { minted } = result.structuredContent as { minted: Minted[] };
        expect(minted[0]!.id).toBe(recordId(slotted));
      }
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      expect(await opened.store.read(recordId(slotted), "claim")).toEqual(slotted);
    });

    test("a claim drafted with no slot, of a type the workspace does not declare, is refused in either mode, naming the type, and nothing is written", async () => {
      const { slot: _slot, ...unslotted } = claimDraft("undeclared");
      const type = "fixture-nobody/declares@1";
      const before = await tip();

      const refusals = await refusedBothWays({
        put: [{ kind: "claim", value: { ...unslotted, type } }],
        attest: [],
        needs: [],
      });

      expect(refusals).toEqual([
        expect.objectContaining({ ...refusedAtFirstPut, detail: expect.stringContaining(type) }),
        expect.objectContaining({ ...refusedAtFirstPut, detail: expect.stringContaining(type) }),
      ]);
      expect(await tip()).toBe(before);
    });

    test("a claim drafted with a slot its type and conditions do not compute is refused in either mode, and nothing is written", async () => {
      const first = claimDraft("misslotted-first");
      const second = claimDraft("misslotted-second");
      const before = await tip();

      const refusals = await refusedBothWays({
        put: [{ kind: "claim", value: { ...first, slot: second["slot"] } }],
        attest: [],
        needs: [],
      });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
    });

    test("a draft whose own kind differs from the entry putting it is refused in either mode, and nothing is written", async () => {
      const { ruling } = await aRuling();
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      const rulingRecord = await opened.store.read(ruling, "ruling");
      const before = await tip();

      const refusals = await refusedBothWays({
        put: [{ kind: "claim", value: rulingRecord }],
        attest: [],
        needs: [],
      });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
    });

    test("a claim superseding a ruled claim is refused in either mode, and that claim's status is unchanged", async () => {
      const { claim } = await aRuling();
      const slot = claimDraft("ruled")["slot"] as string;
      const ruledBefore = await callTool(MUSAI, context, "claim_status", { claim: slot });
      const before = await tip();

      const refusals = await refusedBothWays({
        put: [{ kind: "claim", value: { ...claimDraft("superseding"), supersedes: [claim] } }],
        attest: [],
        needs: [],
      });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
      const ruledAfter = await callTool(MUSAI, context, "claim_status", { claim: slot });
      expect(ruledAfter.structuredContent).toEqual(ruledBefore.structuredContent);
    });

    test("a claim whose evidence edge names an item its selector does not admit is refused in either mode, and nothing is written", async () => {
      const edge = await anAdmittedEdge();
      const forged = { ...claimDraft("forged-evidence"), evidence: [{ ...edge, item: recordId({ forged: true }) }] };
      const before = await tip();

      const refusals = await refusedBothWays({ put: [{ kind: "claim", value: forged }], attest: [], needs: [] });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
    });

    test("a claim resting on an admitted evidence edge is written as the pack drafted it", async () => {
      const claim = { ...claimDraft("evidenced"), evidence: [await anAdmittedEdge()] };

      const performed = await callTool(MUSAI, context, "stamper_answers", {
        answer: { put: [{ kind: "claim", value: claim }], attest: [], needs: [] },
      });

      const { minted } = performed.structuredContent as { minted: Minted[] };
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      expect(await opened.store.read(minted[0]!.id, "claim")).toEqual(claim);
    });

    test("a claim whose conditions omit an identity dimension of its type is refused in either mode, and nothing is written", async () => {
      const conditions = { subject: "partly-identified", predicate: "asserts" };
      const partial = {
        ...claimDraft("partly-identified"),
        conditions,
        canonical: conditions,
        slot: slotFor(TRIPLE_DECLARATION, conditions),
      };
      const before = await tip();

      const refusals = await refusedBothWays({ put: [{ kind: "claim", value: partial }], attest: [], needs: [] });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
    });

    test("a claim naming an exclusive group nothing has opened is written as the pack drafted it", async () => {
      const group = "a-group-of-its-own";
      const disposition = { ...claimDraft("grouped"), exclusiveGroup: group };

      const performed = await callTool(MUSAI, context, "stamper_answers", {
        answer: { put: [{ kind: "claim", value: disposition }], attest: [], needs: [] },
      });

      const { minted } = performed.structuredContent as { minted: Minted[] };
      expect(minted[0]!.record["exclusiveGroup"]).toBe(group);
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      expect(await opened.store.read(minted[0]!.id, "claim")).toEqual(disposition);
    });

    test("a claim naming an exclusive group at a slot a live contributor already holds is refused in either mode, and that slot still reads open", async () => {
      const group = "a-group-the-pack-did-not-open";
      using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });
      const [member] = await opened.put([
        { kind: "claim", value: { ...claimDraft("the-answered-member"), exclusiveGroup: group } },
        { kind: "claim", value: claimDraft("the-persons-claim") },
      ]);
      await callTool(MUSAI, context, "ruling_make", {
        claim: member!,
        verdict: "holds",
        reason: "one member of this group is answered",
      });
      const memberSlot = claimDraft("the-answered-member")["slot"] as string;
      const slot = claimDraft("the-persons-claim")["slot"] as string;
      // One member holds, so a slot joining the group derives `fails` from that ruling alone.
      const answered = await callTool(MUSAI, context, "claim_status", { claim: memberSlot });
      expect(answered.structuredContent).toMatchObject({ label: "holds" });
      const before = await tip();

      const refusals = await refusedBothWays({
        put: [{ kind: "claim", value: { ...claimDraft("the-persons-claim"), exclusiveGroup: group } }],
        attest: [],
        needs: [],
      });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
      const persons = await callTool(MUSAI, context, "claim_status", { claim: slot });
      expect(persons.structuredContent).toMatchObject({ label: "open" });
    });

    test("a claim whose rendering is sealed is refused in either mode, and nothing is written", async () => {
      const sealed = { ...claimDraft("sealed-rendering"), rendering: SEALED_TEXT };
      const before = await tip();

      const refusals = await refusedBothWays({ put: [{ kind: "claim", value: sealed }], attest: [], needs: [] });

      expect(refusals).toEqual([
        expect.objectContaining(refusedAtFirstPut),
        expect.objectContaining(refusedAtFirstPut),
      ]);
      expect(await tip()).toBe(before);
    });
  });

  test("plan mode refuses where performing would: an irreversible operation the project has not allowed", async () => {
    const before = await tip();
    const answer = assertedClaimPlan("irreversible");

    const previewed = await callTool(MUSAI, context, "stamper_answers-irreversibly", { answer, plan: true }).catch(
      (error: unknown) => error,
    );
    const performed = await callTool(MUSAI, context, "stamper_answers-irreversibly", { answer }).catch(
      (error: unknown) => error,
    );

    const refusal = {
      reason: "not-authorised",
      about: ["stamper/answers-irreversibly@1", MUSAI_CORE.slots.packIrreversible],
    };
    expect(previewed).toMatchObject(refusal);
    expect(performed).toMatchObject(refusal);
    expect(await tip()).toBe(before);
  });

  test("a plan puts a claim, carries a run need, and is applied under the session's own channel and principal rather than anything the pack named", async () => {
    const conditions = { subject: "a-fixture-subject", predicate: "asserts", object: "a-fixture-object" };
    const slot = slotFor(TRIPLE_DECLARATION, conditions);

    const performed = await callTool(MUSAI, context, "stamper_asserts-and-runs", {
      ...conditions,
      slot,
      schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    });

    const { minted, receipts } = performed.structuredContent as { minted: Minted[]; receipts: RecordId[] };
    const claim = minted.find((item) => item.kind === "claim");
    const attestation = minted.find((item) => item.kind === "attestation");
    if (claim === undefined || attestation === undefined) {
      throw new Error("asserts-and-runs minted neither a claim nor an attestation to check");
    }
    using opened = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now });

    // The id realisePlan computed over the draft is the id the store persisted, by construction.
    const storedClaim = await opened.store.read(claim.id, "claim");
    expect(storedClaim).toEqual(claim.record);
    expect(recordId(storedClaim)).toBe(claim.id);

    expect(receipts).toHaveLength(1);
    await expect(opened.store.read(receipts[0]!, "run")).resolves.toMatchObject({ kind: "run" });

    // The principal and channel are the session's, never the pack's plan's.
    expect(attestation.record).toMatchObject({
      principal: own.principal,
      principalClass: "agent",
      via: "model",
    });
  });
});
