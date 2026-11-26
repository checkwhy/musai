import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OperationPlan, PlannedRecord } from "@musai/modules";
import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  type EvidenceEdge,
  type KernelError,
  KIND_CONTRACTS,
  type ModuleRecord,
  RECORD_KINDS,
  type RecordId,
  type RecordKind,
  type RulingRecord,
  recordId,
  renderSelector,
  type SealedValue,
  slotFor,
  TREE_SUBSTRATE_URI,
  versionString,
} from "@musai/records";
import { MUSAI_DIR, readTrustTip } from "@musai/store";
import {
  allowedSignersLine,
  FIXTURE_CORE,
  fixtureRunRecord,
  generateTestKey,
  installModuleRecord,
  installParserFixture,
  makeCheckout,
  manifestWithContributions,
  PARSER_FIXTURE_MODULE,
  PARSER_FIXTURE_SELECTOR,
  parserFixtureManifest,
  rewriteBlob,
  TRIPLE_DECLARATION,
  writeTrustFile,
} from "@musai/test-support";
import { mintAttestation } from "@musai/trust";
import { execa } from "execa";
import { describe, expect, onTestFinished, test } from "vitest";
import { buildAdmissionWorkspace } from "../src/admission.js";
import type { Mode } from "../src/context.js";
import { applyContributedOperation, type DraftAdmission } from "../src/contributed.js";
import { OperationError } from "../src/errors.js";
import { installedModules } from "../src/events.js";
import { verifiedEvidenceEdge } from "../src/evidence.js";
import { openWorkspace } from "../src/open-workspace.js";
import { type AppliedPlan, draftRefusal } from "../src/plan.js";
import { FIXTURE_CLOCK, type FixtureWorkspace, fixtureWorkspace, refusalOf } from "./fixture-distribution.js";

const OBSERVED: ClaimTypeDeclaration = { type: "fixture-contributed/observed@1", identityDimensions: ["subject"] };

const DECLARATION = {
  id: "fixture-pack/drafts",
  version: versionString("1"),
  effect: "write",
  authority: null,
} as const;
const OPERATION = "fixture-pack/drafts@1";

/** Admits every draft, so whatever is refused here the kernel refused on its own. */
const ADMITS_EVERYTHING: DraftAdmission = async () => {};

const SEALED: SealedValue = {
  $sealed: {
    alg: "aes-256-gcm",
    keyId: "a-key-this-workspace-never-held",
    ciphertext: "bm90LXRleHQtYW55Ym9keS1tZWFudC10by1yZWFk",
    digest: "b".repeat(64),
  },
};

function claimDraft(subject: string, supersedes: readonly RecordId[] = []): Record<string, unknown> {
  return {
    kind: "claim",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: OBSERVED.type,
    about: [],
    conditions: { subject },
    canonical: { subject },
    rendering: `${subject} is observed`,
    evidence: [],
    exclusiveGroup: null,
    supersedes: [...supersedes],
  };
}

function rulingDraft(claim: RecordId): RulingRecord {
  return {
    kind: "ruling",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
    over: { claim },
    verdict: "holds",
    reason: "the receipt bears it out",
    reads: [claim],
    supersedes: [],
  };
}

function planOf(...put: PlannedRecord[]): OperationPlan {
  return { put, attest: [], needs: [] };
}

function sealedAt(value: object, path: string): Record<string, unknown> {
  const [field, ...rest] = path.split(".").slice(1);
  const record = value as Record<string, unknown>;
  const replaced = rest.length === 0 ? SEALED : sealedAt(record[field!] as object, `$.${rest.join(".")}`);
  return { ...record, [field!]: replaced };
}

async function applied(
  workspace: FixtureWorkspace,
  plan: OperationPlan,
  mode: Mode,
  admitDrafts: DraftAdmission = ADMITS_EVERYTHING,
): Promise<AppliedPlan> {
  using opened = await openWorkspace({
    core: FIXTURE_CORE,
    workspace: workspace.dir,
    scope: workspace.scope,
    now: FIXTURE_CLOCK,
  });
  return await applyContributedOperation(plan, DECLARATION, opened, workspace.context({ mode }), admitDrafts);
}

