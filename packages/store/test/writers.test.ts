import {
  type ClaimRecord,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  slotFor,
} from "@musai/records";
import { type FixtureRepo, makeFixtureRepo } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { claimScopes, dropScope, listScopes } from "../src/scopes.js";
import { listWriterTips, Store, scopeRefName, writerRefName } from "../src/store.js";
import { keyWriter, machineId, principalOfWriter, readMachineId, unkeyedWriter } from "../src/writers.js";

const CLAIM_TYPE = "musai.writers-test/claim@1";
const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: CLAIM_TYPE, identityDimensions: ["id"] };

const LAPTOP = "key-1111111111111111111111111111111111111111111111111111111111111111";
const CI = "key-2222222222222222222222222222222222222222222222222222222222222222";

const repos: FixtureRepo[] = [];

afterEach(async () => {
  for (const repo of repos.splice(0)) {
    await repo.cleanup();
  }
});

function claimAt(id: string): ClaimRecord {
  const conditions = { id };
  return {
    kind: "claim",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CLAIM_TYPE,
    about: [],
    slot: slotFor(CLAIM_DECLARATION, conditions),
    conditions,
    canonical: { statement: `${id} holds` },
    rendering: `${id} holds.`,
    evidence: [],
    exclusiveGroup: null,
  };
}

async function repo(): Promise<FixtureRepo> {
  const made = await makeFixtureRepo("canon", [CLAIM_DECLARATION]);
  repos.push(made);
  return made;
}

function storeOf(at: FixtureRepo, writer?: string, session?: string): Store {
  return new Store({
    ctx: at.ctx,
    scope: "canon",
    now: at.now,
    claimTypes: at.claimTypes,
    ...(writer === undefined ? {} : { writer: async () => writer }),
    ...(session === undefined ? {} : { session }),
  });
}

async function git(at: FixtureRepo, ...args: string[]): Promise<string> {
  return (await execa("git", ["--git-dir", at.ctx.gitDir, ...args])).stdout.trim();
}

async function revParse(at: FixtureRepo, ref: string): Promise<string> {
  return git(at, "rev-parse", ref);
}

async function claimsAt(store: Store): Promise<string[]> {
  return (
    await Promise.all((await store.list("claim")).map(async (id) => (await store.read(id, "claim")) as ClaimRecord))
  )
    .map((claim) => claim.conditions["id"] as string)
    .sort();
}

/** Fetches every writer's ref `from` holds, as a person exchanging only `refs/musai/*` would. */
async function fetchWriters(into: FixtureRepo, from: FixtureRepo): Promise<void> {
  await git(into, "fetch", "--quiet", from.ctx.gitDir, "+refs/musai/*:refs/musai/*");
}

