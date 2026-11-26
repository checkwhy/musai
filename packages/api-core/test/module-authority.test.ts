import {
  type ContributionEntry,
  type CoreDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  type ModuleRecord,
  type PrincipalClass,
  type RecordId,
  recordId,
  type ShippedModule,
  timestamp,
  versionString,
} from "@musai/records";
import { readTrustTip } from "@musai/store";
import {
  allowedSignersLine,
  blobStoreOf,
  FIXTURE_CORE,
  type FixtureRepo,
  generateTestKey,
  landAttestation,
  makeFixtureRepo,
  manifestWithContributions,
  type TestKey,
  writeFixtureRecords,
  writeTrustFile,
} from "@musai/test-support";
import { mintAttestation } from "@musai/trust";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { invokeContribution } from "../src/contribution.js";
import { openWorkspace } from "../src/open-workspace.js";
import { signerFor } from "../src/principal.js";

const NAME = "fixture-held";
const RULE_ID = `${NAME}/nested/answer`;
const SHIPPED_NAME = "fixture-shipped";
const AT = timestamp("2026-01-01T00:00:00.000Z");

/** A query answering `marker`, so whichever install a name resolves to says which it is. */
function answering(marker: string, id = RULE_ID): ContributionEntry {
  return {
    kind: "query",
    id,
    version: versionString("1"),
    input: {
      type: "object",
      additionalProperties: false,
      properties: {},
      statement: `SELECT '${marker}' AS answer FROM records LIMIT 1`,
      tables: ["records"],
    },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["rows"],
      properties: {
        rows: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["answer"],
            properties: { answer: { type: "string" } },
          },
        },
      },
    },
    documentation: `the answer ${marker} gives`,
  };
}

/** A module record of `name`, `marker` varying what it answers, so its id can be ground. */
function moduleRecord(marker: string, supersedes: readonly RecordId[], name = NAME): ModuleRecord {
  return {
    kind: "module",
    supersedes: [...supersedes],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.module,
    name,
    version: versionString("1.0.0"),
    manifest: manifestWithContributions([answering(marker, name === NAME ? RULE_ID : `${name}/answer`)]),
    bundle: recordId({ marker: `bundle ${marker}` }),
    build: recordId({ marker: `build ${marker}` }),
  };
}

/** The first record `marker-N` mints whose id sorts below `rival`, as a grinding author would. */
function groundBelow(rival: RecordId, supersedes: readonly RecordId[], marker: string): ModuleRecord {
  for (let attempt = 0; ; attempt++) {
    const candidate = moduleRecord(`${marker}-${attempt}`, supersedes);
    if (recordId(candidate) < rival) {
      return candidate;
    }
  }
}

let owner: TestKey;
let formerOwner: TestKey;
let delegate: TestKey;
let stranger: TestKey;

beforeAll(async () => {
  [owner, formerOwner, delegate, stranger] = await Promise.all(
    ["owner", "former-owner", "delegate", "stranger"].map((name) => generateTestKey(name)),
  );
});

let repo: FixtureRepo;
let shipped: ShippedModule;
let core: CoreDeclaration;

interface Vouch {
  readonly by: TestKey | null;
  readonly principal?: string;
  readonly principalClass?: PrincipalClass;
  /** The trust commit the attestation names; absent, the tip it was made under. */
  readonly trust?: string;
}

async function land(record: ModuleRecord, vouch: Vouch): Promise<RecordId> {
  const [id] = await writeFixtureRecords(repo, [{ kind: "module", value: record }]);
  if (vouch.by === null && vouch.principal === undefined) {
    return id!;
  }
  const principalClass = vouch.principalClass ?? "person";
  await landAttestation(
    repo,
    {
      subject: id!,
      principal: vouch.principal ?? vouch.by!.principal,
      principalClass,
      via: principalClass === "agent" ? "model" : "tty",
      purpose: "made",
      at: AT,
      ...(vouch.trust === undefined ? {} : { trust: vouch.trust }),
    },
    vouch.by,
  );
  return id!;
}

/** Writes the signers and the roles, the workspace's own key among them, as one trust commit. */
async function grantRoles(roles: string, signers = [owner, formerOwner, delegate]): Promise<string> {
  await writeTrustFile(
    repo.ctx,
    "allowed-signers",
    [repo.key, ...signers].map((key) => allowedSignersLine(key)).join(""),
  );
  await writeTrustFile(repo.ctx, "roles", roles);
  return readTrustTip(repo.ctx);
}

