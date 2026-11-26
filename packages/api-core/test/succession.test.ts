import { rm } from "node:fs/promises";
import type { CheckedAuthority } from "@musai/api-core";
import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  type RecordId,
  type RulingRecord,
  recordId,
  slotFor,
  timestamp,
} from "@musai/records";
import {
  allowedSignersLine,
  FIXTURE_CORE,
  type FixtureRepo,
  generateTestKey,
  landAttestation,
  makeFixtureRepo,
  type TestKey,
  writeFixtureRecords,
  writeTrustFile,
} from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openWorkspace } from "../src/open-workspace.js";
import { type Retirement, retirementOf, type WeighedRuling, weighedRulingsFor } from "../src/succession.js";

const CLAIM_TYPE = "musai.succession-test/claim@1";
const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: CLAIM_TYPE, identityDimensions: ["id"] };

/** A key, the channel it rules through, and the tier the roles below grant it there. */
interface Caller {
  /** Names its rulings, so their ids repeat across runs whatever key is generated. */
  readonly name: string;
  readonly key: TestKey;
  readonly principal: string;
  readonly via: "tty" | "model";
  readonly tier: CheckedAuthority | null;
}

async function caller(name: string, via: Caller["via"], tier: string | null): Promise<Caller> {
  const key = await generateTestKey(name);
  return { name, key, principal: key.principal, via, tier: tier as CheckedAuthority | null };
}

let maintainer: Caller;
let peer: Caller;
let arbiter: Caller;
/** Signs with a key the trust does not list, so nothing it attests counts. */
let stranger: Caller;
let agent: Caller;

let repo: FixtureRepo;
let slots = 0;

function claimAt(id: string): ClaimRecord {
  const slot = slotFor(CLAIM_DECLARATION, { id });
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CLAIM_TYPE,
    about: [],
    slot,
    conditions: { id },
    canonical: { statement: `${id} holds` },
    rendering: `${id} holds.`,
    evidence: [],
    exclusiveGroup: null,
  };
}

async function freshClaim(): Promise<{ readonly id: RecordId; readonly slot: string }> {
  const claim = claimAt(`claim-${slots++}`);
  const [id] = await writeFixtureRecords(repo, [{ kind: "claim", value: claim }]);
  return { id: id!, slot: claim.slot };
}

function rulingOf(by: Caller, claim: RecordId, supersedes: readonly RecordId[]): RulingRecord {
  return {
    kind: "ruling",
    supersedes: [...supersedes],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
    over: { claim },
    verdict: "fails",
    reason: `${by.name} rules, superseding ${supersedes.length}`,
    reads: [claim],
  };
}

/** A ruling written straight into the store and attested, as any writer could. */
async function ruleAs(by: Caller, claim: RecordId, supersedes: readonly RecordId[] = []): Promise<RecordId> {
  const ruling = rulingOf(by, claim, supersedes);
  const [id] = await writeFixtureRecords(repo, [{ kind: "ruling", value: ruling }]);
  await landAttestation(
    repo,
    {
      subject: id!,
      principal: by.principal,
      principalClass: by.via === "model" ? "agent" : "person",
      via: by.via,
      purpose: "made",
      at: timestamp("2026-10-01T00:00:00.000Z"),
    },
    by.key,
  );
  return id!;
}

async function weighed(slot: string, id: RecordId): Promise<WeighedRuling> {
  using opened = await openWorkspace({
    core: FIXTURE_CORE,
    workspace: repo.workspace,
    scope: repo.scope,
    now: repo.now,
  });
  return (await weighedRulingsFor(opened, slot)).find((ruling) => ruling.id === id)!;
}

async function predicted(name: RecordId, by: Caller, slot: string): Promise<Retirement> {
  using opened = await openWorkspace({
    core: FIXTURE_CORE,
    workspace: repo.workspace,
    scope: repo.scope,
    now: repo.now,
  });
  return await retirementOf(opened, name, { principal: by.principal, tier: by.tier, slot });
}

/** Rules as `nameBy`, then supersedes it as `successorBy`; answers both readings of the rule. */
async function succession(
  nameBy: Caller,
  successorBy: Caller,
): Promise<{ readonly retiredBy: RecordId | null; readonly successor: RecordId; readonly retires: boolean }> {
  const { id: claim, slot } = await freshClaim();
  const name = await ruleAs(nameBy, claim);
  const { retires } = await predicted(name, successorBy, slot);
  const successor = await ruleAs(successorBy, claim, [name]);
  return { retiredBy: (await weighed(slot, name)).retiredBy, successor, retires };
}

