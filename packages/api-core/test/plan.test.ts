import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { OperationPlan } from "@musai/modules";
import {
  type ClaimRecord,
  CURRENT_SCHEMA_VERSIONS,
  type RecordId,
  recordId,
  slotFor,
  type Timestamp,
  timestamp,
  versionString,
} from "@musai/records";
import { MUSAI_DIR, readTrustTip } from "@musai/store";
import {
  allowedSignersLine,
  FIXTURE_CORE,
  fixedClock,
  fixtureRunRecord,
  generateTestKey,
  installFixtureCore,
  TRIPLE_CLAIM_TYPE,
  TRIPLE_DECLARATION,
} from "@musai/test-support";
import { mintAttestation } from "@musai/trust";
import { describe, expect, test, vi } from "vitest";
import { runHandler } from "../src/handler.js";
import {
  closingWorkspaces,
  openWorkspace,
  verifiedAttestationFor,
  verifiedAttestationsFor,
} from "../src/open-workspace.js";
import { type AdmittedDeclaration, admitPlan, attestOwn, perform, realisePlan } from "../src/plan.js";
import type { Workspace } from "../src/workspace.js";
import {
  FIXTURE_CLOCK,
  FIXTURE_INSTANT,
  type FixtureWorkspace,
  fixtureAttested,
  fixtureWorkspace,
  fixtureWrite,
  refusalOf,
} from "./fixture-distribution.js";

const RECORD_NEED = { kind: "record", id: recordId(fixtureRunRecord("needed")) } as const;

function declaration(overrides: Partial<AdmittedDeclaration>): AdmittedDeclaration {
  return {
    id: "fixture.declared",
    version: versionString("1"),
    effect: "write",
    authority: null,
    contributed: false,
    ...overrides,
  };
}

function plan(overrides: Partial<OperationPlan>): OperationPlan {
  return { put: [], attest: [], needs: [], ...overrides };
}

async function opened(workspace: FixtureWorkspace, now = FIXTURE_CLOCK): Promise<Workspace> {
  return workspace.keep(
    await openWorkspace({ workspace: workspace.dir, scope: workspace.scope, now, core: FIXTURE_CORE }),
  );
}