/** The refusals `plan` draws previewed and performed, each checked to leave the tip unmoved. */
async function refusedBothWays(
  workspace: FixtureWorkspace,
  plan: OperationPlan,
  admitDrafts: DraftAdmission = ADMITS_EVERYTHING,
): Promise<readonly KernelError[]> {
  const before = await workspace.head();
  const previewed = await refusalOf(() => applied(workspace, plan, "plan", admitDrafts));
  const performed = await refusalOf(() => applied(workspace, plan, "perform", admitDrafts));
  expect(await workspace.head()).toBe(before);
  return [previewed, performed];
}

/** That `refusal` is the kernel's own over `put/<index>`, not a gate's or the distribution's. */
function expectKernelRefusal(refusal: KernelError, index: number, kind: RecordKind, detail: string): void {
  expect(refusal).toMatchObject({ reason: "invalid-output", about: [OPERATION, `put/${index}`] });
  expect(refusal.message).toBe(
    `${OPERATION} drafts a ${kind} at put ${index} that the kernel refuses of every draft: ${detail}`,
  );
}

describe("the kernel refuses what no distribution's admission may admit of a pack's drafts, whatever their kind", () => {
  test("refuses a draft superseding a record, whatever the distribution admits", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const [retired] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("retired") }]);
    const superseding: readonly PlannedRecord[] = [{ kind: "claim", value: claimDraft("superseding", [retired!]) }];

    for (const entry of superseding) {
      for (const refusal of await refusedBothWays(workspace, planOf(entry))) {
        expectKernelRefusal(
          refusal,
          0,
          entry.kind,
          `a ${entry.kind} that supersedes a record retires it, and that is an act its own verb asks authority for`,
        );
      }
    }

    const refusesEveryDraft: DraftAdmission = async () => {
      throw new OperationError({
        reason: "invalid-output",
        about: [OPERATION, "put/0"],
        detail: "the distribution refuses every draft",
      });
    };
    const admittedFirst = planOf({ kind: "claim", value: claimDraft("admitted first") }, superseding[0]!);
    for (const refusal of await refusedBothWays(workspace, admittedFirst, refusesEveryDraft)) {
      expectKernelRefusal(
        refusal,
        1,
        "claim",
        "a claim that supersedes a record retires it, and that is an act its own verb asks authority for",
      );
    }
  });

  test("refuses a pack's draft of a run for its kind before its succession or its sealed values", async () => {
    const workspace = await fixtureWorkspace();
    const [retired] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("retired") }]);
    const drafted = fixtureRunRecord("a run a pack says it ran");
    const runs: readonly object[] = [
      drafted,
      { ...drafted, supersedes: [retired!] },
      sealedAt(drafted, "$.observation.output"),
    ];

    for (const run of runs) {
      for (const refusal of await refusedBothWays(workspace, planOf({ kind: "run", value: run }))) {
        expectKernelRefusal(
          refusal,
          0,
          "run",
          "a pack drafts no run, since its kind's contract lets no pack draft one",
        );
      }
    }
  });

  test("refuses a pack's draft of an attestation, which the kernel alone mints under a key the workspace holds", async () => {
    const workspace = await fixtureWorkspace();
    const [run] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("attested") }]);
    const attestation = mintAttestation({
      subject: run!,
      principal: `key:SHA256:${"k".repeat(43)}`,
      principalClass: "person",
      via: "tty",
      purpose: "asserted",
      at: FIXTURE_CLOCK(),
      trust: await readTrustTip({ gitDir: join(workspace.dir, MUSAI_DIR) }),
    }).record;
    const plan = planOf({ kind: "attestation", value: attestation });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expectKernelRefusal(
        refusal,
        0,
        "attestation",
        "a pack drafts no attestation, since its kind's contract lets no pack draft one",
      );
    }
  });

  test("refuses a pack's draft of a module record, which only an install mints and which would re-pin the module of its name", async () => {
    const workspace = await fixtureWorkspace();
    const plan = planOf({
      kind: "module",
      value: {
        kind: "module",
        schemaVersion: CURRENT_SCHEMA_VERSIONS.module,
        name: "musai.core",
        version: versionString("1.0.0"),
        manifest: manifestWithContributions([]),
        bundle: null,
        build: null,
        supersedes: [],
      },
    });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expectKernelRefusal(
        refusal,
        0,
        "module",
        "a pack drafts no module, since its kind's contract lets no pack draft one",
      );
    }
  });

  test("refuses a pack's draft of a rule record, which nothing mints", async () => {
    const workspace = await fixtureWorkspace();
    const plan = planOf({
      kind: "rule",
      value: {
        kind: "rule",
        schemaVersion: CURRENT_SCHEMA_VERSIONS.rule,
        name: "a rule a pack states",
        scope: {},
        weight: "1",
        supersedes: [],
        contribution: null,
      },
    });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expectKernelRefusal(
        refusal,
        0,
        "rule",
        "a pack drafts no rule, since its kind's contract lets no pack draft one",
      );
    }
  });

  test("refuses a pack's draft of a ruling, which a distribution's own verb mints under its authority check", async () => {
    const workspace = await fixtureWorkspace();
    const [run] = await workspace.store().putMany([{ kind: "run", value: fixtureRunRecord("ruled over") }]);
    const plan = planOf({ kind: "ruling", value: rulingDraft(run!) });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expectKernelRefusal(
        refusal,
        0,
        "ruling",
        "a pack drafts no ruling, since its kind's contract lets no pack draft one",
      );
    }
  });

  test("refuses a sealed value at every path the contract of a kind a pack may draft declares sealable", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const unsealed: Readonly<Partial<Record<RecordKind, object>>> = { claim: claimDraft("sealed") };
    const sealable = RECORD_KINDS.filter((kind) => KIND_CONTRACTS[kind].packMayDraft).flatMap((kind) =>
      [...KIND_CONTRACTS[kind].sealedPaths].map((path) => ({ kind, path })),
    );
    expect([...new Set(sealable.map(({ kind }) => kind))].sort()).toEqual(Object.keys(unsealed).sort());

    for (const { kind, path } of sealable) {
      const sealed = planOf({ kind, value: sealedAt(unsealed[kind]!, path) });
      for (const refusal of await refusedBothWays(workspace, sealed)) {
        expectKernelRefusal(
          refusal,
          0,
          kind,
          `its ${path.slice("$.".length)} is sealed, and a value a pack hands over was sealed under no key this workspace holds`,
        );
      }
    }
  });

  test("refuses a pack's draft naming its own salt, which only the kernel mints", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const named = { ...claimDraft("a guessable draft"), salt: "5a".repeat(32) };

    for (const refusal of await refusedBothWays(workspace, planOf({ kind: "claim", value: named }))) {
      expectKernelRefusal(refusal, 0, "claim", "a pack names no salt: the kernel mints one where a draft asks for it");
    }
  });

  test("salts a pack's draft that asks, previewed and performed under one id", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const plan = planOf({ kind: "claim", value: claimDraft("a draft to salt"), salt: true });

    const previewed = await applied(workspace, plan, "plan");
    const performed = await applied(workspace, plan, "perform");
    expect(performed.minted).toEqual(previewed.minted);
    expect(performed.minted[0]!.record).toMatchObject({ salt: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

function tripleClaimDraft(subject: string, evidence: readonly EvidenceEdge[]): Record<string, unknown> {
  const conditions = { subject, predicate: "rests-on", object: "the-edges-it-cites" };
  return {
    kind: "claim",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: TRIPLE_DECLARATION.type,
    about: [],
    slot: slotFor(TRIPLE_DECLARATION, conditions),
    conditions,
    canonical: conditions,
    rendering: `${subject} rests on the edges it cites`,
    evidence: [...evidence],
    exclusiveGroup: null,
    supersedes: [],
  };
}

/** The parser fixture selects a run's exit code, so every edge on it admits that code's id. */
const CITED_RUN = fixtureRunRecord("the receipt a drafted edge cites");

const ADMITTED_ITEM = recordId(CITED_RUN.observation.exitCode);

/** The parser fixture, installed as this workspace's own key installs one. */
async function installVouchedParserFixture(workspace: FixtureWorkspace): Promise<void> {
  await installParserFixture(workspace.dir, workspace.scope, FIXTURE_CLOCK);
}

async function workspaceCitingARun(
  install: (workspace: FixtureWorkspace) => Promise<void> = installVouchedParserFixture,
): Promise<{ readonly workspace: FixtureWorkspace; readonly admitted: EvidenceEdge }> {
  const workspace = await fixtureWorkspace();
  await install(workspace);
  const [run] = await workspace.store().putMany([{ kind: "run", value: CITED_RUN }]);
  return { workspace, admitted: { run: run!, selector: PARSER_FIXTURE_SELECTOR, item: ADMITTED_ITEM } };
}

/** Stores a person's attestation over `subject` carrying no signature. */
async function unsignedPersonAttestationOf(workspace: FixtureWorkspace, subject: RecordId): Promise<void> {
  const key = await generateTestKey("unsigned");
  onTestFinished(() => rm(key.dir, { recursive: true, force: true }));
  await writeTrustFile(
    { gitDir: join(workspace.dir, MUSAI_DIR) },
    "allowed-signers",
    allowedSignersLine(workspace.key) + allowedSignersLine(key),
  );
  await workspace.store().putMany([
    {
      kind: "attestation",
      value: mintAttestation({
        subject,
        principal: key.principal,
        principalClass: "person",
        via: "tty",
        purpose: "asserted",
        at: FIXTURE_CLOCK(),
        trust: await readTrustTip({ gitDir: join(workspace.dir, MUSAI_DIR) }),
      }).record,
    },
  ]);
}

describe("the kernel re-admits every evidence edge a pack's draft cites, whatever the distribution admits", () => {
  test("refuses a drafted claim whose evidence edge names an item its selector does not admit", async () => {
    const { workspace, admitted } = await workspaceCitingARun();
    const forged = recordId({ fixture: "an item no selector admitted" });
    const plan = planOf({ kind: "claim", value: tripleClaimDraft("forged", [{ ...admitted, item: forged }]) });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expectKernelRefusal(
        refusal,
        0,
        "claim",
        `the edge on ${admitted.run} names item ${forged}, and its selector admits ${ADMITTED_ITEM}`,
      );
    }
  });

  test("admits a drafted claim citing a run whose attestation carries no signature, passing it over as if absent", async () => {
    const { workspace, admitted } = await workspaceCitingARun();
    await unsignedPersonAttestationOf(workspace, admitted.run);
    const claim = tripleClaimDraft("unsigned", [admitted]);

    const performed = await applied(workspace, planOf({ kind: "claim", value: claim }), "perform");

    expect(performed.minted).toEqual([{ id: recordId(claim), kind: "claim", record: claim }]);
  });

  test("refuses a drafted claim whose selector names a module installed with no bundle, workspace-incomplete, naming the module", async () => {
    const { workspace, admitted } = await workspaceCitingARun((bundleless) =>
      installModuleRecord(
        bundleless.dir,
        bundleless.scope,
        PARSER_FIXTURE_MODULE,
        parserFixtureManifest().contributions,
        FIXTURE_CLOCK,
      ),
    );
    const plan = planOf({ kind: "claim", value: tripleClaimDraft("bundleless", [admitted]) });

    for (const refusal of await refusedBothWays(workspace, plan)) {
      expect(refusal).toMatchObject({
        reason: "workspace-incomplete",
        code: "workspace",
        about: [PARSER_FIXTURE_MODULE],
      });
    }
  });

  test("admits a drafted claim resting on an edge its selector admits, and performs it", async () => {
    const { workspace, admitted } = await workspaceCitingARun();
    const claim = tripleClaimDraft("admitted", [admitted]);
    const plan = planOf({ kind: "claim", value: claim });
    const before = await workspace.head();

    const previewed = await applied(workspace, plan, "plan");
    expect(previewed.minted).toEqual([{ id: recordId(claim), kind: "claim", record: claim }]);
    expect(await workspace.head()).toBe(before);

    const performed = await applied(workspace, plan, "perform");
    expect(performed.minted).toEqual(previewed.minted);
    expect(await workspace.head()).not.toBe(before);
    expect(await workspace.store().read(recordId(claim), "claim")).toEqual(claim);
  });
});

describe("a throw carrying no reason leaves an admission's refusal as it was thrown, and an edge's admission names the selector and the run", () => {
  test("an admission answering a reasonless throw through draftRefusal leaves it as it was thrown, previewed and performed", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const defect = new Error("a defect in the distribution's admission");
    const answersADefect: DraftAdmission = async (_plan, _realised, operation) => {
      throw draftRefusal(defect, operation, 0, "claim", "the distribution");
    };
    const plan = planOf({ kind: "claim", value: claimDraft("defective") });

    for (const mode of ["plan", "perform"] as const) {
      await expect(applied(workspace, plan, mode, answersADefect)).rejects.toBe(defect);
    }
  });

  test("an edge whose selector's module path throws with no reason is refused invalid-input, naming the selector and the run", async () => {
    const { workspace, admitted } = await workspaceCitingARun();
    using opened = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: workspace.dir,
      scope: workspace.scope,
      now: FIXTURE_CLOCK,
    });
    const admissionWorkspace = {
      ...(await buildAdmissionWorkspace(opened, await installedModules(opened))),
      modulePath(): string {
        throw new Error("a defect in resolving the module's path");
      },
    };

    const refusal = await refusalOf(() =>
      verifiedEvidenceEdge(opened, admissionWorkspace, admitted.run, admitted.selector),
    );

    expect(refusal).toMatchObject({
      reason: "invalid-input",
      about: [renderSelector(admitted.selector), admitted.run],
      detail: "a defect in resolving the module's path",
    });
  });
});