describe("each writer writes its own ref", () => {
  test("a write lands on the writer's ref and on the scope's union, at one commit", async () => {
    const at = await repo();
    await storeOf(at, LAPTOP).put("claim", claimAt("laptop"));

    const union = await revParse(at, scopeRefName("canon"));
    expect(await revParse(at, writerRefName(LAPTOP, "canon"))).toBe(union);
    expect(await listWriterTips(at.ctx)).toEqual([{ writer: LAPTOP, scope: "canon", tip: union }]);
  });

  test("two machines write one scope, exchange their refs, and each fold reads both writers' records", async () => {
    const laptop = await repo();
    const ci = await repo();
    await storeOf(laptop, LAPTOP).put("claim", claimAt("laptop"));
    await storeOf(ci, CI).put("claim", claimAt("ci"));

    await fetchWriters(laptop, ci);
    await fetchWriters(ci, laptop);

    expect(await claimsAt(storeOf(laptop, LAPTOP))).toEqual(["ci", "laptop"]);
    expect(await claimsAt(storeOf(ci, CI))).toEqual(["ci", "laptop"]);
  });

  test("a writer's ref only moves forward, so pushing it to a shared remote never needs a force", async () => {
    const laptop = await repo();
    const ci = await repo();
    const shared = await repo();
    for (let night = 0; night < 3; night++) {
      await storeOf(ci, CI).put("claim", claimAt(`ci-${night}`));
      await storeOf(laptop, LAPTOP).put("claim", claimAt(`laptop-${night}`));
      for (const [machine, writer] of [
        [laptop, LAPTOP],
        [ci, CI],
      ] as const) {
        const own = writerRefName(writer, "canon");
        await git(machine, "push", "--quiet", shared.ctx.gitDir, `${own}:${own}`);
        await git(machine, "fetch", "--quiet", shared.ctx.gitDir, "refs/musai/*:refs/musai/*");
      }
    }

    expect((await listWriterTips(shared.ctx)).map(({ writer }) => writer)).toEqual([LAPTOP, CI]);
    expect(await claimsAt(storeOf(shared))).toEqual(["ci-0", "ci-1", "ci-2", "laptop-0", "laptop-1", "laptop-2"]);
  });

  test("the fold's log walks every writer's commits once, each before the union that merged it", async () => {
    const laptop = await repo();
    const ci = await repo();
    await storeOf(laptop, LAPTOP).put("claim", claimAt("laptop"));
    const before = await revParse(laptop, scopeRefName("canon"));
    await storeOf(ci, CI).put("claim", claimAt("ci"));
    await fetchWriters(laptop, ci);

    const store = storeOf(laptop, LAPTOP);
    const tip = (await store.tip())!;
    const walked: string[] = [];
    for await (const { commit, changed } of store.changesSince(before, tip)) {
      walked.push(commit);
      expect(changed.every(({ bytes }) => bytes !== null)).toBe(true);
    }

    expect(walked.at(-1)).toBe(tip);
    expect(await git(laptop, "rev-list", "--parents", "-n", "1", tip)).toContain(before);
    expect(await store.descends(before, tip)).toBe(true);
  });

  test("a scope only writers' refs hold, as a fresh clone has it, lists and folds", async () => {
    const laptop = await repo();
    const clone = await repo();
    await storeOf(laptop, LAPTOP).put("claim", claimAt("laptop"));
    await fetchWriters(clone, laptop);

    expect((await listScopes(clone.ctx)).map(({ scope }) => scope)).toContain("canon");
    expect(await claimsAt(storeOf(clone))).toEqual(["laptop"]);
    expect(await revParse(clone, scopeRefName("canon"))).toBe(await revParse(laptop, scopeRefName("canon")));
  });
});

describe("scope verbs over writers' refs", () => {
  test("a drop removes every writer's ref of the scope with its union", async () => {
    const at = await repo();
    await storeOf(at, LAPTOP).put("claim", claimAt("laptop"));
    const tip = await revParse(at, scopeRefName("canon"));

    await dropScope(at.ctx, "canon", tip);

    expect(await listWriterTips(at.ctx)).toEqual([]);
    expect(await storeOf(at).tip()).toBeNull();
  });

  test("a drop refuses a writer's ref past the tip its caller read, and leaves every ref", async () => {
    const laptop = await repo();
    const ci = await repo();
    await storeOf(laptop, LAPTOP).put("claim", claimAt("laptop"));
    await storeOf(ci, CI).put("claim", claimAt("ci"));
    await fetchWriters(laptop, ci);
    const read = await revParse(laptop, scopeRefName("canon"));

    await expect(dropScope(laptop.ctx, "canon", read)).rejects.toMatchObject({ reason: "head-moved" });
    expect((await listWriterTips(laptop.ctx)).map(({ writer }) => writer)).toEqual([LAPTOP, CI]);
  });

  test("a scope only writers' refs hold drops at the tip the listing names", async () => {
    const laptop = await repo();
    const clone = await makeFixtureRepo("canon");
    repos.push(clone);
    await storeOf(laptop, LAPTOP).put("claim", claimAt("laptop"));
    await fetchWriters(clone, laptop);
    const listed = (await listScopes(clone.ctx)).find(({ scope }) => scope === "canon")!;

    await dropScope(clone.ctx, "canon", listed.tip);

    expect(await listWriterTips(clone.ctx)).toEqual([]);
  });

  test("a scope its union alone holds is named one writer, once", async () => {
    const at = await repo();
    await storeOf(at).put("claim", claimAt("unwritten"));
    const tip = await revParse(at, scopeRefName("canon"));

    expect(await claimScopes(at.ctx, LAPTOP)).toEqual([{ scope: "canon", tip }]);
    expect(await claimScopes(at.ctx, CI)).toEqual([]);
    expect(await listWriterTips(at.ctx)).toEqual([{ writer: LAPTOP, scope: "canon", tip }]);
  });
});

