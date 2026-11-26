import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaimRecord, type ClaimTypeDeclaration, CURRENT_SCHEMA_VERSIONS, slotFor } from "@musai/records";
import { type FixtureRepo, makeFixtureRepo } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { Store, writerRefName } from "../src/store.js";
import { GIT_STORE } from "../src/workspace-store.js";

const CLAIM_TYPE = "musai.remote-test/claim@1";
const CLAIM_DECLARATION: ClaimTypeDeclaration = { type: CLAIM_TYPE, identityDimensions: ["id"] };

const LAPTOP_MACHINE = "11111111-1111-4111-8111-111111111111";
const CI_MACHINE = "22222222-2222-4222-8222-222222222222";
const LAPTOP = `workspace-${LAPTOP_MACHINE}`;
const CI = `workspace-${CI_MACHINE}`;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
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

async function machine(): Promise<FixtureRepo> {
  const made = await makeFixtureRepo("canon", [CLAIM_DECLARATION]);
  cleanups.push(() => made.cleanup());
  return made;
}

/** A bare repository no workspace owns, as a project's origin would be. */
async function sharedRemote(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musai-remote-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await execa("git", ["init", "--quiet", "--bare", dir]);
  return dir;
}

async function write(at: FixtureRepo, writer: string, id: string): Promise<void> {
  const store = new Store({
    ctx: at.ctx,
    scope: "canon",
    now: at.now,
    claimTypes: at.claimTypes,
    writer: async () => writer,
  });
  await store.put("claim", claimAt(id));
}

async function claimsAt(at: FixtureRepo): Promise<string[]> {
  const store = new Store({ ctx: at.ctx, scope: "canon", now: at.now, claimTypes: at.claimTypes });
  const claims = await Promise.all((await store.list("claim")).map((id) => store.read(id, "claim")));
  return claims.map((claim) => (claim as ClaimRecord).conditions["id"] as string).sort();
}

