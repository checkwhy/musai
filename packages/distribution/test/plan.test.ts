import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { OperationContext, Workspace } from "@musai/api-core";
import {
  type AdmittedDeclaration,
  admitPlan,
  OperationError,
  openWorkspace,
  perform,
  realisePlan,
} from "@musai/api-core";
import { buildModule, type ModuleArtefacts } from "@musai/devkit";
import { IndexDb } from "@musai/fold";
import type { OperationPlan } from "@musai/modules";
import {
  type AttestationRecord,
  type ClaimRecord,
  type Clock,
  CURRENT_SCHEMA_VERSIONS,
  type EffectClass,
  type PerformedRunRecord,
  type RecordKind,
  recordId,
  slotFor,
  timestamp,
  versionString,
} from "@musai/records";
import { initWorkspace, LOCAL_DIR, readTrustTip, SLOTS_CONFIG_KEY, Store } from "@musai/store";
import {
  blobStoreOf,
  fixedClock,
  foldedIndex,
  placeWorkspaceKey,
  type TestKey,
  vouchInstall,
  writeTrustFile,
} from "@musai/test-support";
import { mintAttestation } from "@musai/trust";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { CHECK_CLAIM_TYPE } from "../src/claim-ref.js";
import { MUSAI_CORE } from "../src/core.js";
import { installDistributionModule, readDistributionArtefacts } from "../src/distribution.js";
import { admitDrafts } from "../src/drafts.js";
import { mintRuling } from "../src/ruling-mint.js";

const BOOKED_AT = timestamp("2026-01-01T00:00:00.000Z");
const ATTESTED_AT = timestamp("2026-03-04T05:06:07.000Z");
const scope = "default";
/** A module whose rule holds tens of megabytes: inside the memory default, past a ceiling of 8. */
const ALLOCATES_MODULE_DIR = fileURLToPath(new URL("./fixtures/allocates", import.meta.url));

/** The operation key a refusal names for a plan realised under `declaring`. */
const REALISING = "fixture.write@1";

const SOMEONE = `key:SHA256:${"s".repeat(43)}`;
const SOMEONE_ELSE = `key:SHA256:${"e".repeat(43)}`;
const ARBITER = `key:SHA256:${"a".repeat(43)}`;

function declaring(authority: "rule" | null, effect: EffectClass = "write"): AdmittedDeclaration {
  return { id: "fixture.write", version: versionString("1"), effect, authority, contributed: false };
}

