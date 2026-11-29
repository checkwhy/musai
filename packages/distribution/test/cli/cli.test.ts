import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type DerivationJson, EVIDENCE_ORDER, formatFloorDecision, formatSetAsideDecision } from "@musai/api-core";
import {
  ACTIONS,
  ANY_SCOPE,
  BRIEF_MEDIA_TYPE,
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CREW_MEDIA_TYPE,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  type EvidenceEdge,
  MODEL_MEDIA_TYPE,
  type PerformedRunRecord,
  type RecordId,
  type RulingRecord,
  type RunRecord,
  rawId,
  recordId,
  recordPath,
  renderSelector,
  slotFor,
  timestamp,
  versionString,
} from "@musai/records";
import { performRecipe, RUNNER_PERFORMER } from "@musai/run";
import { gitRevParse, readTrustBranch, readTrustTip, Store } from "@musai/store";
import {
  allowedSignersLine,
  commitAroundTheStore,
  copyCleanModule,
  type FixtureRepo,
  fixWorkspaceKey,
  generateTestKey,
  landAttestation,
  makeFixtureRepo,
  operatorEnvironment,
  removeTrustFile,
  type TestKey,
  writeFixtureRecords,
  writeTrustFile,
} from "@musai/test-support";
import { may, mintAttestation, parseAllowedSigners, parseRoles, roleMatrix, signAttestation } from "@musai/trust";
import { type ExecaError, execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { installerKey, installerLines, vouchForModules } from "../vouch.js";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));

const FIXED_INSTANT = timestamp("2026-01-01T00:00:00.000Z");

const CLAIM_TYPE = "musai.demo/claim@1";
const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: CLAIM_TYPE, identityDimensions: ["id"] };

/** The three role descriptors a testimony run's recipe always carries. */
function testimonyRoleSubstrates(): RunRecord["recipe"]["substrates"] {
  return [
    { mediaType: BRIEF_MEDIA_TYPE, digest: { sha256: "a".repeat(64) } },
    { mediaType: CREW_MEDIA_TYPE, digest: { sha256: "b".repeat(64) } },
    { mediaType: MODEL_MEDIA_TYPE, uri: "model://anthropic/claude" },
  ];
}

function runRecord(runKind: PerformedRunRecord["runKind"], output: string): PerformedRunRecord {
  const isTestimony = runKind === "testimony";
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind,
    performer: RUNNER_PERFORMER,
    determinism: "nondeterministic",
    recipe: {
      command: isTestimony ? ["ask", "musai.core/judge"] : [],
      workingDirectory: isTestimony ? "" : "/",
      environment: {},
      declared: [],
      substrates: isTestimony ? testimonyRoleSubstrates() : [],
      isolation: isTestimony ? "none" : "hygiene",
    },
    observation: {
      resolved: [],
      isolationHeld: isTestimony ? "none" : "hygiene",
      binaries: [],
      bindings: [],
      output,
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: FIXED_INSTANT,
      finishedAt: FIXED_INSTANT,
      reads: [],
      cost: {},
    },
  };
}

function slotOf(id: string): string {
  return slotFor(CLAIM_DECLARATION, { id });
}

/** An evidence edge from `run`; the key only tells fixtures apart. */
function edge(run: RecordId, key: string): EvidenceEdge {
  return {
    run,
    selector: { module: "musai.core", parser: "exit-code", version: versionString("1"), key },
    item: recordId({ run, key }),
  };
}

function rendered(key: string): string {
  return renderSelector({ module: "musai.core", parser: "exit-code", version: versionString("1"), key });
}

function claimRecord(id: string, evidence: ClaimRecord["evidence"], statement = id): ClaimRecord {
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CLAIM_TYPE,
    about: [],
    slot: slotOf(id),
    conditions: { id },
    canonical: { statement },
    rendering: statement,
    evidence,
    exclusiveGroup: null,
  };
}

/** Stores a ruling over `claimId`, decided over what it cites, and the attestation `by` signs. */
async function writeRuling(
  repo: FixtureRepo,
  options: {
    readonly claimId: RecordId;
    readonly verdict: "holds" | "fails";
    readonly reason: string;
    readonly by: TestKey;
    readonly principalClass: "person" | "agent";
    readonly citing?: readonly RecordId[];
  },
): Promise<RecordId> {
  const ruling: RulingRecord = {
    kind: "ruling",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
    over: { claim: options.claimId },
    verdict: options.verdict,
    reason: options.reason,
    reads: [...(options.citing ?? [])],
  };
  const [rulingId] = await writeFixtureRecords(repo, [{ kind: "ruling", value: ruling }]);
  await attested(repo, rulingId!, options.by, options.principalClass, "made");
  return rulingId!;
}

/** Lands `by`'s signed attestation over `subject`, under the trust's tip. */
async function attested(
  repo: FixtureRepo,
  subject: RecordId,
  by: TestKey,
  principalClass: "person" | "agent",
  purpose: "made" | "asserted",
): Promise<RecordId> {
  return landAttestation(
    repo,
    { subject, principal: by.principal, principalClass, via: "tty", purpose, at: FIXED_INSTANT },
    by,
  );
}

let arbiter: Promise<TestKey> | undefined;

/** One key the tests name as a person ruling, registered only where a test's trust lists it. */
function arbiterKey(): Promise<TestKey> {
  arbiter ??= generateTestKey("arbiter");
  return arbiter;
}

afterAll(async () => {
  if (arbiter !== undefined) {
    await rm((await arbiter).dir, { recursive: true, force: true });
  }
});

interface StatusLine {
  readonly label: string;
  readonly reason: string | null;
  readonly via: string;
  readonly winner: string;
  readonly rival: string | null;
  readonly agreeing: number;
  readonly decidedBy: { readonly kind: string; readonly id: string } | null;
  readonly decidedOnStaleEvidence: boolean;
}

/** `status --json`'s answer, read as the fields these tests compare. */
function parseStatusJson(stdout: string): StatusLine {
  const output = JSON.parse(stdout) as {
    label: string;
    reason: string | null;
    decidedBy: StatusLine["decidedBy"];
    decidedOnStaleEvidence?: true;
    comparison: { winner: string; rival: string | null; via: string; corroborated: string[] };
  };
  return {
    label: output.label,
    reason: output.reason,
    via: output.comparison.via,
    winner: output.comparison.winner,
    rival: output.comparison.rival,
    agreeing: output.comparison.corroborated.length,
    decidedBy: output.decidedBy,
    decidedOnStaleEvidence: output.decidedOnStaleEvidence === true,
  };
}

interface DerivationLine {
  readonly indent: number;
  readonly label: string;
  readonly id: string;
  readonly decidedBy: string;
  readonly beat: string | null;
}

function parseDerivationLine(line: string): DerivationLine {
  const indent = line.length - line.trimStart().length;
  const match = /^(\S+) (\S+) — decided by (.+?)(?:, beat (\S+))?$/.exec(line.trim());
  if (!match) {
    throw new Error(`unparseable derivation line: ${line}`);
  }
  const [, label, id, decidedBy, beat] = match;
  return { indent, label: label!, id: id!, decidedBy: decidedBy!, beat: beat ?? null };
}

function countJsonNodes(node: DerivationJson): number {
  return 1 + node.children.reduce((sum, child) => sum + countJsonNodes(child), 0);
}

function depthOfJsonNode(node: DerivationJson): number {
  return node.children.length === 0 ? 0 : 1 + Math.max(...node.children.map(depthOfJsonNode));
}