describe("the exchange of writers' refs with a remote", () => {
  test("two machines push and fetch both ways, night after night, and no ref is ever refused", async () => {
    const laptop = await machine();
    const ci = await machine();
    const remote = await sharedRemote();
    const laptopStore = GIT_STORE.open(laptop.workspace);
    const ciStore = GIT_STORE.open(ci.workspace);

    for (let night = 0; night < 3; night++) {
      await write(laptop, LAPTOP, `laptop-${night}`);
      await write(ci, CI, `ci-${night}`);
      const moved = [
        ...(await laptopStore.pushOwn(remote, LAPTOP_MACHINE, false)),
        ...(await ciStore.pushOwn(remote, CI_MACHINE, false)),
        ...(await laptopStore.fetchOthers(remote, LAPTOP_MACHINE, false, laptop.now)),
        ...(await ciStore.fetchOthers(remote, CI_MACHINE, false, ci.now)),
      ];
      expect(moved.filter(({ status }) => status === "refused")).toEqual([]);
    }

    const all = ["ci-0", "ci-1", "ci-2", "laptop-0", "laptop-1", "laptop-2"];
    expect(await claimsAt(laptop)).toEqual(all);
    expect(await claimsAt(ci)).toEqual(all);
  });

  test("a push carries only this machine's refs, and a fetch brings only other machines'", async () => {
    const laptop = await machine();
    const ci = await machine();
    const remote = await sharedRemote();
    await write(laptop, LAPTOP, "laptop");
    await write(ci, CI, "ci");
    await GIT_STORE.open(ci.workspace).pushOwn(remote, CI_MACHINE, false);
    await GIT_STORE.open(laptop.workspace).fetchOthers(remote, LAPTOP_MACHINE, false, laptop.now);

    const pushed = await GIT_STORE.open(laptop.workspace).pushOwn(remote, LAPTOP_MACHINE, false);
    const fetched = await GIT_STORE.open(ci.workspace).fetchOthers(remote, CI_MACHINE, false, ci.now);

    expect(pushed.map(({ ref, status }) => [ref, status])).toEqual([[writerRefName(LAPTOP, "canon"), "new"]]);
    expect(fetched.map(({ ref, status }) => [ref, status])).toEqual([[writerRefName(LAPTOP, "canon"), "new"]]);
  });

  test("a plan names what would move and moves nothing", async () => {
    const laptop = await machine();
    const remote = await sharedRemote();
    await write(laptop, LAPTOP, "laptop");

    const planned = await GIT_STORE.open(laptop.workspace).pushOwn(remote, LAPTOP_MACHINE, true);

    expect(planned.map(({ status }) => status)).toEqual(["new"]);
    expect((await execa("git", ["--git-dir", remote, "for-each-ref"])).stdout).toBe("");
  });

  test("a writer's ref the remote rewound is refused, never forced, and the local copy stays", async () => {
    const laptop = await machine();
    const ci = await machine();
    const remote = await sharedRemote();
    await write(ci, CI, "ci-0");
    await write(ci, CI, "ci-1");
    const ciStore = GIT_STORE.open(ci.workspace);
    await ciStore.pushOwn(remote, CI_MACHINE, false);
    await GIT_STORE.open(laptop.workspace).fetchOthers(remote, LAPTOP_MACHINE, false, laptop.now);
    const ref = writerRefName(CI, "canon");
    const held = (await execa("git", ["--git-dir", laptop.ctx.gitDir, "rev-parse", ref])).stdout;
    await execa("git", ["--git-dir", remote, "update-ref", ref, `${held}^`]);

    const fetched = await GIT_STORE.open(laptop.workspace).fetchOthers(remote, LAPTOP_MACHINE, false, laptop.now);

    expect(fetched.map(({ status }) => status)).toEqual(["refused"]);
    expect((await execa("git", ["--git-dir", laptop.ctx.gitDir, "rev-parse", ref])).stdout).toBe(held);
  });

  test("a remote git cannot reach is a tool refusal naming it", async () => {
    const laptop = await machine();
    const missing = join(tmpdir(), "musai-remote-nowhere", "remote.git");

    await expect(
      GIT_STORE.open(laptop.workspace).fetchOthers(missing, LAPTOP_MACHINE, false, laptop.now),
    ).rejects.toMatchObject({
      reason: "tool-unavailable",
    });
  });

  test("each machine's blobs reach the other through the remote, merged and never forced", async () => {
    const laptop = await machine();
    const ci = await machine();
    const remote = await sharedRemote();
    const laptopStore = GIT_STORE.open(laptop.workspace);
    const ciStore = GIT_STORE.open(ci.workspace);
    const laptops = await laptopStore.blobs(laptop.now).put(new TextEncoder().encode("built on the laptop"));
    const cis = await ciStore.blobs(ci.now).put(new TextEncoder().encode("built on CI"));

    const turns = [
      ...(await laptopStore.pushOwn(remote, LAPTOP_MACHINE, false)),
      ...(await ciStore.fetchOthers(remote, CI_MACHINE, false, ci.now)),
      ...(await ciStore.pushOwn(remote, CI_MACHINE, false)),
      ...(await laptopStore.fetchOthers(remote, LAPTOP_MACHINE, false, laptop.now)),
    ];

    expect(turns.filter(({ status }) => status === "refused")).toEqual([]);
    for (const store of [laptopStore, ciStore]) {
      expect(new TextDecoder().decode(await store.blobs(laptop.now).read(laptops))).toBe("built on the laptop");
      expect(new TextDecoder().decode(await store.blobs(laptop.now).read(cis))).toBe("built on CI");
    }
  });

  test("a push of blobs the remote moved past is refused and named, and goes once a fetch merged them", async () => {
    const laptop = await machine();
    const ci = await machine();
    const remote = await sharedRemote();
    const laptopStore = GIT_STORE.open(laptop.workspace);
    const ciStore = GIT_STORE.open(ci.workspace);
    await laptopStore.blobs(laptop.now).put(new TextEncoder().encode("built on the laptop"));
    await ciStore.blobs(ci.now).put(new TextEncoder().encode("built on CI"));
    await laptopStore.pushOwn(remote, LAPTOP_MACHINE, false);

    const refused = await ciStore.pushOwn(remote, CI_MACHINE, false);
    const fetched = await ciStore.fetchOthers(remote, CI_MACHINE, false, ci.now);
    const pushed = await ciStore.pushOwn(remote, CI_MACHINE, false);

    expect(refused.map(({ ref, status }) => [ref, status])).toEqual([["refs/heads/blobs", "refused"]]);
    expect(fetched.map(({ ref, status }) => [ref, status])).toEqual([["refs/heads/blobs", "moved"]]);
    expect(pushed.map(({ ref, status }) => [ref, status])).toEqual([["refs/heads/blobs", "moved"]]);
  });
});