describe("the kernel's pass loads no bundle for a plan citing no evidence edge", () => {
  test("a drafted claim citing no edge performs over a workspace one of whose installed bundles is missing from the blob store", async () => {
    const { workspace } = await workspaceCitingARun();
    using opened = await openWorkspace({
      core: FIXTURE_CORE,
      workspace: workspace.dir,
      scope: workspace.scope,
      now: FIXTURE_CLOCK,
    });
    const installed = (await installedModules(opened)).byName.get(PARSER_FIXTURE_MODULE)!;
    const bundle = (opened.read(installed.moduleRecordId) as ModuleRecord).bundle!;
    await rewriteBlob(workspace.dir, bundle, null);
    const claim = tripleClaimDraft("citing nothing", []);
    const before = await workspace.head();

    const performed = await applied(workspace, planOf({ kind: "claim", value: claim }), "perform");

    expect(performed.minted).toEqual([{ id: recordId(claim), kind: "claim", record: claim }]);
    expect(await workspace.head()).not.toBe(before);
  });
});

const INTERPRETED = "fixture-pack/interpreted";

interface TreeParameters {
  readonly recipes: readonly { readonly recipe: { readonly substrates: readonly unknown[] } }[];
}

/** A claim whose one recipe, in a rule's parameters, runs on the working tree in no repository. */
function treeClaimDraft(subject: string): Record<string, unknown> {
  const recipe = { command: ["true"], substrates: [{ name: "tree", uri: TREE_SUBSTRATE_URI }] };
  return {
    ...claimDraft(subject),
    conditions: { subject, [INTERPRETED]: JSON.stringify({ recipes: [{ name: "run", recipe }] }) },
  };
}