/** Exits 0 only for a claim that holds; any other label exits 7 with the status on stdout. */
async function runStatus(repo: FixtureRepo, slot: string): Promise<StatusLine> {
  const { stdout, exitCode } = await execa(
    "node",
    [CLI_PATH, "status", slot, "--workspace", repo.workspace, "--scope", repo.scope, "--json"],
    { reject: false },
  );
  const status = parseStatusJson(stdout);
  expect(exitCode).toBe(status.label === "holds" ? 0 : 7);
  return status;
}

/** Writes `roles` and `signers` beside the workspace's own key and the fixture's installer, whose
 * signed word installs its modules. */
async function grantRoles(repo: FixtureRepo, roles: string, signers: readonly TestKey[] = []): Promise<void> {
  const installer = await installerLines();
  const listed = [repo.key, ...signers].map((key) => allowedSignersLine(key)).join("");
  await writeTrustFile(repo.ctx, "allowed-signers", `${listed}${installer.signers}`);
  await writeTrustFile(repo.ctx, "roles", `${repo.key.principal} owner any\n${roles}${installer.roles}`);
  await vouchForModules(
    new Store({ ctx: repo.ctx, scope: repo.scope, now: repo.now }),
    await installerKey(),
    repo.now(),
  );
}

/** The derivation's own lines from `why --full`, without the verdict or a run's details. */
async function runWhyText(repo: FixtureRepo, slot: string): Promise<DerivationLine[]> {
  const { stdout } = await execa("node", [
    CLI_PATH,
    "why",
    slot,
    "--full",
    "--workspace",
    repo.workspace,
    "--scope",
    repo.scope,
  ]);
  return stdout
    .trim()
    .split("\n")
    .filter((line) => line.includes(" — decided by "))
    .map(parseDerivationLine);
}

async function runWhyJson(repo: FixtureRepo, slot: string): Promise<DerivationJson> {
  const { stdout } = await execa("node", [
    CLI_PATH,
    "why",
    slot,
    "--full",
    "--workspace",
    repo.workspace,
    "--scope",
    repo.scope,
    "--json",
  ]);
  return (JSON.parse(stdout) as { derivation: DerivationJson }).derivation;
}

describe("the labelling every verb reaches: evidence kind decides, not array order", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let agentJudgmentRunId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-ordering", [CLAIM_DECLARATION]);

    const receiptRun = runRecord("run", "receipt output");
    const testimonyRun = runRecord("testimony", "a guess about the outcome");
    const [runId, testimonyId] = await writeFixtureRecords(repo, [
      { kind: "run", value: receiptRun },
      { kind: "run", value: testimonyRun },
    ]);
    receiptRunId = runId!;
    agentJudgmentRunId = testimonyId!;

    await attested(repo, agentJudgmentRunId, repo.key, "agent", "asserted");

    const weakFirst = claimRecord("order-weak-first", [
      edge(agentJudgmentRunId, "guess"),
      edge(receiptRunId, "result"),
    ]);
    const strongFirst = claimRecord("order-strong-first", [
      edge(receiptRunId, "result"),
      edge(agentJudgmentRunId, "guess"),
    ]);

    await writeFixtureRecords(repo, [
      { kind: "claim", value: weakFirst },
      { kind: "claim", value: strongFirst },
    ]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("the receipt decides regardless of which edge the claim lists first", async () => {
    const weakFirstStatus = await runStatus(repo, slotOf("order-weak-first"));
    const strongFirstStatus = await runStatus(repo, slotOf("order-strong-first"));

    expect(weakFirstStatus.label).toBe("holds");
    expect(weakFirstStatus.via).toBe("receipt");
    expect(weakFirstStatus.winner).toBe(`${receiptRunId}#${rendered("result")}`);

    expect(strongFirstStatus).toEqual(weakFirstStatus);
  });

  test("the derivation names the rival the comparison recorded, in both text and structured form, with matching node count and depth", async () => {
    const textLines = await runWhyText(repo, slotOf("order-weak-first"));
    const json = await runWhyJson(repo, slotOf("order-weak-first"));

    expect(textLines).toHaveLength(3);
    expect(countJsonNodes(json)).toBe(textLines.length);
    expect(depthOfJsonNode(json)).toBe(textLines.length - 1);

    const [claimLine, evidenceLine] = textLines;
    expect(claimLine!.beat).toBe(`${agentJudgmentRunId}#${rendered("guess")}`);
    expect(evidenceLine!.beat).toBe(`${agentJudgmentRunId}#${rendered("guess")}`);
    expect(json.beat).toBe(`${agentJudgmentRunId}#${rendered("guess")}`);
    expect(json.children[0]!.beat).toBe(`${agentJudgmentRunId}#${rendered("guess")}`);
  });

  test("the rival why prints is the same rival status independently reports, so the derivation is read from the engine's own comparison rather than assembled again at the why call site", async () => {
    const status = await runStatus(repo, slotOf("order-weak-first"));
    const [claimLine] = await runWhyText(repo, slotOf("order-weak-first"));
    expect(claimLine!.beat).toBe(status.rival);
  });

  test("every evidence kind a verb prints is a member of the closed vocabulary", async () => {
    const json = await runWhyJson(repo, slotOf("order-weak-first"));
    expect(EVIDENCE_ORDER).toContain(json.children[0]!.decidedBy);
  });
});