/** What each name resolves to and what its rule answers, as every module reading reaches it. */
async function resolution(): Promise<{
  installed: RecordId | undefined;
  answer: string | undefined;
  shipped: string | undefined;
  forks: number;
}> {
  const opened = repo.keep(await openWorkspace({ core, workspace: repo.workspace, scope: repo.scope, now: repo.now }));
  const ask = async (module: string, id: string): Promise<string | undefined> => {
    const entry = opened.index.contributionById(id)?.entry;
    if (entry === undefined) {
      return undefined;
    }
    const answered = (await invokeContribution(opened, module, entry, {})) as {
      output: { rows: { answer: string }[] };
    };
    return answered.output.rows[0]?.answer;
  };
  return {
    installed: opened.index.installedModuleRecords().find((each) => each.name === NAME)?.id,
    answer: await ask(NAME, RULE_ID),
    shipped: await ask(SHIPPED_NAME, `${SHIPPED_NAME}/answer`),
    forks: opened.index.forkedModules().length,
  };
}

let legitimate: RecordId;

beforeEach(async () => {
  repo = await makeFixtureRepo("authority");
  const bundleBytes = new TextEncoder().encode("the shipped build");
  const bundle = await blobStoreOf(repo.workspace).put(bundleBytes);
  const record = { ...moduleRecord("shipped", [], SHIPPED_NAME), bundle };
  shipped = { name: record.name, version: record.version, manifest: record.manifest, bundleBytes };
  core = { ...FIXTURE_CORE, shipped: async () => [shipped] };
  await writeFixtureRecords(repo, [{ kind: "module", value: record }]);
});

afterEach(async () => {
  await repo.cleanup();
});

const ROLES = () =>
  `${owner.principal} owner any\n${formerOwner.principal} owner any\n${delegate.principal} delegate any\n`;

describe("a module record takes over a name only on an installer's signed word", () => {
  beforeEach(async () => {
    await grantRoles(ROLES());
    legitimate = await land(moduleRecord("rightful", []), { by: owner });
  });

  test("the owner's own signed successor replaces the install and its answer, so the harness sees a take-over", async () => {
    const successor = await land(moduleRecord("successor", [legitimate]), { by: owner });
    expect(await resolution()).toEqual({ installed: successor, answer: "successor", shipped: "shipped", forks: 0 });
  });

  test.each([
    ["an unregistered key", "stranger"],
    ["a registered principal holding no role that installs", "delegate"],
    ["the owner's name with no signature", "unsigned owner"],
    ["the owner's name claiming to be an agent, unsigned", "unsigned agent"],
    ["the owner's name signed by another listed key", "forged owner"],
  ] as const)(
    "a successor and a rival ground below the install's id, vouched for by %s, move no answer",
    async (_, key) => {
      const vouch: Vouch =
        key === "stranger"
          ? { by: stranger }
          : key === "delegate"
            ? { by: delegate }
            : key === "unsigned owner"
              ? { by: null, principal: owner.principal }
              : key === "forged owner"
                ? { by: delegate, principal: owner.principal }
                : { by: null, principal: owner.principal, principalClass: "agent" };
      await land(groundBelow(legitimate, [legitimate], "superseding"), vouch);
      await land(groundBelow(legitimate, [], "forking"), vouch);
      await land(moduleRecord("beside the shipped", [], SHIPPED_NAME), vouch);
      expect(await resolution()).toEqual({ installed: legitimate, answer: "rightful", shipped: "shipped", forks: 0 });
    },
  );

  test("an owner's signature over another subject vouches for no install", async () => {
    const hostile = groundBelow(legitimate, [legitimate], "borrowed");
    const [id] = await writeFixtureRecords(repo, [{ kind: "module", value: hostile }]);
    const elsewhere = await landAttestation(
      repo,
      {
        subject: legitimate,
        principal: owner.principal,
        principalClass: "person",
        via: "tty",
        purpose: "asserted",
        at: AT,
      },
      owner,
    );
    const { store } = repo.keep(
      await openWorkspace({ core, workspace: repo.workspace, scope: repo.scope, now: repo.now }),
    );
    const signature = await store.readSidecar(elsewhere);
    const moved = mintAttestation({
      subject: id!,
      principal: owner.principal,
      principalClass: "person",
      via: "tty",
      purpose: "made",
      at: AT,
      trust: await readTrustTip(repo.ctx),
    });
    await writeFixtureRecords(repo, [{ kind: "attestation", value: moved.record, signature: signature! }]);
    expect(await resolution()).toEqual({ installed: legitimate, answer: "rightful", shipped: "shipped", forks: 0 });
  });

  test("an install its installer signed while holding install keeps counting once the role is removed", async () => {
    const before = await land(moduleRecord("successor", [legitimate]), { by: formerOwner });
    await grantRoles(`${owner.principal} owner any\n${delegate.principal} delegate any\n`);
    expect(await resolution()).toEqual({ installed: before, answer: "successor", shipped: "shipped", forks: 0 });
  });

  test("an install signed after the role was removed counts for nothing, naming the tip it was made under", async () => {
    await grantRoles(`${owner.principal} owner any\n${delegate.principal} delegate any\n`);
    await land(groundBelow(legitimate, [legitimate], "former"), { by: formerOwner });
    expect(await resolution()).toEqual({ installed: legitimate, answer: "rightful", shipped: "shipped", forks: 0 });
  });

  test("an install naming a trust commit the branch does not hold is read at the tip", async () => {
    await grantRoles(`${owner.principal} owner any\n${delegate.principal} delegate any\n`);
    await land(groundBelow(legitimate, [legitimate], "unheld"), { by: formerOwner, trust: "ab".repeat(20) });
    expect(await resolution()).toEqual({ installed: legitimate, answer: "rightful", shipped: "shipped", forks: 0 });
  });

  test("a key the tip revokes vouches for nothing, whatever trust commit it names", async () => {
    const earlier = await readTrustTip(repo.ctx);
    await land(groundBelow(legitimate, [legitimate], "revoked"), { by: formerOwner, trust: earlier });
    await writeTrustFile(repo.ctx, "revoked-keys", `${formerOwner.principal}\n`);
    expect(await resolution()).toEqual({ installed: legitimate, answer: "rightful", shipped: "shipped", forks: 0 });
  });

  test("with the admission predicate switched off, a stranger's ground successor takes the name, so the harness bites", async () => {
    const hostile = await land(groundBelow(legitimate, [legitimate], "unchecked"), { by: stranger });
    using opened = await openWorkspace({ core, workspace: repo.workspace, scope: repo.scope, now: repo.now });
    expect(opened.index.contributionById(RULE_ID)?.moduleRecord).toBe(legitimate);
    opened.index.admitModules(() => true);
    expect(opened.index.contributionById(RULE_ID)?.moduleRecord).toBe(hostile);
  });
});