describe("admitPlan and realisePlan, the gates every operation's plan passes", () => {
  test("admitPlan refuses a read whose plan writes or carries needs, as invalid-output", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const read = declaration({ id: "fixture.reads", effect: "read" });
    const run = { kind: "run", value: fixtureRunRecord("written by a read") } as const;

    const putting = await refusalOf(() => admitPlan(plan({ put: [run] }), read, view, workspace.key.principal));
    expect(putting).toMatchObject({ reason: "invalid-output", code: "bug", about: ["fixture.reads@1"] });
    expect(putting.message).toContain("fixture.reads@1 declares a read, and its plan writes records");

    const attesting = await refusalOf(() =>
      admitPlan(plan({ attest: [{ subject: { put: 0 }, purpose: "made" }] }), read, view, workspace.key.principal),
    );
    expect(attesting.message).toContain("fixture.reads@1 declares a read, and its plan writes records");

    const needing = await refusalOf(() =>
      admitPlan(plan({ needs: [RECORD_NEED] }), read, view, workspace.key.principal),
    );
    expect(needing).toMatchObject({ reason: "invalid-output", about: ["fixture.reads@1"] });
    expect(needing.message).toContain("fixture.reads@1 declares a read, and its plan carries needs");

    expect(admitPlan(plan({}), read, view, workspace.key.principal)).toBeUndefined();
  });

  test("admitPlan refuses needs on an operation whose effect is neither performs nor irreversible", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const needing = plan({ needs: [RECORD_NEED] });

    const refusal = await refusalOf(() =>
      admitPlan(needing, declaration({ effect: "write" }), view, workspace.key.principal),
    );
    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["fixture.declared@1"] });
    expect(refusal.message).toContain("fixture.declared@1 declares write, and its plan carries needs");

    expect(admitPlan(needing, declaration({ effect: "performs" }), view, workspace.key.principal)).toBeUndefined();
    expect(admitPlan(needing, declaration({ effect: "irreversible" }), view, workspace.key.principal)).toBeUndefined();
  });

  test("admitPlan refuses an operation whose declared authority the acting principal does not hold, not-authorised", async () => {
    const [ruler, bystander] = await Promise.all([generateTestKey("ruler"), generateTestKey("bystander")]);
    const workspace = await fixtureWorkspace({
      roles: `${ruler.principal} delegate any\n`,
      allowedSigners: allowedSignersLine(ruler) + allowedSignersLine(bystander),
    });
    const before = await workspace.head();

    const refused = await refusalOf(() =>
      runHandler(
        fixtureAttested,
        { label: "by a bystander", key: bystander.keyPath },
        workspace.context({ via: "tty" }),
      ),
    );
    expect(refused).toMatchObject({
      reason: "not-authorised",
      code: "authority",
      about: [bystander.principal, "rule"],
    });
    expect(refused.message).toContain(
      `fixture.attested@1 needs rule, and the role matrix does not grant it to ${bystander.principal}`,
    );

    const previewed = await refusalOf(() =>
      runHandler(
        fixtureAttested,
        { label: "previewed", key: bystander.keyPath },
        workspace.context({ via: "tty", mode: "plan" }),
      ),
    );
    expect(previewed).toMatchObject({ reason: "not-authorised", about: [bystander.principal, "rule"] });

    const unlisted = await refusalOf(() =>
      runHandler(fixtureAttested, { label: "by the workspace's own key" }, workspace.context({ via: "tty" })),
    );
    expect(unlisted).toMatchObject({ reason: "not-authorised", about: [workspace.key.principal] });
    expect(unlisted.message).toContain("--key");
    expect(await workspace.head()).toBe(before);

    const ruled = await runHandler(
      fixtureAttested,
      { label: "by the ruler", key: ruler.keyPath },
      workspace.context({ via: "tty" }),
    );
    expect(ruled.minted[0]!.id).toEqual(recordId(fixtureRunRecord("by the ruler")));
    expect(await workspace.head()).not.toBe(before);
  });

  test("admitPlan refuses a making over a record the plan does not put", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const held = recordId(fixtureRunRecord("held"));

    const refusal = await refusalOf(() =>
      admitPlan(
        plan({ attest: [{ subject: { record: held }, purpose: "made" }] }),
        declaration({ authority: "rule" }),
        view,
        workspace.key.principal,
      ),
    );
    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["fixture.declared@1", held] });
    expect(refusal.message).toContain(`fixture.declared@1 asks for a made attestation over ${held}`);
  });

  test("admitPlan refuses a disputing over a record its own plan puts", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const refusal = await refusalOf(() =>
      admitPlan(
        plan({ attest: [{ subject: { put: 0 }, purpose: "disputed" }] }),
        declaration({ authority: "rule" }),
        view,
        workspace.key.principal,
      ),
    );
    expect(refusal.message).toContain("a disputing is only over a record held already");
  });

  test("realisePlan restates a held record once per machine writer and never for a person", async () => {
    const workspace = await fixtureWorkspace();
    const written = await runHandler(fixtureWrite, { label: "held" }, workspace.context({ via: "tty" }));
    const held = written.minted[0]!.id;
    const restating = plan({ attest: [{ subject: { record: held }, purpose: "asserted" }] });
    const realise = async (via: "model" | "tty") =>
      realisePlan(
        restating,
        await opened(workspace),
        workspace.context({ via }),
        "fixture.restates@1",
        workspace.key.principal,
      );

    const machine = await realise("model");
    expect(machine.minted).toHaveLength(1);
    expect(machine.minted[0]!.record).toMatchObject({ subject: held, purpose: "asserted", principalClass: "agent" });
    await expect(realise("tty")).rejects.toThrow("adds no writer to any: nothing to land");
  });

  test("realisePlan refuses a plan that attests where no principal was resolved, minting nothing", async () => {
    const workspace = await fixtureWorkspace();
    const context = workspace.context({ via: "tty" });
    const written = await runHandler(fixtureWrite, { label: "held" }, context);
    const held = written.minted[0]!.id;
    const view = await opened(workspace);

    const refusal = await refusalOf(() =>
      realisePlan(
        plan({ attest: [{ subject: { record: held }, purpose: "asserted" }] }),
        view,
        context,
        "fixture.releases@1",
        undefined,
      ),
    );
    expect(refusal).toMatchObject({ reason: "invalid-input", about: ["principal"] });
  });

  test("realisePlan refuses an attestation over a record the store does not hold, naming it", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const absent = recordId(fixtureRunRecord("never written"));

    const refusal = await refusalOf(() =>
      realisePlan(
        plan({ attest: [{ subject: { record: absent }, purpose: "asserted" }] }),
        view,
        workspace.context({ via: "tty" }),
        "fixture.attests@1",
        workspace.key.principal,
      ),
    );
    expect(refusal).toMatchObject({ reason: "no-such-record", about: [absent] });
  });

  test("realisePlan refuses a put entry its kind's validation refuses as invalid-output naming the entry", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const valid = { kind: "run", value: fixtureRunRecord("valid") } as const;
    const malformed = { kind: "run", value: { ...fixtureRunRecord("malformed"), determinism: "sometimes" } } as const;

    const invalid = await refusalOf(() =>
      realisePlan(
        plan({ put: [valid, malformed] }),
        view,
        workspace.context(),
        "fixture.write@1",
        workspace.key.principal,
      ),
    );
    expect(invalid).toMatchObject({ reason: "invalid-output", about: ["fixture.write@1", "put/1"] });
    expect(invalid.message).toContain("fixture.write@1 drafts a run at put 1 that is not a valid record");

    const misfiled = await refusalOf(() =>
      realisePlan(
        plan({ put: [{ kind: "claim", value: fixtureRunRecord("filed as a claim") }] }),
        view,
        workspace.context(),
        "fixture.write@1",
        workspace.key.principal,
      ),
    );
    expect(misfiled).toMatchObject({ reason: "invalid-output", about: ["fixture.write@1", "put/0"] });
    expect(misfiled.message).toContain("fixture.write@1 drafts a claim at put 0 that is a run record");
  });

  test("realisePlan refuses an attestation intent with no channel, invalid-input", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const attesting = plan({
      put: [{ kind: "run", value: fixtureRunRecord("attested") }],
      attest: [{ subject: { put: 0 }, purpose: "made" }],
    });

    const noChannel = await refusalOf(() =>
      realisePlan(attesting, view, workspace.context(), "fixture.attests@1", workspace.key.principal),
    );
    expect(noChannel).toMatchObject({ reason: "invalid-input", about: ["via"] });
  });

  test("realisePlan mints the same ids twice under one clock", async () => {
    const workspace = await fixtureWorkspace();
    const drafted = fixtureRunRecord("attested");
    const attesting = plan({
      put: [{ kind: "run", value: drafted }],
      attest: [{ subject: { put: 0 }, purpose: "made" }],
    });
    const context = workspace.context({ via: "tty" });
    const trust = await readTrustTip({ gitDir: join(workspace.dir, MUSAI_DIR) });
    const attestationAt = (at: Timestamp): RecordId =>
      mintAttestation({
        subject: recordId(drafted),
        principal: workspace.key.principal,
        principalClass: "person",
        via: "tty",
        purpose: "made",
        at,
        trust,
      }).id;
    const expected = [recordId(drafted), attestationAt(FIXTURE_INSTANT)];

    const view = await opened(workspace);
    const first = await realisePlan(attesting, view, context, "fixture.attests@1", workspace.key.principal);
    const second = await realisePlan(attesting, view, context, "fixture.attests@1", workspace.key.principal);

    expect(first.minted.map((item) => item.id)).toEqual(expected);
    expect(second.minted.map((item) => item.id)).toEqual(expected);

    const later = timestamp("2026-01-02T00:00:00.000Z");
    const underLater = await realisePlan(
      attesting,
      await opened(workspace, fixedClock(later)),
      context,
      "fixture.attests@1",
      workspace.key.principal,
    );
    expect(underLater.minted.map((item) => item.id)).toEqual([recordId(drafted), attestationAt(later)]);
  });
});