/** `plan` applied by a caller standing in `checkout`. */
async function appliedFrom(
  workspace: FixtureWorkspace,
  plan: OperationPlan,
  mode: Mode,
  checkout: string,
): Promise<AppliedPlan> {
  const context = workspace.context({ mode, checkout });
  using opened = await openWorkspace(context);
  return await applyContributedOperation(plan, DECLARATION, opened, context, ADMITS_EVERYTHING);
}

async function rootSubject(dir: string): Promise<string> {
  const roots = await execa("git", ["-C", dir, "rev-list", "--max-parents=0", "--reverse", "HEAD"]);
  return `git:${roots.stdout.split("\n")[0]!.trim()}`;
}

const JUDGE_MODULE = "fixture-judge";

/** A claim judged by `rule`, its parameters naming no recipe. */
function judgedDraft(subject: string, rule: string): Record<string, unknown> {
  return { ...claimDraft(subject), conditions: { subject, [rule]: "{}" } };
}

/** A workspace with a rule installed for each declaration, named for it. */
async function judgingWorkspace(): Promise<FixtureWorkspace> {
  const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
  const rules = (["always", "never"] as const).map((runsOnTree) => ({
    kind: "rule",
    id: `${JUDGE_MODULE}/${runsOnTree}`,
    version: versionString("1"),
    input: true,
    output: true,
    documentation: `a rule whose runs stand on the working tree: ${runsOnTree}`,
    runsOnTree,
  }));
  await installModuleRecord(workspace.dir, workspace.scope, JUDGE_MODULE, rules, FIXTURE_CLOCK);
  return workspace;
}

