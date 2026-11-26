import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ClaimTypeDeclaration, type ClaimTypes, type Clock, claimTypesFrom, type RecordId } from "@musai/records";
import {
  type GitContext,
  initWorkspace,
  LOCAL_DIR,
  type PutItem,
  readTrustTip,
  Store,
  writeMainFiles,
} from "@musai/store";
import { type MintAttestationInput, mintAttestation, signAttestation } from "@musai/trust";
import { fixedClock, SCENARIO_INSTANT } from "./clock.js";
import { FIXTURE_CORE } from "./fixture-core.js";
import { declareClaimTypes } from "./module-fixtures.js";
import { describeKey, type TestKey } from "./test-key.js";

/** One committed pair stands for every fixture's own key, so what a fixture signs repeats. */
const WORKSPACE_KEY = fileURLToPath(new URL("../keys/workspace-signing-key", import.meta.url));

/** Places the committed pair as the workspace's own key and registers it as owner, as `init`
 * registers a key it mints. */
export async function placeWorkspaceKey(gitDir: string, now: Clock): Promise<TestKey> {
  const dir = join(gitDir, LOCAL_DIR, "signing");
  await mkdir(dir, { recursive: true });
  const keyPath = join(dir, "key");
  await copyFile(WORKSPACE_KEY, keyPath);
  await copyFile(`${WORKSPACE_KEY}.pub`, `${keyPath}.pub`);
  await chmod(keyPath, 0o600);
  const key = await describeKey(dir, keyPath, "musai-workspace");
  await writeMainFiles(
    { gitDir },
    {
      "allowed-signers": `${key.principal} namespaces="musai" ${key.pubKeyLine}\n`,
      roles: `${key.principal} owner any\n`,
    },
    now,
  );
  return key;
}

export interface FixtureRepo {
  workspace: string;
  ctx: GitContext;
  scope: string;
  /** The fixture core's types plus whatever the fixture declared. */
  claimTypes: ClaimTypes;
  /** Dates every commit the fixture's helpers mint, and any store a test builds over it. */
  now: Clock;
  /** The workspace's own key, registered as owner, as `init` leaves one. */
  key: TestKey;
  /** Disposed by `cleanup` ahead of the directory, since an open index holds its file. */
  keep<T extends Disposable>(resource: T): T;
  cleanup(): Promise<void>;
}

/** Built by the initialiser a user runs, with declarations seeded as modules so the fold reads
 * them as it would an installed pack's. */
export async function makeFixtureRepo(
  scope = "test",
  declarations: readonly ClaimTypeDeclaration[] = [],
): Promise<FixtureRepo> {
  const workspace = await mkdtemp(join(tmpdir(), "musai-fixture-"));
  const now = fixedClock(SCENARIO_INSTANT);
  const { gitDir } = await initWorkspace(workspace, { now });
  const ctx: GitContext = { gitDir };
  const key = await placeWorkspaceKey(gitDir, now);
  const claimTypes = claimTypesFrom([...FIXTURE_CORE.claimTypes, ...declarations]);

  if (declarations.length > 0) {
    const store = new Store({ ctx, scope, now, claimTypes });
    await declareClaimTypes(store, declarations);
  }

  const kept = new DisposableStack();
  return {
    workspace,
    ctx,
    scope,
    claimTypes,
    now,
    key,
    keep: (resource) => kept.use(resource),
    async cleanup() {
      kept.dispose();
      await rm(workspace, { recursive: true, force: true });
    },
  };
}

/** Through the `Store`, so no test helper computes a record id. */
export async function writeFixtureRecords(repo: FixtureRepo, items: PutItem[]): Promise<RecordId[]> {
  const store = new Store({ ctx: repo.ctx, scope: repo.scope, now: repo.now, claimTypes: repo.claimTypes });
  return store.putMany(items);
}

/** A signed attestation landed in the fixture, made under its trust's tip unless `trust` names
 * another commit, signed by `key` (the workspace's own where absent) unless `key` is `null`. */
export async function landAttestation(
  repo: FixtureRepo,
  input: Omit<MintAttestationInput, "trust"> & { readonly trust?: string },
  key: TestKey | null = repo.key,
): Promise<RecordId> {
  const trust = input.trust ?? (await readTrustTip(repo.ctx));
  const attestation = mintAttestation({ ...input, trust });
  const signature = key === null ? undefined : await signAttestation({ attestation, keyPath: key.keyPath });
  const [id] = await writeFixtureRecords(repo, [
    { kind: "attestation", value: attestation.record, ...(signature === undefined ? {} : { signature }) },
  ]);
  return id!;
}