describe("the slots a plan is admitted and performed under, over a workspace no installed module of which declares them", () => {
  test("a plan with a need over a workspace no installed module of which declares the resolution-age slot refuses workspace-incomplete naming it", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const needing = plan({ needs: [RECORD_NEED] });
    const realised = await realisePlan(needing, view, workspace.context(), "fixture.needs@1", workspace.key.principal);
    const before = await workspace.head();

    const refusal = await refusalOf(() => perform(realised, needing.needs, view));

    expect(refusal).toMatchObject({
      reason: "workspace-incomplete",
      code: "workspace",
      about: [FIXTURE_CORE.slots.resolutionAge],
    });
    expect(await workspace.head()).toBe(before);
  });

  test("a plan with a need over a workspace whose distribution declares no core refuses workspace-incomplete naming the slot", async () => {
    const workspace = await fixtureWorkspace();
    await installFixtureCore(workspace.dir, workspace.scope, FIXTURE_CLOCK);
    const view = workspace.keep(
      await openWorkspace({ workspace: workspace.dir, scope: workspace.scope, now: FIXTURE_CLOCK }),
    );
    const needing = plan({ needs: [RECORD_NEED] });
    const realised = await realisePlan(needing, view, workspace.context(), "fixture.needs@1", workspace.key.principal);

    const refusal = await refusalOf(() => perform(realised, needing.needs, view));

    expect(refusal).toMatchObject({ reason: "workspace-incomplete", code: "workspace", about: ["resolutionAge"] });
  });

  test("a plan with a need performs under a second distribution's core alone, its slots read by the ids it declares", async () => {
    const workspace = await fixtureWorkspace();
    await installFixtureCore(workspace.dir, workspace.scope, FIXTURE_CLOCK);
    const [needed] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("needed") }]);
    const view = await opened(workspace);
    const needing = plan({ needs: [{ kind: "record", id: needed! }] });
    const realised = await realisePlan(needing, view, workspace.context(), "fixture.needs@1", workspace.key.principal);

    await expect(perform(realised, needing.needs, view)).resolves.toBeDefined();
    expect(view.index.contributionsOf("slot").map((row) => row.moduleName)).not.toContain("musai.core");
  });

  test("a contributed irreversible operation over a workspace declaring no pack-irreversible slot refuses the same, naming it", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const irreversible = declaration({ id: "fixture-pack/irreversible", effect: "irreversible", contributed: true });

    const refusal = await refusalOf(() => admitPlan(plan({}), irreversible, view, workspace.key.principal));

    expect(refusal).toMatchObject({
      reason: "workspace-incomplete",
      code: "workspace",
      about: [FIXTURE_CORE.slots.packIrreversible],
    });
  });
});