describe("two receipts equal in kind, scope and weight corroborate a claim", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-corroborated", [CLAIM_DECLARATION]);
    const runA = runRecord("run", "first receipt");
    const runB = runRecord("run", "second receipt");
    const [runAId, runBId] = await writeFixtureRecords(repo, [
      { kind: "run", value: runA },
      { kind: "run", value: runB },
    ]);
    const claim = claimRecord("corroborated-claim", [edge(runAId!, "result"), edge(runBId!, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("the claim holds on either receipt, names no receipt it beat, and counts the other as agreeing", async () => {
    const status = await runStatus(repo, slotOf("corroborated-claim"));
    expect(status.label).toBe("holds");
    expect(status.winner).not.toBeNull();
    expect(status.rival).toBeNull();
    expect(status.agreeing).toBe(1);
    expect(status.decidedBy?.kind).toBe("run");
  });

  test("why lists the receipt that leads and the one that agrees with it", async () => {
    const { stdout } = await execa("node", [
      CLI_PATH,
      "why",
      slotOf("corroborated-claim"),
      "--workspace",
      repo.workspace,
      "--scope",
      repo.scope,
      "--json",
    ]);
    const runs = (JSON.parse(stdout) as { runs: { agrees: boolean }[] }).runs;

    expect(runs.map((run) => run.agrees)).toEqual([false, true]);
  });
});

describe("a claim backed by one receipt still holds, with the receipt named", () => {
  let repo: FixtureRepo;
  let runId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-single-receipt", [CLAIM_DECLARATION]);
    const run = runRecord("run", "the one receipt");
    const [id] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    runId = id!;
    const claim = claimRecord("single-receipt-claim", [edge(runId, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("holds, naming the receipt as what decided it", async () => {
    const status = await runStatus(repo, slotOf("single-receipt-claim"));
    expect(status.label).toBe("holds");
    expect(status.winner).toBe(`${runId}#${rendered("result")}`);
    expect(status.rival).toBeNull();
  });
});

describe("a testimony run's evidence kind follows the vouching principal's class", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-testimony", [CLAIM_DECLARATION]);
    const personRun = runRecord("testimony", "a person's judgment");
    const agentRun = runRecord("testimony", "an agent's judgment");
    const [personRunId, agentRunId] = await writeFixtureRecords(repo, [
      { kind: "run", value: personRun },
      { kind: "run", value: agentRun },
    ]);
    await attested(repo, personRunId!, repo.key, "person", "asserted");
    await attested(repo, agentRunId!, repo.key, "agent", "asserted");
    const personClaim = claimRecord("person-judgment-claim", [edge(personRunId!, "judgment")]);
    const agentClaim = claimRecord("agent-judgment-claim", [edge(agentRunId!, "judgment")]);
    await writeFixtureRecords(repo, [
      { kind: "claim", value: personClaim },
      { kind: "claim", value: agentClaim },
    ]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("an attestation naming a person reports a person's judgment as what decided it", async () => {
    const status = await runStatus(repo, slotOf("person-judgment-claim"));
    expect(status.via).toBe("person-judgment");
  });

  test("an attestation naming an agent reports an agent's judgment as what decided it", async () => {
    const status = await runStatus(repo, slotOf("agent-judgment-claim"));
    expect(status.via).toBe("agent-judgment");
  });

  test("a testimony run with no attestation over it fails with an error naming the run and the claim, not a stack trace", async () => {
    const unattestedRun = runRecord("testimony", "nobody vouched for this");
    const [unattestedRunId] = await writeFixtureRecords(repo, [{ kind: "run", value: unattestedRun }]);
    const claim = claimRecord("unattested-claim", [edge(unattestedRunId!, "judgment")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    const unattestedSlot = slotOf("unattested-claim");
    let caught: ExecaError | undefined;
    try {
      await execa("node", [CLI_PATH, "status", unattestedSlot, "--workspace", repo.workspace, "--scope", repo.scope]);
    } catch (error) {
      caught = error as ExecaError;
    }
    expect(caught).toBeDefined();
    expect(caught!.exitCode).not.toBe(0);
    const combined = `${caught!.stdout ?? ""}${caught!.stderr ?? ""}`;
    expect(combined).toContain(unattestedSlot);
    expect(combined).toContain(unattestedRunId!);
  });
});

describe("a slot with two contributors is labelled from the union of their evidence", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-union", [CLAIM_DECLARATION]);
    const agentRun = runRecord("testimony", "a guess before the receipt landed");
    const receiptRun = runRecord("run", "the receipt that landed later");
    const [agentRunId, runId] = await writeFixtureRecords(repo, [
      { kind: "run", value: agentRun },
      { kind: "run", value: receiptRun },
    ]);
    receiptRunId = runId!;
    await attested(repo, agentRunId!, repo.key, "agent", "asserted");

    const firstContributor = claimRecord("union-claim", [edge(agentRunId!, "guess")], "first contributor");
    const secondContributor = claimRecord("union-claim", [edge(receiptRunId, "result")], "second contributor");

    await writeFixtureRecords(repo, [
      { kind: "claim", value: firstContributor },
      { kind: "claim", value: secondContributor },
    ]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("the claim is labelled from both contributors' evidence, and the receipt decides it", async () => {
    const status = await runStatus(repo, slotOf("union-claim"));
    expect(status.label).toBe("holds");
    expect(status.via).toBe("receipt");
    expect(status.winner).toBe(`${receiptRunId}#${rendered("result")}`);
  });
});

describe("a stored ruling decides the status the CLI prints and names itself in the derivation", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let rulingId: RecordId;
  const rulingPrincipal = () => repo.key.principal;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-ruling", [CLAIM_DECLARATION]);
    const receiptRun = runRecord("run", "the receipt the ruling overrides");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    receiptRunId = runId!;

    const claim = claimRecord("ruled-claim", [edge(receiptRunId, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    rulingId = await writeRuling(repo, {
      claimId: claimId!,
      verdict: "fails",
      reason: "the receipt does not reflect what actually shipped",
      by: repo.key,
      principalClass: "person",
      citing: [receiptRunId],
    });
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("status reports the ruling's verdict, naming the ruling as the winner and the evidence as the rival", async () => {
    const status = await runStatus(repo, slotOf("ruled-claim"));
    expect(status.label).toBe("fails");
    expect(status.winner).toBe(rulingId);
    expect(status.rival).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(status.decidedBy).toEqual({ kind: "ruling", id: rulingId });
  });

  test("status's line names the ruling that decided by its short id", async () => {
    const { stdout } = await execa(
      "node",
      [CLI_PATH, "status", slotOf("ruled-claim"), "--workspace", repo.workspace, "--scope", repo.scope],
      { reject: false },
    );
    expect(stdout.trim()).toBe(`✗ fails · ${slotOf("ruled-claim").slice(7, 19)} · ruling ${rulingId.slice(7, 19)}`);
  });

  test("why renders the claim, the ruling naming its authority and principal, and the overruled run it read as a set-aside", async () => {
    const textLines = await runWhyText(repo, slotOf("ruled-claim"));
    const json = await runWhyJson(repo, slotOf("ruled-claim"));

    expect(textLines).toHaveLength(3);
    expect(countJsonNodes(json)).toBe(textLines.length);

    const [claimLine, rulingLine, setAsideLine] = textLines;
    expect(claimLine!.beat).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(rulingLine!.label).toBe("ruling");
    expect(rulingLine!.id).toBe(rulingId);
    expect(rulingLine!.decidedBy).toContain("person");
    expect(rulingLine!.decidedBy).toContain(rulingPrincipal());
    expect(setAsideLine!.label).toBe("set-aside");
    expect(setAsideLine!.id).toBe(receiptRunId);
    expect(setAsideLine!.decidedBy).toBe(
      formatSetAsideDecision(rulingPrincipal(), "the receipt does not reflect what actually shipped"),
    );

    const textIds = textLines.map((line) => line.id);
    const jsonIds: string[] = [];
    (function collect(node: DerivationJson): void {
      jsonIds.push(node.id);
      node.children.forEach(collect);
    })(json);
    expect(jsonIds).toEqual(textIds);
  });

  test("a ruling record carrying an empty reason is refused rather than rendering a reasonless set-aside", async () => {
    const receiptRun = runRecord("run", "another receipt a reasonless ruling would overrule");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    const claim = claimRecord("reasonless-ruling-claim", [edge(runId!, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    await writeRuling(repo, {
      claimId: claimId!,
      verdict: "fails",
      reason: "",
      by: repo.key,
      principalClass: "person",
    });

    let caught: ExecaError | undefined;
    try {
      await execa("node", [
        CLI_PATH,
        "why",
        slotOf("reasonless-ruling-claim"),
        "--workspace",
        repo.workspace,
        "--scope",
        repo.scope,
      ]);
    } catch (error) {
      caught = error as ExecaError;
    }
    expect(caught).toBeDefined();
    expect(caught!.exitCode).not.toBe(0);
    const combined = `${caught!.stdout ?? ""}${caught!.stderr ?? ""}`;
    expect(combined).toContain("non-empty reason");
  });
});

describe("a ruling agreeing with the receipt it overlaps renders no set-aside hop", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let rulingId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-ruling-agrees", [CLAIM_DECLARATION]);
    const receiptRun = runRecord("run", "the receipt the ruling confirms");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    receiptRunId = runId!;

    const claim = claimRecord("agreeing-ruling-claim", [edge(receiptRunId, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    rulingId = await writeRuling(repo, {
      claimId: claimId!,
      verdict: "holds",
      reason: "the receipt is correct and the ruling confirms it",
      by: repo.key,
      principalClass: "person",
      citing: [receiptRunId],
    });
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("status reports the ruling's verdict, agreeing with the evidence it overlaps", async () => {
    const status = await runStatus(repo, slotOf("agreeing-ruling-claim"));
    expect(status.label).toBe("holds");
    expect(status.winner).toBe(rulingId);
  });

  test("why renders the claim, the ruling and the receipt it read, with no set-aside label anywhere", async () => {
    const textLines = await runWhyText(repo, slotOf("agreeing-ruling-claim"));
    const json = await runWhyJson(repo, slotOf("agreeing-ruling-claim"));

    expect(textLines).toHaveLength(3);
    expect(countJsonNodes(json)).toBe(textLines.length);

    const [claimLine, rulingLine, runLine] = textLines;
    expect(claimLine!.beat).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(rulingLine!.label).toBe("ruling");
    expect(rulingLine!.id).toBe(rulingId);
    expect(runLine!.label).toBe("run");
    expect(runLine!.id).toBe(receiptRunId);

    expect(textLines.some((line) => line.label === "set-aside")).toBe(false);
    expect(JSON.stringify(json)).not.toContain("set-aside");

    const textIds = textLines.map((line) => line.id);
    const jsonIds: string[] = [];
    (function collect(node: DerivationJson): void {
      jsonIds.push(node.id);
      node.children.forEach(collect);
    })(json);
    expect(jsonIds).toEqual(textIds);
  });
});

describe("two principals agreeing over one ruling record produce one ruling, two attestations", () => {
  let repo: FixtureRepo;
  let rulingId: RecordId;
  let first: TestKey;
  let second: TestKey;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-two-attestations", [CLAIM_DECLARATION]);
    [first, second] = await Promise.all([generateTestKey("alice"), generateTestKey("bob")]);
    await grantRoles(repo, `${first.principal} owner any\n${second.principal} owner any\n`, [first, second]);
    const receiptRun = runRecord("run", "the receipt two principals agree the ruling overrides");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    const claim = claimRecord("two-attestation-claim", [edge(runId!, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    const ruling: RulingRecord = {
      kind: "ruling",
      supersedes: [],
      schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
      over: { claim: claimId! },
      verdict: "fails",
      reason: "both reviewers agree the receipt does not reflect what shipped",
      reads: [],
    };
    const [id] = await writeFixtureRecords(repo, [{ kind: "ruling", value: ruling }]);
    rulingId = id!;

    await attested(repo, rulingId, first, "person", "made");
    await attested(repo, rulingId, second, "person", "made");
  });

  afterAll(async () => {
    await repo.cleanup();
    await rm(first.dir, { recursive: true, force: true });
    await rm(second.dir, { recursive: true, force: true });
  });

  test("status still reports the one ruling's verdict, never duplicating it", async () => {
    const status = await runStatus(repo, slotOf("two-attestation-claim"));
    expect(status.label).toBe("fails");
    expect(status.winner).toBe(rulingId);
  });

  test("why names both principals in the ruling hop's decision, agreement visible rather than one record standing for the pair", async () => {
    const textLines = await runWhyText(repo, slotOf("two-attestation-claim"));
    const rulingLine = textLines.find((line) => line.label === "ruling");
    expect(rulingLine).toBeDefined();
    expect(rulingLine!.id).toBe(rulingId);
    expect(rulingLine!.decidedBy).toContain(first.principal);
    expect(rulingLine!.decidedBy).toContain(second.principal);
  });
});

describe("the role matrix and the trust branch's floor gate what a stored ruling decides", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let rulingId: RecordId;
  let arbiter: TestKey;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-matrix", [CLAIM_DECLARATION]);
    arbiter = await arbiterKey();
    const receiptRun = runRecord("run", "the receipt the ruling overrides");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    receiptRunId = runId!;

    const claim = claimRecord("matrix-claim", [edge(receiptRunId, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    await grantRoles(repo, `${arbiter.principal} delegate any\n`, [arbiter]);
    rulingId = await writeRuling(repo, {
      claimId: claimId!,
      verdict: "fails",
      reason: "the receipt does not reflect what actually shipped",
      by: arbiter,
      principalClass: "person",
    });
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("a ruling by a key the trust does not list decides nothing, reading the claim open with the contested-authority reason", async () => {
    const stranger = await generateTestKey("stranger");
    const [claimId] = await writeFixtureRecords(repo, [
      { kind: "claim", value: claimRecord("unlisted-claim", [edge(receiptRunId, "result")]) },
    ]);
    await writeRuling(repo, {
      claimId: claimId!,
      verdict: "fails",
      reason: "a stranger's word",
      by: stranger,
      principalClass: "person",
    });
    const status = await runStatus(repo, slotOf("unlisted-claim"));
    expect(status.label).toBe("open");
    expect(status.reason).toBe("contested-authority");
    await rm(stranger.dir, { recursive: true, force: true });
  });

  test("a ruling made by a principal granted only delegate is outside authority, reading the claim open with the contested-authority reason", async () => {
    const status = await runStatus(repo, slotOf("matrix-claim"));
    expect(status.label).toBe("open");
    expect(status.reason).toBe("contested-authority");
  });

  test("once the principal is granted maintainer, its attestation made under that grant lets the ruling decide", async () => {
    await grantRoles(repo, `${arbiter.principal} maintainer any\n`, [arbiter]);
    await attested(repo, rulingId, arbiter, "person", "made");
    const status = await runStatus(repo, slotOf("matrix-claim"));
    expect(status.label).toBe("fails");
    expect(status.winner).toBe(rulingId);
  });

  test("a floor declared on the trust branch overrides the ruling's verdict", async () => {
    await writeTrustFile(repo.ctx, "config.json", JSON.stringify({ floor: { verdict: "holds" } }));
    const status = await runStatus(repo, slotOf("matrix-claim"));
    expect(status.label).toBe("holds");
  });

  test("a floor declared in a shape floorFrom does not recognise fails the invocation, naming the configuration key and the commit", async () => {
    await writeTrustFile(repo.ctx, "config.json", JSON.stringify({ floor: { verdict: "maybe" } }));
    const commit = await gitRevParse(repo.ctx, "refs/heads/main");
    let caught: ExecaError | undefined;
    try {
      await execa("node", [
        CLI_PATH,
        "status",
        slotOf("matrix-claim"),
        "--workspace",
        repo.workspace,
        "--scope",
        repo.scope,
      ]);
    } catch (error) {
      caught = error as ExecaError;
    }
    expect(caught).toBeDefined();
    const combined = `${caught!.stdout ?? ""}${caught!.stderr ?? ""}`;
    expect(combined).toContain("floor");
    expect(combined).toContain(commit!);
  });
});

describe("a ruling committed around the store never decides a claim", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let refusedPath: string;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-around-the-store", [CLAIM_DECLARATION]);
    const receiptRun = runRecord("run", "the receipt a hand-committed ruling tries to overrule");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    receiptRunId = runId!;
    const claim = claimRecord("around-the-store-claim", [edge(receiptRunId, "result")]);
    const [claimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);

    const bytes = canonicalBytes({
      kind: "ruling",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
      over: { claim: claimId! },
      authority: "floor",
      verdict: "fails",
      reason: "a tier no ruling record may declare",
      reads: [recordId({ example: "a record this refused ruling would have read" })],
    });
    refusedPath = recordPath("ruling", rawId(bytes));
    await commitAroundTheStore(repo, refusedPath, bytes);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("a ruling declaring the floor's own tier is refused on read, reported by path and reason, and the receipt still decides", async () => {
    const { stdout, stderr } = await execa("node", [
      CLI_PATH,
      "status",
      slotOf("around-the-store-claim"),
      "--workspace",
      repo.workspace,
      "--scope",
      repo.scope,
      "--json",
    ]);
    const status = parseStatusJson(stdout);
    expect(status.label).toBe("holds");
    expect(status.via).toBe("receipt");
    expect(status.winner).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(stderr).toContain(`refused ${refusedPath}`);
    expect(stderr).toContain(
      "ruling.authority no longer belongs on a ruling record: it moved to the attestation that signs it",
    );
  });
});

describe("an attestation counts only once its signature verifies against a key the trust lists", () => {
  let repo: FixtureRepo;
  let key: TestKey;
  let agent: TestKey;
  let testimonyId: RecordId;

  async function statusOrRefusal(slot: string): Promise<{ status?: StatusLine; refusal?: string }> {
    const result = await execa(
      "node",
      [CLI_PATH, "status", slot, "--workspace", repo.workspace, "--scope", repo.scope, "--json"],
      { reject: false },
    );
    return result.exitCode === 0 || result.exitCode === 7
      ? { status: parseStatusJson(result.stdout) }
      : { refusal: `${result.stdout}${result.stderr}` };
  }

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-signing", [CLAIM_DECLARATION]);
    [key, agent] = await Promise.all([generateTestKey("signer"), generateTestKey("reviewer-bot")]);
    await grantRoles(repo, `${key.principal} owner any\n${agent.principal} delegate any\n`, [key, agent]);

    const receipt = runRecord("run", "the receipt every ruling below argues with");
    const testimony = runRecord("testimony", "a person's unsigned judgment");
    const [receiptId, testimonyRunId] = await writeFixtureRecords(repo, [
      { kind: "run", value: receipt },
      { kind: "run", value: testimony },
    ]);
    testimonyId = testimonyRunId!;

    const names = ["signed", "unsigned", "tampered", "delegate"] as const;
    const claimIds = await writeFixtureRecords(
      repo,
      names.map((name) => ({ kind: "claim", value: claimRecord(`signing-${name}`, [edge(receiptId!, "result")]) })),
    );
    await writeFixtureRecords(repo, [
      { kind: "claim", value: claimRecord("signing-testimony", [edge(testimonyId, "judgment")]) },
    ]);

    const rulingOver = async (claimId: RecordId): Promise<RecordId> => {
      const ruling: RulingRecord = {
        kind: "ruling",
        supersedes: [],
        schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
        over: { claim: claimId },
        verdict: "fails",
        reason: "the receipt measured a stale build",
        reads: [],
      };
      const [id] = await writeFixtureRecords(repo, [{ kind: "ruling", value: ruling }]);
      return id!;
    };
    const signedRulingId = await rulingOver(claimIds[0]!);
    const unsignedRulingId = await rulingOver(claimIds[1]!);
    const tamperedRulingId = await rulingOver(claimIds[2]!);
    const delegateRulingId = await rulingOver(claimIds[3]!);

    await attested(repo, signedRulingId, key, "person", "made");
    await attested(repo, delegateRulingId, agent, "agent", "made");
    const trust = await readTrustTip(repo.ctx);
    const attest = (subject: RecordId, purpose: "made" | "asserted") =>
      mintAttestation({
        subject,
        principal: key.principal,
        principalClass: "person",
        via: "tty",
        purpose,
        at: FIXED_INSTANT,
        trust,
      });
    const borrowed = await signAttestation({ attestation: attest(signedRulingId, "made"), keyPath: key.keyPath });
    await writeFixtureRecords(repo, [
      { kind: "attestation", value: attest(unsignedRulingId, "made").record },
      // A real signature by the right key over a different attestation's bytes.
      { kind: "attestation", value: attest(tamperedRulingId, "made").record, signature: borrowed },
      { kind: "attestation", value: attest(testimonyId, "asserted").record },
    ]);
  });

  afterAll(async () => {
    await repo.cleanup();
    await rm(key.dir, { recursive: true, force: true });
    await rm(agent.dir, { recursive: true, force: true });
  });

  test("a person's ruling whose attestation carries a verified signature decides the claim", async () => {
    const { status, refusal } = await statusOrRefusal(slotOf("signing-signed"));
    expect(refusal).toBeUndefined();
    expect(status!.label).toBe("fails");
  });

  test.each(["unsigned", "tampered"])(
    "a ruling whose attestation is %s is passed over, so nothing vouches for it and it decides nothing",
    async (name) => {
      const { status, refusal } = await statusOrRefusal(slotOf(`signing-${name}`));
      expect(refusal).toBeUndefined();
      expect(status).toMatchObject({ label: "open", reason: "contested-authority", decidedBy: null });
    },
  );

  test("an agent's signed attestation decides a ruling at the delegate tier its role grants", async () => {
    const { status, refusal } = await statusOrRefusal(slotOf("signing-delegate"));
    expect(refusal).toBeUndefined();
    expect(status!.label).toBe("fails");
  });

  test("a testimony whose only attestation carries no signature is refused as one nobody attests, naming the run", async () => {
    const { status, refusal } = await statusOrRefusal(slotOf("signing-testimony"));
    expect(status).toBeUndefined();
    expect(refusal).toContain(testimonyId);
  });
});

describe("the roles file's four empty forms all open the workspace", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-roles-empty-forms", [CLAIM_DECLARATION]);
    const run = runRecord("run", "a receipt with no ruling involved");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    const claim = claimRecord("roles-empty-claim", [edge(runId!, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("an absent roles file opens the workspace and prints a status", async () => {
    await removeTrustFile(repo.ctx, "roles");
    const status = await runStatus(repo, slotOf("roles-empty-claim"));
    expect(status.label).toBe("holds");
  });

  test("a zero-length roles file opens the workspace and prints a status", async () => {
    await writeTrustFile(repo.ctx, "roles", "");
    const status = await runStatus(repo, slotOf("roles-empty-claim"));
    expect(status.label).toBe("holds");
  });

  test("a whitespace-only roles file opens the workspace and prints a status", async () => {
    await writeTrustFile(repo.ctx, "roles", "   \n\t\n");
    const status = await runStatus(repo, slotOf("roles-empty-claim"));
    expect(status.label).toBe("holds");
  });

  test("a comment-only roles file opens the workspace and prints a status", async () => {
    await writeTrustFile(repo.ctx, "roles", "# nothing granted here\n");
    const status = await runStatus(repo, slotOf("roles-empty-claim"));
    expect(status.label).toBe("holds");
  });

  test("a roles file with an unparseable line fails the invocation by name", async () => {
    await writeTrustFile(repo.ctx, "roles", "not a roles line\n");
    let caught: ExecaError | undefined;
    try {
      await execa("node", [
        CLI_PATH,
        "status",
        slotOf("roles-empty-claim"),
        "--workspace",
        repo.workspace,
        "--scope",
        repo.scope,
      ]);
    } catch (error) {
      caught = error as ExecaError;
    }
    expect(caught).toBeDefined();
    expect(caught!.exitCode).not.toBe(0);
  });
});

describe("the role matrix's shape reads directly off the trust branch", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-matrix-shape", [CLAIM_DECLARATION]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("two grants naming one principal at one scope merge into one entry holding the union of both roles' actions", async () => {
    await writeTrustFile(repo.ctx, "roles", "alice@example.com maintainer any\nalice@example.com arbiter any\n");
    const trust = await readTrustBranch(repo.ctx);
    const matrix = roleMatrix(parseAllowedSigners(trust.allowedSigners), parseRoles(trust.roles), trust.commit);
    const entriesForAlice = matrix.entries.filter((entry) => entry.principal === "alice@example.com");
    expect(entriesForAlice).toHaveLength(1);
    const union = new Set(["rule", "set-aside", "override-person"]);
    expect(new Set(entriesForAlice[0]!.actions)).toEqual(union);
  });

  test("two grants at scopes neither of which contains the other stay two entries", async () => {
    await writeTrustFile(repo.ctx, "roles", "bob@example.com maintainer alpha\nbob@example.com maintainer beta\n");
    const trust = await readTrustBranch(repo.ctx);
    const matrix = roleMatrix(parseAllowedSigners(trust.allowedSigners), parseRoles(trust.roles), trust.commit);
    const entriesForBob = matrix.entries.filter((entry) => entry.principal === "bob@example.com");
    expect(entriesForBob).toHaveLength(2);
  });

  test("two opens of an unchanged trust branch produce entries in the same principal-then-scope order", async () => {
    const first = await readTrustBranch(repo.ctx);
    const second = await readTrustBranch(repo.ctx);
    const matrixFirst = roleMatrix(parseAllowedSigners(first.allowedSigners), parseRoles(first.roles), first.commit);
    const matrixSecond = roleMatrix(
      parseAllowedSigners(second.allowedSigners),
      parseRoles(second.roles),
      second.commit,
    );
    expect(matrixSecond.entries).toEqual(matrixFirst.entries);
  });
});

describe("the trust branch's read is torn-free and the empty-files state is its own condition, not a fallback", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-trust-conditions", [CLAIM_DECLARATION]);
    const run = runRecord("run", "a receipt with no ruling involved");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    const claim = claimRecord("trust-conditions-claim", [edge(runId!, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("with both trust files empty, the matrix grants no action to anyone", async () => {
    const trust = await readTrustBranch(repo.ctx);
    const matrix = roleMatrix(parseAllowedSigners(""), parseRoles(""), trust.commit);
    expect(matrix.asymmetric).toBe(false);
    for (const action of ACTIONS) {
      expect(may(matrix, "anyone@example.com", action, ANY_SCOPE)).toBe(false);
      expect(may(matrix, repo.key.principal, action, ANY_SCOPE)).toBe(false);
    }
  });

  test("the trust branch's commit is unchanged after several status and why invocations", async () => {
    const before = await gitRevParse(repo.ctx, "refs/heads/main");
    await runStatus(repo, slotOf("trust-conditions-claim"));
    await runWhyText(repo, slotOf("trust-conditions-claim"));
    await runStatus(repo, slotOf("trust-conditions-claim"));
    const after = await gitRevParse(repo.ctx, "refs/heads/main");
    expect(after).toBe(before);
  });

  test("an empty allowed-signers file beside a roles file holding grants is reported as its own condition", async () => {
    await writeTrustFile(repo.ctx, "allowed-signers", "");
    await writeTrustFile(repo.ctx, "roles", "carol@example.com maintainer any\n");
    const trust = await readTrustBranch(repo.ctx);
    expect(trust.allowedSigners).toBe("");
    const matrix = roleMatrix(parseAllowedSigners(trust.allowedSigners), parseRoles(trust.roles), trust.commit);
    expect(matrix.asymmetric).toBe(true);
    expect(may(matrix, "carol@example.com", "set-aside", ANY_SCOPE)).toBe(true);
  });

  test("the matrix's commit equals the commit the configuration was read at within one open", async () => {
    const trust = await readTrustBranch(repo.ctx);
    const matrix = roleMatrix(parseAllowedSigners(trust.allowedSigners), parseRoles(trust.roles), trust.commit);
    expect(matrix.commit).toBe(trust.config.commit);
  });

  test("a git-plumbing failure while reading the roles file refuses by name rather than reading as the empty default", async (context) => {
    context.skip(
      process.getuid?.() === 0,
      "root reads through mode bits, so an unreadable object directory cannot fail it",
    );
    await writeTrustFile(repo.ctx, "roles", "dedra@example.com maintainer any\n");
    const commit = await gitRevParse(repo.ctx, "refs/heads/main");
    const rolesBlob = await gitRevParse(repo.ctx, `${commit}:roles`);
    const objectDir = join(repo.ctx.gitDir, "objects", rolesBlob!.slice(0, 2));
    await chmod(objectDir, 0o000);
    try {
      await expect(readTrustBranch(repo.ctx)).rejects.toThrow(/roles/);
      await expect(readTrustBranch(repo.ctx)).rejects.toThrow(new RegExp(commit!));
    } finally {
      await chmod(objectDir, 0o755);
    }
  });
});

describe("one workspace carrying a pinned ruling, a set-aside and a floor, through both verbs", () => {
  let repo: FixtureRepo;
  let receiptRunId: RecordId;
  let claimId: RecordId;
  let rulingId: RecordId;
  let arbiter: TestKey;
  const REASON = "the receipt does not reflect what actually shipped";

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-graph", [CLAIM_DECLARATION]);
    arbiter = await arbiterKey();
    const receiptRun = runRecord("run", "the receipt the ruling overrides");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: receiptRun }]);
    receiptRunId = runId!;

    const claim = claimRecord("graph-claim", [edge(receiptRunId, "result")]);
    const [id] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
    claimId = id!;
    await grantRoles(repo, `${arbiter.principal} maintainer any\n`, [arbiter]);

    rulingId = await writeRuling(repo, {
      claimId,
      verdict: "fails",
      reason: REASON,
      by: arbiter,
      principalClass: "person",
      citing: [receiptRunId],
    });
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("with no floor declared, status reports the ruling's verdict over the evidence it displaced", async () => {
    const status = await runStatus(repo, slotOf("graph-claim"));
    expect(status.label).toBe("fails");
    expect(status.winner).toBe(rulingId);
    expect(status.rival).toBe(`${receiptRunId}#${rendered("result")}`);
  });

  test("with no floor declared, why renders the claim, the ruling naming its authority and principal, and the overruled run it read as a set-aside naming that principal and the ruling's reason", async () => {
    const textLines = await runWhyText(repo, slotOf("graph-claim"));
    expect(textLines.map((line) => line.label)).toEqual(["claim", "ruling", "set-aside"]);

    const [claimLine, rulingLine, setAsideLine] = textLines;
    expect(claimLine!.beat).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(rulingLine!.id).toBe(rulingId);
    expect(rulingLine!.decidedBy).toContain("person");
    expect(rulingLine!.decidedBy).toContain(arbiter.principal);
    expect(setAsideLine!.id).toBe(receiptRunId);
    expect(setAsideLine!.decidedBy).toBe(formatSetAsideDecision(`${arbiter.name} (${arbiter.principal})`, REASON));
  });

  test("with the floor declared and nothing else changed, status reports the floor's verdict instead", async () => {
    await writeTrustFile(repo.ctx, "config.json", JSON.stringify({ floor: { verdict: "holds" } }));
    const status = await runStatus(repo, slotOf("graph-claim"));
    expect(status.label).toBe("holds");
  });

  test("with the floor declared, why renders the claim, the floor naming the commit it was declared at, the evidence it stands over, and the run", async () => {
    const commit = await gitRevParse(repo.ctx, "refs/heads/main");
    const textLines = await runWhyText(repo, slotOf("graph-claim"));
    expect(textLines.map((line) => line.label)).toEqual(["claim", "floor", "evidence", "run"]);

    const [claimLine, floorLine, evidenceLine, runLine] = textLines;
    expect(claimLine!.beat).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(floorLine!.decidedBy).toBe(formatFloorDecision(commit!));
    expect(evidenceLine!.id).toBe(`${receiptRunId}#${rendered("result")}`);
    expect(runLine!.id).toBe(receiptRunId);

    const json = await runWhyJson(repo, slotOf("graph-claim"));
    expect(countJsonNodes(json)).toBe(4);
  });

  test("with the claim's evidence moved away from what a ruling was pinned to, status reads the ruling's verdict flagged decided on stale evidence, and the derivation names the ruling", async () => {
    // Evidence only unions at a slot, so a ruling naming a run its snapshot never saw is authored.
    await writeTrustFile(repo.ctx, "config.json", "{}");

    const currentRun = runRecord("run", "the run currently backing this claim");
    const [currentRunId] = await writeFixtureRecords(repo, [{ kind: "run", value: currentRun }]);
    const movedClaim = claimRecord("moved-claim", [edge(currentRunId!, "result")]);
    const [movedClaimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: movedClaim }]);

    const staleRun = runRecord("run", "the run a ruling once saw, no longer part of this claim's evidence");
    const [staleRunId] = await writeFixtureRecords(repo, [{ kind: "run", value: staleRun }]);
    const movedRulingId = await writeRuling(repo, {
      claimId: movedClaimId!,
      verdict: "fails",
      reason: REASON,
      by: arbiter,
      principalClass: "person",
      citing: [staleRunId!],
    });

    const status = await runStatus(repo, slotOf("moved-claim"));
    expect(status.label).toBe("fails");
    expect(status.decidedOnStaleEvidence).toBe(true);

    const textLines = await runWhyText(repo, slotOf("moved-claim"));
    expect(textLines[1]!.label).toBe("ruling");
    expect(textLines[1]!.id).toBe(movedRulingId);
  });
});

describe("why walks a claim down to a receipt minted through the kernel's one hermetic spawn path", () => {
  let repo: FixtureRepo;
  let runId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-hermetic-receipt", [CLAIM_DECLARATION]);
    const { recipe, observation } = await performRecipe({
      command: ["printf", "%s", "minted through the spawn path"],
      workingDirectory: "/",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "hygiene",
    });
    const runValue: RunRecord = {
      kind: "run",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
      runKind: "run",
      determinism: "nondeterministic",
      performer: RUNNER_PERFORMER,
      recipe,
      observation,
      supersedes: [],
    };
    const [id] = await writeFixtureRecords(repo, [{ kind: "run", value: runValue }]);
    runId = id!;
    const claim = claimRecord("hermetic-receipt-claim", [edge(runId, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("why renders the run hop naming the minted receipt", async () => {
    const textLines = await runWhyText(repo, slotOf("hermetic-receipt-claim"));
    const runLine = textLines[textLines.length - 1]!;
    expect(runLine.label).toBe("run");
    expect(runLine.id).toBe(runId);
  });

  test("the minted receipt carries neither the fixture repository's own path nor the invoking process's home directory", async () => {
    const store = new Store({ ctx: repo.ctx, scope: repo.scope, now: repo.now, claimTypes: repo.claimTypes });
    const stored = await store.read(runId, "run");
    const serialised = JSON.stringify(stored);
    expect(serialised).not.toContain(repo.workspace);
    const home = process.env["HOME"];
    if (home) {
      expect(serialised).not.toContain(home);
    }
  });
});

describe("why's --json bytes are the kernel's own canonical form of the derivation, not a pretty-printed copy", () => {
  let repo: FixtureRepo;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-why-canonical", [CLAIM_DECLARATION]);
    const run = runRecord("run", "the one receipt behind this claim");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    const claim = claimRecord("why-canonical-claim", [edge(runId!, "result")]);
    await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  test("re-canonicalising the parsed --json output reproduces the exact same bytes", async () => {
    const { stdout } = await execa("node", [
      CLI_PATH,
      "why",
      slotOf("why-canonical-claim"),
      "--workspace",
      repo.workspace,
      "--scope",
      repo.scope,
      "--json",
    ]);
    const reCanonicalised = new TextDecoder().decode(canonicalBytes(JSON.parse(stdout)));
    expect(stdout).toBe(reCanonicalised);
    expect(stdout).not.toContain("\n  ");
  });
});

describe("init and the module verbs, through the built binary", () => {
  test("init creates a workspace and prints its git directory, the key it minted as an owner, then how a person registers theirs", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "musai-cli-init-"));
    try {
      const { stdout } = await execa("node", [CLI_PATH, "--workspace", workspace, "init"]);
      const [gitDir, own, registration] = stdout.trim().split("\n");
      expect(gitDir).toBe(`made the workspace ${join(workspace, ".musai")}`);
      expect(own).toMatch(/^the workspace's own key key:SHA256:\S+ is an owner: /);
      expect(registration).toContain("init --key");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("init with no directory creates the operator's workspace in their home, not where it runs", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-cli-init-home-"));
    const here = await mkdtemp(join(tmpdir(), "musai-cli-init-here-"));
    try {
      const env = operatorEnvironment(home);
      const { stdout } = await execa("node", [CLI_PATH, "init"], { cwd: here, env, extendEnv: false });
      expect(stdout.trim().split("\n")[0]).toBe(`made the workspace ${join(home, ".musai")}`);
      expect(await readdir(here)).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(here, { recursive: true, force: true });
    }
  });

  test("a Claude Code hook makes the operator's workspace a session finds none of, saying so beside its answer", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-cli-hook-home-"));
    const here = await mkdtemp(join(tmpdir(), "musai-cli-hook-here-"));
    try {
      const env = operatorEnvironment(home);
      const { stdout, stderr } = await execa(
        "node",
        [CLI_PATH, "lab", "hook", "session-start", "--input", "-", "--json"],
        {
          cwd: here,
          env,
          extendEnv: false,
          input: JSON.stringify({ hook_event_name: "SessionStart", cwd: here }),
        },
      );
      expect(JSON.parse(stdout)).toEqual({});
      expect(stderr).toContain(`made the workspace ${join(home, ".musai")}, as \`init\` would`);
      expect(await readdir(join(home, ".musai"))).not.toEqual([]);
      expect(await readdir(here)).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(here, { recursive: true, force: true });
    }
  });

  test("a first docs check makes the operator's workspace, as a first check does", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-cli-docs-home-"));
    const here = await mkdtemp(join(tmpdir(), "musai-cli-docs-here-"));
    try {
      await writeFile(join(here, "page.md"), "# A page\n\n```sh\ntrue\n```\n");
      const { stderr } = await execa(
        "node",
        [CLI_PATH, "docs", "--in", "page.md", "--tool", "node", "--", "node", "-e", "process.exit(0)"],
        { cwd: here, env: operatorEnvironment(home), extendEnv: false },
      );
      expect(stderr).toContain(`made the workspace ${join(home, ".musai")}, as \`init\` would`);
      expect(await readdir(join(home, ".musai"))).not.toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(here, { recursive: true, force: true });
    }
  });

  describe("a module's source, built and tested through the module verbs", () => {
    let workspace: string;
    let moduleDir: string;

    beforeAll(async () => {
      workspace = await mkdtemp(join(tmpdir(), "musai-cli-module-workspace-"));
      moduleDir = await copyCleanModule();
      await execa("node", [CLI_PATH, "--workspace", workspace, "init"]);
    });

    afterAll(async () => {
      await rm(workspace, { recursive: true, force: true });
      await rm(moduleDir, { recursive: true, force: true });
    });

    test("module build's help says it installs the module in this workspace", async () => {
      const { stdout } = await execa("node", [CLI_PATH, "lab", "module", "--help"]);
      expect(stdout.replace(/\s+/g, " ")).toContain(
        "build [options] <dir> build a module's source and install it in this workspace",
      );
    });

    test("module build records a manifest and a receipt against the workspace", async () => {
      const { stdout } = await execa("node", [CLI_PATH, "lab", "module", "build", moduleDir, "--workspace", workspace]);
      const lines = stdout.trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(lines[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
    });

    test("module build takes the module's directory relative to where it runs", async () => {
      const { stdout } = await execa(
        "node",
        [CLI_PATH, "lab", "module", "build", basename(moduleDir), "--workspace", workspace],
        { cwd: dirname(moduleDir) },
      );
      expect(stdout.trim().split("\n")[0]).toMatch(/^sha256:[0-9a-f]{64}$/);
    });

    test("test replays the module's own fixtures and exits clean", async () => {
      const { stdout, exitCode } = await execa("node", [CLI_PATH, "lab", "module", "test", moduleDir], {
        reject: false,
      });
      expect(exitCode).toBe(0);
      expect(stdout).toContain("pass");
    });

    test("test exits non-zero for a module with no fixtures to run, through the command and not only through the function", async () => {
      const emptyModuleDir = await copyCleanModule();
      try {
        await rm(join(emptyModuleDir, "fixtures"), { recursive: true, force: true });

        const { exitCode } = await execa("node", [CLI_PATH, "lab", "module", "test", emptyModuleDir], {
          reject: false,
        });
        expect(exitCode).not.toBe(0);
      } finally {
        await rm(emptyModuleDir, { recursive: true, force: true });
      }
    });
  });
});

describe("the principal and channel a command line asserts: the environment names who, and only a terminal makes it a person", () => {
  let repo: FixtureRepo;
  let claimId: RecordId;

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-principal-environment", [CLAIM_DECLARATION]);
    await fixWorkspaceKey(repo.workspace);
    const run = runRecord("run", "the receipt behind the principal-environment claim");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    const claim = claimRecord("principal-environment-claim", [edge(runId!, "result")]);
    const [mintedClaimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
    claimId = mintedClaimId!;
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  /** A planned `rule`, so nothing is written and a second call never collides with the first. */
  function ruleArgs(): string[] {
    return [
      CLI_PATH,
      "lab",

      "rule",
      claimId,
      "--verdict",
      "holds",
      "--reason",
      "the environment names who is ruling",
      "--workspace",
      repo.workspace,
      "--scope",
      repo.scope,
      "--plan",
      "--json",
    ];
  }

  /** The attestation a planned `rule` mints, read out of its JSON answer. */
  function attestationIn(stdout: string): { principal?: string; via?: string; principalClass?: string } {
    const output = JSON.parse(stdout) as {
      minted: { kind: string; record: { principal?: string; via?: string; principalClass?: string } }[];
    };
    const attestation = output.minted.find((item) => item.kind === "attestation");
    if (attestation === undefined) {
      throw new Error("rule minted no attestation to read a principal from");
    }
    return attestation.record;
  }

  /** The attestation `rule` asserts with a pipe for standard input, as a script's or an agent's. */
  async function ruledAttestation(
    env: NodeJS.ProcessEnv,
  ): Promise<{ principal?: string; via?: string; principalClass?: string }> {
    const { stdout } = await execa("node", ruleArgs(), { env, extendEnv: false });
    return attestationIn(stdout);
  }

  test("with no terminal attached, a call naming MUSAI_PRINCIPAL is signed by the workspace's own key, as an agent", async () => {
    const { MUSAI_PRINCIPAL: _pinned, ...unpinned } = process.env;
    const attestation = await ruledAttestation({ ...unpinned, MUSAI_PRINCIPAL: "pinned-reviewer" });
    expect(attestation.principal).toBe((await ruledAttestation(unpinned)).principal);
    expect(attestation.principal).toMatch(/^key:SHA256:/);
    expect(attestation.via).toBe("process");
    expect(attestation.principalClass).toBe("agent");
  });

  test("with no key and no name in the environment, a preview names the key the workspace mints, and never the machine's user", async () => {
    const { MUSAI_PRINCIPAL: _pinned, ...unpinned } = process.env;
    const first = await ruledAttestation(unpinned);
    const second = await ruledAttestation(unpinned);
    expect(first.principal).toMatch(/^key:SHA256:/);
    expect(second.principal).toBe(first.principal);
    expect(first.principal).not.toContain(userInfo().username);
  });

  test("answers as a person, via tty, when standard input is an interactive terminal", async (context) => {
    const util = await execa("script", ["--version"], { reject: false });
    context.skip(
      util.exitCode !== 0 || !util.stdout.includes("util-linux"),
      "allocating a terminal for the call takes util-linux's script",
    );
    const { MUSAI_PRINCIPAL: _pinned, ...unpinned } = process.env;
    const command = ["node", ...ruleArgs()].map((argument) => `'${argument.replaceAll("'", "'\\''")}'`).join(" ");
    const { stdout } = await execa("script", ["--quiet", "--return", "--command", command, "/dev/null"], {
      env: { ...unpinned, MUSAI_PRINCIPAL: "pinned-reviewer" },
      extendEnv: false,
    });
    const attestation = attestationIn(stdout.trim());
    expect(attestation.via).toBe("tty");
    expect(attestation.principalClass).toBe("person");
  });
});

describe("the cross-invocation form: a plan-mode call and the performing call that follows mint the same ids", () => {
  let repo: FixtureRepo;
  let claimId: RecordId;
  const PINNED_PRINCIPAL = "cross-invocation-ruler";

  beforeAll(async () => {
    repo = await makeFixtureRepo("cli-plan-then-perform", [CLAIM_DECLARATION]);
    const run = runRecord("run", "the receipt behind the cross-invocation claim");
    const [runId] = await writeFixtureRecords(repo, [{ kind: "run", value: run }]);
    const claim = claimRecord("cross-invocation-claim", [edge(runId!, "result")]);
    const [mintedClaimId] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
    claimId = mintedClaimId!;
  });

  afterAll(async () => {
    await repo.cleanup();
  });

  /** Plan and perform are two processes each reading the clock, so `MUSAI_NOW` pins their instants
   * equal; the principal is pinned too. */
  async function rule(extraArgs: readonly string[]): Promise<{ minted: { id: string; kind: string }[] }> {
    const { stdout } = await execa(
      "node",
      [
        CLI_PATH,
        "lab",

        "rule",
        claimId,
        "--verdict",
        "holds",
        "--reason",
        "one pinned clock and one pinned principal decide this",
        "--workspace",
        repo.workspace,
        "--scope",
        repo.scope,
        "--json",
        ...extraArgs,
      ],
      { env: { ...process.env, MUSAI_NOW: FIXED_INSTANT, MUSAI_PRINCIPAL: PINNED_PRINCIPAL } },
    );
    return JSON.parse(stdout) as { minted: { id: string; kind: string }[] };
  }

  test("mints the same record ids whether the call previews or performs", async () => {
    const planned = await rule(["--plan"]);
    const performed = await rule([]);

    expect(performed.minted.map((item) => item.id)).toEqual(planned.minted.map((item) => item.id));
  });
});