describe("writer names", () => {
  const MACHINE = "00000000-0000-4000-8000-000000000000";

  test("a key writer names its key principal and back", () => {
    const principal = "key:SHA256:3V4wNk1pXy0wNvT0j3sUFLb3CJ+l5kUcv4oR8hlD0XM";
    const writer = keyWriter(principal, MACHINE);

    expect(writer).toMatch(new RegExp(`^key-[0-9a-f]{64}-${MACHINE}$`));
    expect(principalOfWriter(writer)).toBe(principal);
  });

  test("one key on two machines is two writers", () => {
    const principal = "key:SHA256:3V4wNk1pXy0wNvT0j3sUFLb3CJ+l5kUcv4oR8hlD0XM";

    expect(keyWriter(principal, MACHINE)).not.toBe(keyWriter(principal, MACHINE.replace("0000-4", "1111-4")));
  });

  test("refuses a writer named by anything but a key principal", () => {
    expect(() => keyWriter("alice", MACHINE)).toThrow(/key principal/);
  });

  test("a machine mints its id once and reads the same one after, and writes unkeyed under it", async () => {
    const at = await repo();
    const localDir = `${at.ctx.gitDir}/local`;
    expect(await readMachineId(localDir)).toBeNull();

    const minted = await machineId(localDir);

    expect(minted).toMatch(/^[0-9a-f-]{36}$/);
    expect(await machineId(localDir)).toBe(minted);
    expect(await readMachineId(localDir)).toBe(minted);
    expect(principalOfWriter(unkeyedWriter(minted))).toBeNull();
  });
});

describe("each commit names the session its records were minted for", () => {
  test("a write names its session, and a fetched writer's records keep theirs", async () => {
    const laptop = await repo();
    const ci = await repo();
    const ours = await storeOf(laptop, LAPTOP, "claude-code:one").put("claim", claimAt("laptop"));
    const theirs = await storeOf(ci, CI, "claude-code:two").put("claim", claimAt("ci"));
    await fetchWriters(laptop, ci);

    const minting = await storeOf(laptop, LAPTOP).minting();

    expect(minting.get(ours)).toBe("claude-code:one");
    expect(minting.get(theirs)).toBe("claude-code:two");
  });

  test("one record written at one instant by two writers for no session makes one commit", async () => {
    const laptop = await repo();
    const ci = await repo();
    await storeOf(laptop, LAPTOP).put("claim", claimAt("same"));
    await storeOf(ci, CI).put("claim", claimAt("same"));

    expect(await revParse(laptop, writerRefName(LAPTOP, "canon"))).toBe(await revParse(ci, writerRefName(CI, "canon")));
    expect((await storeOf(laptop).minting()).size).toBe(0);
  });

  test("a record placed whole names no minter, since it was minted elsewhere", async () => {
    const at = await repo();
    const [placed] = await storeOf(at, LAPTOP, "claude-code:one").placeMany([
      { kind: "claim", bytes: canonicalBytes(claimAt("received")) },
    ]);

    expect((await storeOf(at).minting()).has(placed!)).toBe(false);
  });
});