describe("a plan asks the kernel to salt a draft, and never names the salt", () => {
  function atom(): ClaimRecord {
    const conditions = { subject: "urn:loom:mara", predicate: "is", object: "the heir" };
    return {
      kind: "claim",
      supersedes: [],
      schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
      type: TRIPLE_CLAIM_TYPE,
      about: [],
      slot: slotFor(TRIPLE_DECLARATION, conditions),
      conditions,
      canonical: conditions,
      rendering: "Mara is the heir.",
      evidence: [],
      exclusiveGroup: null,
    };
  }

  test("realisePlan salts a draft that asks, and the perform after it writes the id the plan showed", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const context = workspace.context({ via: "tty" });
    const salting = plan({
      put: [{ kind: "claim", value: atom(), salt: true }],
      attest: [{ subject: { put: 0 }, purpose: "made" }],
    });

    const realised = await realisePlan(salting, view, context, "fixture.salts@1", workspace.key.principal);
    const [claim, attestation] = realised.minted;
    expect(claim!.id).not.toBe(recordId(atom()));
    expect(claim!.record).toEqual({ ...atom(), salt: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(attestation!.record).toMatchObject({ subject: claim!.id });

    const again = await realisePlan(salting, view, context, "fixture.salts@1", workspace.key.principal);
    expect(again.minted.map((item) => item.id)).toEqual(realised.minted.map((item) => item.id));

    await perform(realised, [], view);
    expect(view.read(claim!.id)).toEqual(claim!.record);
  });

  test("realisePlan refuses an invalid draft naming the position it holds in the plan", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const invalidClaim = { kind: "claim", value: { kind: "claim" } } as const;

    const refusal = await refusalOf(() =>
      realisePlan(
        plan({ put: [{ kind: "claim", value: atom() }, invalidClaim] }),
        view,
        workspace.context(),
        "fixture.drafts@1",
        workspace.key.principal,
      ),
    );

    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["fixture.drafts@1", "put/1"] });
    expect(refusal.message).toContain("drafts a claim at put 1");
  });

  test("realisePlan salts nothing once an earlier draft of the plan is refused", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const salted = vi.spyOn(view.store, "salted");
    const invalidClaim = { kind: "claim", value: { kind: "claim" } } as const;

    await refusalOf(() =>
      realisePlan(
        plan({ put: [invalidClaim, { kind: "claim", value: atom(), salt: true }] }),
        view,
        workspace.context(),
        "fixture.drafts@1",
        workspace.key.principal,
      ),
    );

    expect(salted).not.toHaveBeenCalled();
  });

  test("realisePlan refuses a draft asking for a salt and naming one, as invalid-output naming the entry", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const named = { kind: "claim", value: { ...atom(), salt: "5a".repeat(32) }, salt: true } as const;

    const refusal = await refusalOf(() =>
      realisePlan(plan({ put: [named] }), view, workspace.context(), "fixture.salts@1", workspace.key.principal),
    );
    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["fixture.salts@1", "put/0"] });
    expect(refusal.message).toContain("names a salt");
  });

  test("realisePlan puts a salted record the fold already holds as it stands", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const context = workspace.context();
    const first = await realisePlan(
      plan({ put: [{ kind: "claim", value: atom(), salt: true }] }),
      view,
      context,
      "fixture.salts@1",
      workspace.key.principal,
    );
    await perform(first, [], view);
    const held = first.minted[0]!;

    const again = await realisePlan(
      plan({ put: [{ kind: "claim", value: held.record }] }),
      view,
      context,
      "fixture.salts@1",
      workspace.key.principal,
    );
    expect(again.minted.map((item) => item.id)).toEqual([held.id]);
  });

  test("realisePlan refuses to salt a kind no writer salts, as invalid-output naming the entry", async () => {
    const workspace = await fixtureWorkspace();
    const view = await opened(workspace);
    const refusal = await refusalOf(() =>
      realisePlan(
        plan({ put: [{ kind: "run", value: fixtureRunRecord("salted"), salt: true }] }),
        view,
        workspace.context(),
        "fixture.salts@1",
        workspace.key.principal,
      ),
    );
    expect(refusal).toMatchObject({ reason: "invalid-output", about: ["fixture.salts@1", "put/0"] });
    expect(refusal.message).toContain("a run is never salted");
  });
});