describe("a trust naming who acts but no one who may install", () => {
  test("admits the builds this kernel ships and nothing else, however it is vouched for", async () => {
    await grantRoles(`${delegate.principal} delegate any\n`);
    await land(moduleRecord("vouched by a delegate", []), { by: delegate });
    expect(await resolution()).toEqual({ installed: undefined, answer: undefined, shipped: "shipped", forks: 0 });
  });
});

describe("a trust naming no one", () => {
  test("grants nothing, so a module no installer vouches for counts for nothing", async () => {
    await writeTrustFile(repo.ctx, "allowed-signers", "");
    await writeTrustFile(repo.ctx, "roles", "");
    await land(moduleRecord("unvouched", []), { by: null });
    await land(moduleRecord("self-vouched", []), { by: stranger });
    expect(await resolution()).toEqual({ installed: undefined, answer: undefined, shipped: "shipped", forks: 0 });
  });
});

describe("two installs an installer vouches for", () => {
  beforeEach(async () => {
    await grantRoles(`${owner.principal} owner any\n`);
    legitimate = await land(moduleRecord("rightful", []), { by: owner });
  });

  test("neither superseding the other fork the name and resolve to neither", async () => {
    await land(moduleRecord("rival", []), { by: owner });
    expect(await resolution()).toEqual({ installed: undefined, answer: undefined, shipped: "shipped", forks: 1 });
  });

  test("under two names declaring one contribution id refuse to resolve it, naming both", async () => {
    const other = await land(moduleRecord("other name", [], `${NAME}/nested`), { by: owner });
    await expect(resolution()).rejects.toThrow([legitimate, other].sort().join(", "));
  });
});

describe("a workspace's own key, registered when it is made", () => {
  test("vouches for nothing it did not install, so a planted module counts for nothing", async () => {
    await land(moduleRecord("planted", []), { by: null });
    {
      using opened = await openWorkspace({ core, workspace: repo.workspace, scope: repo.scope, now: repo.now });
      expect((await signerFor(opened, { via: "model", principalName: undefined }, undefined)).principal).toBe(
        repo.key.principal,
      );
    }
    expect(await resolution()).toEqual({ installed: undefined, answer: undefined, shipped: "shipped", forks: 0 });
  });
});

describe("a workspace opened with no distribution core", () => {
  test("ships nothing, so only an installer's signed install counts", async () => {
    await grantRoles(ROLES());
    const signed = await land(moduleRecord("rightful", []), { by: owner });
    using opened = await openWorkspace({ workspace: repo.workspace, scope: repo.scope, now: repo.now });
    expect(opened.index.installedModuleRecords().map(({ id }) => id)).toEqual([signed]);
  });
});