describe("a plan realised and performed", () => {
  let workspace: string;
  let artefacts: ModuleArtefacts;
  let held: DisposableStack;
  /** The workspace's own key, which a performed plan's attestations are signed with. */
  let own: TestKey;

  beforeAll(async () => {
    artefacts = await readDistributionArtefacts();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-plan-"));
    held = new DisposableStack();
    const { gitDir } = await initWorkspace(workspace, { now: fixedClock(BOOKED_AT) });
    own = await placeWorkspaceKey(gitDir, fixedClock(BOOKED_AT));
    const store = storeAt();
    using index = new IndexDb(":memory:");
    await index.fold(store);
    await installDistributionModule(artefacts, store, blobStoreOf(workspace), index);
  });

  afterEach(async () => {
    held.dispose();
    await rm(workspace, { recursive: true, force: true });
  });

  function storeAt(): Store {
    return new Store({ ctx: { gitDir: join(workspace, ".musai") }, scope, now: fixedClock(BOOKED_AT) });
  }

  function contextFor(fields: Partial<OperationContext> = {}): OperationContext {
    return { core: MUSAI_CORE, workspace, scope, now: fixedClock(ATTESTED_AT), ...fields };
  }

  async function opened(): Promise<Workspace> {
    return held.use(await openWorkspace({ core: MUSAI_CORE, workspace, scope, now: fixedClock(ATTESTED_AT) }));
  }

  /** Two claims of the check sentence type, drafted unwritten, which any workspace can mint. */
  async function draftedClaims(slug: string): Promise<OperationPlan["put"]> {
    const type = (await opened()).claimTypes.get(CHECK_CLAIM_TYPE)!;
    return ["first", "second"].map((which) => {
      const conditions = { statement: `${slug}: the ${which} sentence` };
      const value: ClaimRecord = {
        kind: "claim",
        supersedes: [],
        schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
        type: CHECK_CLAIM_TYPE,
        about: ["https://example.test/a"],
        slot: slotFor(type, conditions),
        conditions,
        canonical: conditions,
        rendering: conditions.statement,
        evidence: [],
        exclusiveGroup: null,
      };
      return { kind: "claim" as const, value };
    });
  }

  async function attestedPlan(): Promise<OperationPlan> {
    return { put: await draftedClaims("attested"), attest: [{ subject: { put: 0 }, purpose: "made" }], needs: [] };
  }

  test("a plan realised twice at one head answers with the same ids", async () => {
    const plan = await attestedPlan();
    const view = await opened();
    const first = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);
    const second = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);

    expect(first.minted.length).toBeGreaterThan(1);
    expect(second.minted.map((item) => item.id)).toEqual(first.minted.map((item) => item.id));
  });

  test("realising a plan writes nothing to the store", async () => {
    const plan = await attestedPlan();
    const before = await storeAt().tip();
    const realised = await realisePlan(plan, await opened(), contextFor({ via: "tty" }), REALISING, SOMEONE);

    expect(realised.minted.length).toBeGreaterThan(0);
    expect(await storeAt().tip()).toBe(before);
  });

  test("an attestation's principal, channel and instant come from the context and the workspace clock, never the plan", async () => {
    const plan = await attestedPlan();
    const realised = await realisePlan(plan, await opened(), contextFor({ via: "model" }), REALISING, SOMEONE);

    const attestations = realised.minted.filter((item) => item.kind === "attestation");
    expect(attestations).toHaveLength(1);
    const record = attestations[0]!.record as AttestationRecord;
    expect(record.principal).toBe(SOMEONE);
    expect(record.via).toBe("model");
    expect(record.principalClass).toBe("agent");
    expect(record.at).toBe(ATTESTED_AT);
    expect(record).toMatchObject({ subject: realised.minted[0]!.id });
  });

  test("an attestation naming a put entry the plan does not hold is refused, naming the index", async () => {
    const plan: OperationPlan = {
      put: await draftedClaims("short"),
      attest: [{ subject: { put: 7 }, purpose: "made" }],
      needs: [],
    };
    const refusal = await realisePlan(plan, await opened(), contextFor({ via: "tty" }), REALISING, SOMEONE).catch(
      (error: unknown) => error,
    );

    expect(refusal instanceof OperationError).toBe(true);
    expect(refusal).toMatchObject({ reason: "invalid-input", about: ["7"] });
    expect((refusal as Error).message).toContain("put entry 7");
  });

  test("a draft of a kind no admission covers is refused by entry rather than admitted in silence", async () => {
    const view = await opened();
    const [subject] = await view.put(await draftedClaims("uncovered"));
    const attestation = mintAttestation({
      subject: subject!,
      principal: SOMEONE,
      principalClass: "person",
      via: "tty",
      purpose: "made",
      at: ATTESTED_AT,
      trust: await readTrustTip({ gitDir: join(workspace, ".musai") }),
    });
    const plan: OperationPlan = { put: [{ kind: "attestation", value: attestation.record }], attest: [], needs: [] };
    const realised = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);

    const refusal = await admitDrafts(plan, realised, REALISING, view).catch((error: unknown) => error);

    expect(refusal instanceof OperationError).toBe(true);
    expect(refusal).toMatchObject({ reason: "invalid-output", about: [REALISING, "put/0"] });
  });

  test("a pack's claims asking for a salt realise to the same ids twice, each carrying its salt, and are admitted", async () => {
    const drafts = await draftedClaims("salted-pack-claims");
    const plan: OperationPlan = {
      put: drafts.map((entry) => ({ ...entry, salt: true as const })),
      attest: [],
      needs: [],
    };
    const view = await opened();

    const realised = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);
    await admitDrafts(plan, realised, REALISING, view);

    const again = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);
    expect(again.minted.map((item) => item.id)).toEqual(realised.minted.map((item) => item.id));
    for (const item of realised.minted) {
      expect(item.record).toMatchObject({ salt: expect.stringMatching(/^[0-9a-f]{64}$/) });
    }
  });

  test("a pack's claims drafted unsalted mint at the ids of their records and create no workspace key", async () => {
    const drafts = await draftedClaims("unsalted-claims");
    const plan: OperationPlan = { put: drafts, attest: [], needs: [] };
    const view = await opened();

    const realised = await realisePlan(plan, view, contextFor({ via: "tty" }), REALISING, SOMEONE);
    await admitDrafts(plan, realised, REALISING, view);

    expect(realised.minted.map((item) => item.id)).toEqual(
      drafts.map((entry) => recordId(entry.value as Record<string, unknown>)),
    );
    expect(await readdir(join(workspace, ".musai", LOCAL_DIR))).not.toContain("keys.json");
  });

  test("minted lists every put before every attestation", async () => {
    const plan = await attestedPlan();
    const realised = await realisePlan(plan, await opened(), contextFor({ via: "tty" }), REALISING, SOMEONE);

    expect(realised.minted).toHaveLength(plan.put.length + plan.attest.length);
    expect(realised.minted.map((item) => item.kind)).toEqual([
      ...plan.put.map((entry) => entry.kind),
      ...plan.attest.map(() => "attestation"),
    ]);
  });

  test("claims drafted with no slot realise to the ids their drafted slots give", async () => {
    const drafts = await draftedClaims("unslotted");
    const unslotted = drafts.map((entry) => {
      if (entry.kind !== "claim") {
        return entry;
      }
      const { slot: _slot, ...value } = entry.value as Record<string, unknown>;
      return { ...entry, value };
    });
    const view = await opened();

    const asDrafted = await realisePlan({ put: drafts, attest: [], needs: [] }, view, contextFor(), REALISING, SOMEONE);
    const derived = await realisePlan(
      { put: unslotted, attest: [], needs: [] },
      view,
      contextFor(),
      REALISING,
      SOMEONE,
    );

    expect(unslotted.filter((entry) => entry.kind === "claim")).not.toHaveLength(0);
    expect(derived.minted.map((item) => item.id)).toEqual(asDrafted.minted.map((item) => item.id));
  });

  test("a claim drafted with no slot and conditions that are not an object is refused by entry, naming the conditions", async () => {
    const drafts = await draftedClaims("unconditioned");
    const index = drafts.findIndex((entry) => entry.kind === "claim");
    const { slot: _slot, ...value } = drafts[index]!.value as Record<string, unknown>;
    const put = drafts.map((entry, at) =>
      at === index ? { ...entry, value: { ...value, conditions: "none" } } : entry,
    );

    const refusal = await realisePlan(
      { put, attest: [], needs: [] },
      await opened(),
      contextFor(),
      REALISING,
      SOMEONE,
    ).catch((error: unknown) => error);

    expect(refusal instanceof OperationError).toBe(true);
    expect(refusal).toMatchObject({ reason: "invalid-output", about: [REALISING, `put/${index}`] });
    expect((refusal as Error).message).toContain("conditions");
    expect((refusal as Error).message).not.toContain("slot must be");
  });

  test("performing a realised plan writes exactly what realising it showed, in one commit", async () => {
    const plan = await attestedPlan();
    const context = contextFor({ via: "tty" });
    const view = await opened();
    const realised = await realisePlan(plan, view, context, REALISING, own.principal);
    const before = await storeAt().tip();

    const applied = await perform(realised, plan.needs, view);

    expect(applied.minted).toEqual(realised.minted);
    const after = await storeAt().tip();
    const between = execFileSync("git", [
      "--git-dir",
      join(workspace, ".musai"),
      "rev-list",
      "--count",
      `${before}..${after}`,
    ]);
    expect(between.toString().trim()).toBe("1");
    for (const item of realised.minted) {
      expect(await storeAt().read(item.id, item.kind as RecordKind)).toEqual(item.record);
    }
  });

  test("a plan's invoke need is performed through the installed module rather than refused as unsupported, and a needs-only plan never calls the write", async () => {
    const context = contextFor();
    const view = await opened();
    const needs: OperationPlan["needs"] = [
      { kind: "invoke", contribution: "musai.core/whole-run", input: { output: "hello", exitCode: 0 } },
    ];
    const realised = await realisePlan({ put: [], attest: [], needs }, view, context, REALISING, SOMEONE);

    const before = await storeAt().tip();
    const put = vi.spyOn(view, "put");
    const applied = await perform(realised, needs, view);
    expect(applied.minted).toEqual([]);
    expect(applied.receipts).toEqual([]);
    expect(put).not.toHaveBeenCalled();
    expect(await storeAt().tip()).toBe(before);

    const unknown: OperationPlan["needs"] = [{ kind: "invoke", contribution: "musai.core/no-such", input: {} }];
    const refusal = await perform(realised, unknown, view).catch((error: unknown) => error);
    expect(refusal instanceof OperationError).toBe(true);
    expect((refusal as Error).message).toContain("holds no contribution of that id");
  });

  test("a plan's invoke need runs under the invocation limits the workspace's configuration assigns at the project layer", async () => {
    using folded = await foldedIndex(storeAt());
    const { moduleRecordId } = await buildModule(ALLOCATES_MODULE_DIR, storeAt(), {
      blobs: blobStoreOf(workspace),
      index: folded,
      now: fixedClock(BOOKED_AT),
    });
    await vouchInstall(storeAt(), moduleRecordId);
    const needs: OperationPlan["needs"] = [
      {
        kind: "invoke",
        contribution: "allocates/holds-after-allocating",
        input: {
          claimId: "allocating",
          conditions: {},
          evidence: [{ runId: `sha256:${"1".repeat(64)}`, exitCode: 0, output: "" }],
        },
      },
    ];
    const unboundedView = await opened();
    const unbounded = await realisePlan(
      { put: [], attest: [], needs },
      unboundedView,
      contextFor(),
      REALISING,
      SOMEONE,
    );
    expect((await perform(unbounded, needs, unboundedView)).receipts).toEqual([]);

    await writeTrustFile(
      { gitDir: join(workspace, ".musai") },
      "config.json",
      JSON.stringify({
        [SLOTS_CONFIG_KEY]: { [MUSAI_CORE.slots.invocationLimits]: { timeLimitMs: 2000, memoryLimitMb: 8 } },
      }),
    );
    const boundedView = await opened();
    const bounded = await realisePlan({ put: [], attest: [], needs }, boundedView, contextFor(), REALISING, SOMEONE);
    const refusal = await perform(bounded, needs, boundedView).catch((error: unknown) => error);

    expect(refusal instanceof OperationError).toBe(true);
    expect((refusal as Error).message).toContain("memory-limit");
  }, 60_000);

  test("a plan's run need declaring a name only the workspace's configuration marks secret records it as a keyed hash", async () => {
    const value = "bound-plain-declared-secret";
    await writeTrustFile(
      { gitDir: join(workspace, ".musai") },
      "config.json",
      JSON.stringify({ declaredNames: { LAYER_TOKEN: { secret: true } } }),
    );
    await writeFile(
      join(workspace, ".musai", "local", "bindings.json"),
      JSON.stringify({ LAYER_TOKEN: { secret: false, value } }),
      { mode: 0o600 },
    );
    const view = await opened();
    const needs: OperationPlan["needs"] = [
      {
        kind: "run",
        recipe: {
          command: ["node", "-e", "process.exit(0)"],
          workingDirectory: "/",
          environment: {},
          declared: [{ name: "LAYER_TOKEN", secret: false }],
          substrates: [],
          isolation: "hygiene",
        },
      },
    ];
    const realised = await realisePlan({ put: [], attest: [], needs }, view, contextFor(), REALISING, SOMEONE);

    const applied = await perform(realised, needs, view);

    expect(applied.receipts).toHaveLength(1);
    const receipt = (await storeAt().read(applied.receipts[0]!, "run")) as PerformedRunRecord;
    expect(receipt.observation.bindings).toEqual([
      expect.objectContaining({ name: "LAYER_TOKEN", secret: true, value: null, keyedHash: expect.any(String) }),
    ]);
  }, 30_000);

  describe("a plan's content against the effect its operation declares", () => {
    const runNeed: OperationPlan["needs"][number] = {
      kind: "invoke",
      contribution: "musai.core/whole-run",
      input: { output: "hello", exitCode: 0 },
    };

    test.each([
      [
        "puts a record",
        async (): Promise<OperationPlan> => ({ put: await draftedClaims("read"), attest: [], needs: [] }),
      ],
      ["attests", async (): Promise<OperationPlan> => ({ ...(await attestedPlan()), put: [] })],
      ["carries a need", async (): Promise<OperationPlan> => ({ put: [], attest: [], needs: [runNeed] })],
    ])("a read whose plan %s is refused invalid-output, naming the operation", async (_label, planOf) => {
      const plan = await planOf();
      const view = await opened();
      expect(() => admitPlan(plan, declaring(null, "read"), view, SOMEONE)).toThrow(
        expect.objectContaining({ reason: "invalid-output", about: ["fixture.write@1"] }),
      );
    });

    test("a write whose plan carries a need is refused invalid-output, naming the operation", async () => {
      const view = await opened();
      expect(() =>
        admitPlan({ put: [], attest: [], needs: [runNeed] }, declaring(null, "write"), view, SOMEONE),
      ).toThrow(expect.objectContaining({ reason: "invalid-output", about: ["fixture.write@1"] }));
    });

    test("a read with an empty plan, a write that puts and a performing plan with a need are admitted", async () => {
      const view = await opened();
      expect(() => admitPlan({ put: [], attest: [], needs: [] }, declaring(null, "read"), view, SOMEONE)).not.toThrow();
      const attested = await attestedPlan();
      expect(() => admitPlan(attested, declaring(null, "write"), view, SOMEONE)).not.toThrow();
      expect(() =>
        admitPlan({ put: [], attest: [], needs: [runNeed] }, declaring(null, "performs"), view, SOMEONE),
      ).not.toThrow();
    });
  });

  describe("an irreversible operation a pack contributes", () => {
    const irreversible: AdmittedDeclaration = {
      id: "fixture.pack/erase",
      version: versionString("1"),
      effect: "irreversible",
      authority: null,
      contributed: true,
    };

    test("is refused where the project's configuration says nothing, naming the operation and the slot", async () => {
      const view = await opened();
      const plan: OperationPlan = { put: await draftedClaims("refused"), attest: [], needs: [] };

      const refusal = (() => {
        try {
          admitPlan(plan, irreversible, view, SOMEONE);
          return undefined;
        } catch (error) {
          return error;
        }
      })();

      expect(refusal instanceof OperationError).toBe(true);
      expect(refusal).toMatchObject({
        reason: "not-authorised",
        about: ["fixture.pack/erase@1", MUSAI_CORE.slots.packIrreversible],
      });
      expect((refusal as Error).message).toContain("fixture.pack");
      expect((refusal as Error).message).toContain('"slots"');
    });

    test("is admitted where the project's configuration assigns the slot true", async () => {
      await writeTrustFile(
        { gitDir: join(workspace, ".musai") },
        "config.json",
        JSON.stringify({ slots: { [MUSAI_CORE.slots.packIrreversible]: true } }),
      );
      const view = await opened();
      const plan: OperationPlan = { put: await draftedClaims("allowed"), attest: [], needs: [] };

      expect(() => admitPlan(plan, irreversible, view, SOMEONE)).not.toThrow();
    });
  });

  describe("under a role matrix naming who may rule", () => {
    beforeEach(async () => {
      await writeTrustFile({ gitDir: join(workspace, ".musai") }, "roles", `${ARBITER} owner any\n`);
    });

    test("an operation declaring an authority is refused for a principal the matrix does not grant it", async () => {
      const plan = await attestedPlan();
      const view = await opened();

      expect(() => admitPlan(plan, declaring("rule"), view, SOMEONE_ELSE)).toThrow(
        expect.objectContaining({ reason: "not-authorised", about: [SOMEONE_ELSE, "rule"] }),
      );
    });

    test("an operation declaring an authority is refused where the context establishes no principal", async () => {
      const view = await opened();
      const plan: OperationPlan = { put: await draftedClaims("nobody"), attest: [], needs: [] };

      expect(() => admitPlan(plan, declaring("rule"), view, undefined)).toThrow(
        expect.objectContaining({ reason: "not-authorised", about: ["fixture.write@1", "rule"] }),
      );
    });

    test("an operation declaring an authority is admitted for a principal the matrix grants it", async () => {
      const plan = await attestedPlan();
      const view = await opened();

      expect(() => admitPlan(plan, declaring("rule"), view, ARBITER)).not.toThrow();
    });
  });

  /** `realisePlan` reads the clock once and `perform` applies its answer, so ids match under a live
   * clock; a test needing `MUSAI_NOW` would prove the pinned instant instead. */
  describe("the structural form: perform applies exactly what realisePlan showed, under a live clock", () => {
    function liveClock(): Clock {
      return (): ReturnType<Clock> => timestamp(new Date().toISOString());
    }

    /** Long enough that a second clock read would land on another millisecond. */
    async function letTheClockMove(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    test("records only: a plan of claims realised once and performed writes exactly the ids it showed", async () => {
      using view = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now: liveClock() });
      const context = contextFor({ via: "tty" });
      const plan: OperationPlan = { put: await draftedClaims("live-clock-records-only"), attest: [], needs: [] };

      const realised = await realisePlan(plan, view, context, REALISING, SOMEONE);
      await letTheClockMove();
      const applied = await perform(realised, plan.needs, view);

      expect(applied.minted.map((item) => item.id)).toEqual(realised.minted.map((item) => item.id));
      for (const item of applied.minted) {
        expect(await storeAt().read(item.id, item.kind as RecordKind)).toEqual(item.record);
      }
    });

    test("records and an attestation: a ruling plan realised once and performed writes exactly the ids and the instant it showed", async () => {
      using view = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now: liveClock() });
      const context = contextFor({ via: "tty" });
      const drafted = await draftedClaims("live-clock-ruling-claim");
      const [claimId] = await view.put(drafted);

      const rulingPlan = await mintRuling(view, {
        claim: claimId!,
        verdict: "holds",
        reason: "the structural invariant, not the clock, decides this",
        supersedes: [],
        via: "tty",
        principal: own.principal,
      });
      const plan: OperationPlan = { put: rulingPlan.put, attest: rulingPlan.attest, needs: [] };

      const realised = await realisePlan(plan, view, context, REALISING, own.principal);
      await letTheClockMove();
      const applied = await perform(realised, plan.needs, view);

      expect(applied.minted.map((item) => item.id)).toEqual(realised.minted.map((item) => item.id));
      for (const item of applied.minted) {
        expect(await storeAt().read(item.id, item.kind as RecordKind)).toEqual(item.record);
      }
    });

    test("a plan whose need names a binary no installed module declares is refused undeclared-binary, naming the binary, and writes nothing", async () => {
      using view = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now: liveClock() });
      const context = contextFor({ via: "tty" });
      const undeclared = "definitely-not-a-real-binary-musai-test";
      const plan: OperationPlan = {
        put: await draftedClaims("live-clock-undeclared"),
        attest: [],
        needs: [
          {
            kind: "run",
            recipe: {
              command: [undeclared],
              workingDirectory: "/",
              environment: {},
              declared: [],
              substrates: [],
              isolation: "hygiene",
            },
          },
        ],
      };
      const realised = await realisePlan(plan, view, context, REALISING, SOMEONE);
      const tip = await storeAt().tip();

      const refusal = await perform(realised, plan.needs, view).catch((error: unknown) => error);

      expect(refusal instanceof OperationError).toBe(true);
      expect(refusal).toMatchObject({ reason: "undeclared-binary", detail: expect.stringContaining(undeclared) });
      expect(await storeAt().tip()).toBe(tip);
    });

    test("a plan carrying a need: the ids realise showed still equal what perform wrote, with the need's receipt performed in between", async () => {
      using view = await openWorkspace({ core: MUSAI_CORE, workspace, scope, now: liveClock() });
      const context = contextFor({ via: "tty" });
      const plan: OperationPlan = {
        put: await draftedClaims("live-clock-needs"),
        attest: [],
        needs: [
          {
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
      };

      const realised = await realisePlan(plan, view, context, REALISING, SOMEONE);
      const applied = await perform(realised, plan.needs, view);

      expect(applied.minted.map((item) => item.id)).toEqual(realised.minted.map((item) => item.id));
      expect(applied.receipts).toHaveLength(1);
      for (const item of applied.minted) {
        expect(await storeAt().read(item.id, item.kind as RecordKind)).toEqual(item.record);
      }
    }, 30_000);
  });
});