describe("an attestation that does not count is passed over, and the call says so", () => {
  /** A run the store holds with no attestation, and `count` unsigned makings of it planted. */
  async function planted(workspace: FixtureWorkspace, count: number): Promise<{ subject: RecordId; ids: RecordId[] }> {
    const [subject] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("planted over") }]);
    const trust = await readTrustTip({ gitDir: join(workspace.dir, MUSAI_DIR) });
    const ids = await workspace.store().putMany(
      Array.from({ length: count }, (_, at) => ({
        kind: "attestation" as const,
        value: mintAttestation({
          subject: subject!,
          principal: workspace.key.principal,
          principalClass: "person",
          via: "tty",
          purpose: "made",
          at: timestamp(`2025-06-0${at + 1}T00:00:00.000Z`),
          trust,
        }).record,
      })),
    );
    return { subject: subject!, ids };
  }

  test("a planted unsigned making by the signer does not stand in for the signed one a verb writes", async () => {
    const workspace = await fixtureWorkspace();
    const { subject, ids } = await planted(workspace, 1);
    const view = await opened(workspace);

    const made = await attestOwn(view, workspace.context({ via: "tty" }), subject, "made");

    expect(made).not.toBe(ids[0]);
    expect(await workspace.store().readSidecar(made)).not.toBeNull();
    expect(await verifiedAttestationFor(view, subject)).toMatchObject({ principal: workspace.key.principal });
  });

  test("an assertion names the session the surface was handed, and each session asserts once", async () => {
    const workspace = await fixtureWorkspace();
    const { subject } = await planted(workspace, 0);
    const first = { harness: "claude-code", id: "session-one" };
    const view = await opened(workspace);

    const asserted = await attestOwn(view, workspace.context({ via: "model", session: first }), subject, "asserted");
    const again = await attestOwn(view, workspace.context({ via: "model", session: first }), subject, "asserted");
    const other = await attestOwn(
      view,
      workspace.context({ via: "model", session: { harness: "claude-code", id: "session-two" } }),
      subject,
      "asserted",
    );

    expect(again).toBe(asserted);
    expect(other).not.toBe(asserted);
    expect(view.read(asserted)).toMatchObject({ purpose: "asserted", principalClass: "agent", session: first });
  });

  test("a call whose readers pass attestations over is told once how many and why", async () => {
    const workspace = await fixtureWorkspace();
    const { subject } = await planted(workspace, 2);
    const notices: string[] = [];

    await closingWorkspaces(
      async () => {
        const view = await openWorkspace(workspace.context());
        expect(await verifiedAttestationFor(view, subject)).toBeNull();
        expect(await verifiedAttestationsFor(view, subject)).toEqual([]);
      },
      (notice) => {
        notices.push(notice);
      },
    );

    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("passed over 2 attestations as if absent");
    expect(notices[0]).toContain("2 carry no signature");
    expect(notices[0]).not.toContain("run `init`");
  });

  test("a workspace holding no signing key of its own, as one made before signing, is told to run init", async () => {
    const workspace = await fixtureWorkspace();
    const { subject } = await planted(workspace, 1);
    const notices: string[] = [];

    await closingWorkspaces(
      async () => {
        const view = await openWorkspace(workspace.context());
        await verifiedAttestationFor(view, subject);
        await rm(join(view.localDir, "signing"), { recursive: true, force: true });
      },
      (notice) => {
        notices.push(notice);
      },
    );

    expect(notices).toEqual([expect.stringContaining("run `init`")]);
  });
});