describe("a claim a pack drafts naming a rule whose runs stand on the working tree stands in the caller's repository", () => {
  test("stands the draft in the caller's repository though no recipe sits in its conditions", async () => {
    const workspace = await judgingWorkspace();
    const mine = await makeCheckout("mine");
    onTestFinished(() => mine.cleanup());
    const plan = planOf({ kind: "claim", value: judgedDraft("the run", `${JUDGE_MODULE}/always`) });

    const [minted] = (await appliedFrom(workspace, plan, "perform", mine.dir)).minted;

    const record = minted!.record as ClaimRecord;
    expect(record.conditions).toEqual({
      subject: "the run",
      [`${JUDGE_MODULE}/always`]: "{}",
      repository: await rootSubject(mine.dir),
    });
    expect(record.slot).toBe(slotFor(OBSERVED, record.conditions));
  });

  test("leaves a draft naming a rule whose runs stand on no working tree standing in no repository", async () => {
    const workspace = await judgingWorkspace();
    const mine = await makeCheckout("mine");
    onTestFinished(() => mine.cleanup());
    const plan = planOf({ kind: "claim", value: judgedDraft("the run", `${JUDGE_MODULE}/never`) });

    const [minted] = (await appliedFrom(workspace, plan, "perform", mine.dir)).minted;

    expect((minted!.record as ClaimRecord).conditions).toEqual({ subject: "the run", [`${JUDGE_MODULE}/never`]: "{}" });
  });

  test("stands the draft from a caller in a plain folder in that folder, by a name that is not its path", async () => {
    const workspace = await judgingWorkspace();
    const folder = await mkdtemp(join(tmpdir(), "musai-plain-folder-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    const plan = planOf({ kind: "claim", value: judgedDraft("the run", `${JUDGE_MODULE}/always`) });

    const [minted] = (await appliedFrom(workspace, plan, "plan", folder)).minted;

    expect(String((minted!.record as ClaimRecord).conditions["repository"])).toMatch(/^folder:[0-9a-f]{64}$/);
  });

  test("refuses the draft from a filesystem root, saying where to stand", async () => {
    const workspace = await judgingWorkspace();
    const plan = planOf({ kind: "claim", value: judgedDraft("the run", `${JUDGE_MODULE}/always`) });

    const refusal = await refusalOf(() => appliedFrom(workspace, plan, "perform", "/"));

    expect(refusal).toMatchObject({ reason: "invalid-input", about: ["/"] });
    expect(refusal.message).toBe(
      `refusing ${OPERATION}: it drafts a claim at put 0 that runs on the working tree: / is a filesystem root outside any git repository, too wide a folder for a claim to stand on; run it from the project's own folder, a git repository or not`,
    );
  });
});

describe("a claim a pack drafts that runs a recipe on the working tree stands in the caller's repository", () => {
  test("stands one draft in each of two repositories as two claims, the tree its recipe runs on naming each", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const mine = await makeCheckout("mine");
    const theirs = await makeCheckout("theirs");
    onTestFinished(() => Promise.all([mine.cleanup(), theirs.cleanup()]).then(() => undefined));
    const plan = planOf({ kind: "claim", value: treeClaimDraft("the run") });

    const claims = [];
    for (const checkout of [mine, theirs]) {
      const [minted] = (await appliedFrom(workspace, plan, "perform", checkout.dir)).minted;
      const record = minted!.record as ClaimRecord;
      const [tree] = (JSON.parse(record.conditions[INTERPRETED] as string) as TreeParameters).recipes[0]!.recipe
        .substrates;
      expect(record.conditions["repository"]).toBe(await rootSubject(checkout.dir));
      expect(tree).toEqual({
        name: "tree",
        uri: TREE_SUBSTRATE_URI,
        annotations: { repository: await rootSubject(checkout.dir) },
      });
      expect(record.slot).toBe(slotFor(OBSERVED, record.conditions));
      claims.push(record);
    }

    expect(claims[0]!.slot).not.toBe(claims[1]!.slot);
    expect(await rootSubject(mine.dir)).not.toBe(await rootSubject(theirs.dir));
  });

  test("leaves a drafted claim that runs nothing on a working tree standing in no repository", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const mine = await makeCheckout("mine");
    onTestFinished(() => mine.cleanup());

    const [minted] = (await appliedFrom(workspace, planOf({ kind: "claim", value: claimDraft("x") }), "plan", mine.dir))
      .minted;

    expect((minted!.record as ClaimRecord).conditions).toEqual({ subject: "x" });
  });

  test("refuses such a draft from the home directory, saying where to stand", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const home = await realpath(homedir());
    const plan = planOf({ kind: "claim", value: treeClaimDraft("the run") });

    for (const mode of ["plan", "perform"] as const) {
      const refusal = await refusalOf(() => appliedFrom(workspace, plan, mode, home));
      expect(refusal).toMatchObject({ reason: "invalid-input", about: [home] });
      expect(refusal.message).toBe(
        `refusing ${OPERATION}: it drafts a claim at put 0 that runs on the working tree: ${home} is the home directory outside any git repository, too wide a folder for a claim to stand on; run it from the project's own folder, a git repository or not`,
      );
    }
  });

  test("refuses a draft naming a repository whose recipe's tree names another, correcting neither", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const mine = await makeCheckout("mine");
    onTestFinished(() => mine.cleanup());
    const tree = { name: "tree", uri: TREE_SUBSTRATE_URI, annotations: { repository: "git:theirs" } };
    const parameters = JSON.stringify({
      recipes: [{ name: "run", recipe: { command: ["true"], substrates: [tree] } }],
    });
    const draft = {
      ...claimDraft("the run"),
      conditions: { subject: "the run", repository: "git:ours", [INTERPRETED]: parameters },
    };

    const refusal = await refusalOf(() =>
      appliedFrom(workspace, planOf({ kind: "claim", value: draft }), "plan", mine.dir),
    );

    expect(refusal).toMatchObject({ reason: "invalid-output", about: [OPERATION, "put/0"] });
    expect(refusal.message).toContain(
      `claim.conditions.${INTERPRETED} runs a recipe on a tree in the repository "git:theirs", and the claim stands in "git:ours"`,
    );
  });

  test("refuses a draft naming the slot computed without the repository, saying the kernel adds it", async () => {
    const workspace = await fixtureWorkspace({ claimTypes: [OBSERVED] });
    const mine = await makeCheckout("mine");
    onTestFinished(() => mine.cleanup());
    const draft = treeClaimDraft("the run");
    const named = { ...draft, slot: slotFor(OBSERVED, draft["conditions"] as Record<string, unknown>) };

    const refusal = await refusalOf(() =>
      appliedFrom(workspace, planOf({ kind: "claim", value: named }), "plan", mine.dir),
    );

    expect(refusal).toMatchObject({ reason: "invalid-output", about: [OPERATION, "put/0"] });
    expect(refusal.message).toContain(
      `names the slot its type and conditions compute without the repository ${await rootSubject(mine.dir)}, which the kernel adds to both`,
    );
  });
});