beforeAll(async () => {
  repo = await makeFixtureRepo("succession", [CLAIM_DECLARATION]);
  [maintainer, peer, arbiter, agent, stranger] = await Promise.all([
    caller("maintainer", "tty", "person"),
    caller("peer", "tty", "person"),
    caller("arbiter", "tty", "person"),
    caller("agent", "model", "delegate"),
    caller("stranger", "tty", null),
  ]);
  const listed = [maintainer, peer, arbiter, agent];
  await writeTrustFile(
    repo.ctx,
    "allowed-signers",
    [repo.key, ...listed.map(({ key }) => key)].map((key) => allowedSignersLine(key)).join(""),
  );
  await writeTrustFile(
    repo.ctx,
    "roles",
    [
      `${repo.key.principal} owner any`,
      `${maintainer.principal} maintainer any`,
      `${peer.principal} maintainer any`,
      `${arbiter.principal} arbiter any`,
      `${agent.principal} delegate any`,
      "",
    ].join("\n"),
  );
}, 60_000);

afterAll(async () => {
  await repo.cleanup();
  await Promise.all(
    [maintainer, peer, arbiter, agent, stranger].map(({ key }) => rm(key.dir, { recursive: true, force: true })),
  );
});

describe("which succession retires a ruling, for any writer", () => {
  test("a policy naming a ruling retires nothing", async () => {
    const { id: claim, slot } = await freshClaim();
    const name = await ruleAs(agent, claim);
    const policy: RulingRecord = {
      kind: "ruling",
      supersedes: [name],
      schemaVersion: CURRENT_SCHEMA_VERSIONS.ruling,
      over: { type: CLAIM_TYPE, scope: {} },
      verdict: "holds",
      reason: "a policy naming a claim's ruling",
      reads: [],
    };
    await writeFixtureRecords(repo, [{ kind: "ruling", value: policy }]);

    expect((await weighed(slot, name)).retiredBy).toBeNull();
  });

  test("a ruling naming a ruling on another slot retires nothing", async () => {
    const named = await freshClaim();
    const other = await freshClaim();
    const name = await ruleAs(agent, named.id);
    const { retires } = await predicted(name, maintainer, other.slot);
    await ruleAs(maintainer, other.id, [name]);

    expect((await weighed(named.slot, name)).retiredBy).toBeNull();
    expect(retires).toBe(false);
  });

  test("a higher tier retires a lower", async () => {
    const { retiredBy, successor, retires } = await succession(agent, maintainer);
    expect(retiredBy).toBe(successor);
    expect(retires).toBe(true);
  });

  test("a principal retires its own ruling at its own tier", async () => {
    const { retiredBy, successor, retires } = await succession(maintainer, maintainer);
    expect(retiredBy).toBe(successor);
    expect(retires).toBe(true);
  });

  test("a peer at the same tier retires nothing", async () => {
    const { retiredBy, retires } = await succession(maintainer, peer);
    expect(retiredBy).toBeNull();
    expect(retires).toBe(false);
  });

  test("a person-tier ruling holding override-person retires a peer's ruling and an unvouched one", async () => {
    const overPeer = await succession(maintainer, arbiter);
    const overUnvouched = await succession(stranger, arbiter);

    expect(overPeer.retiredBy).toBe(overPeer.successor);
    expect(overPeer.retires).toBe(true);
    expect(overUnvouched.retiredBy).toBe(overUnvouched.successor);
    expect(overUnvouched.retires).toBe(true);
  });

  test("a successor nothing vouches for retires nothing", async () => {
    const { retiredBy, retires } = await succession(agent, stranger);
    expect(retiredBy).toBeNull();
    expect(retires).toBe(false);
  });

  test("of two counting successions of one name, the first in record order retires it and the other is a fork", async () => {
    const { id: claim, slot } = await freshClaim();
    const name = await ruleAs(agent, claim);
    // Rulings carry no instant, so the earlier of the two in record order is the higher id.
    const [earlier, later] = [maintainer, peer].sort((a, b) =>
      recordId(rulingOf(a, claim, [name])) > recordId(rulingOf(b, claim, [name])) ? -1 : 1,
    );
    const first = await ruleAs(earlier!, claim, [name]);
    const { retires, ...refusal } = await predicted(name, later!, slot);
    await ruleAs(later!, claim, [name]);

    expect((await weighed(slot, name)).retiredBy).toBe(first);
    expect(retires).toBe(false);
    expect(refusal).toEqual({ why: "retired", by: first });
  });

  test("after a succession that does not count, a later one that does retires the name", async () => {
    const { id: claim, slot } = await freshClaim();
    const name = await ruleAs(maintainer, claim);
    await ruleAs(peer, claim, [name]);
    const { retires } = await predicted(name, arbiter, slot);
    const counted = await ruleAs(arbiter, claim, [name]);

    expect((await weighed(slot, name)).retiredBy).toBe(counted);
    expect(retires).toBe(true);
  });

  test("a retired ruling still reports its tier, and an unvouched one reports none", async () => {
    const { id: claim, slot } = await freshClaim();
    const vouched = await ruleAs(agent, claim);
    const unvouched = await ruleAs(stranger, claim);
    await ruleAs(maintainer, claim, [vouched]);

    const retired = await weighed(slot, vouched);
    expect(retired.retiredBy).not.toBeNull();
    expect(retired.tier).toBe("delegate");
    expect(retired.principals).toEqual([agent.principal]);
    expect((await weighed(slot, unvouched)).tier).toBeNull();
  });
});
