import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { IndexDb } from "@musai/fold";
import {
  type ClaimTypeDeclaration,
  type Clock,
  type ContributionEntry,
  CURRENT_SCHEMA_VERSIONS,
  type ModuleManifest,
  type ModuleRecord,
  type RecordId,
  timestamp,
  versionString,
} from "@musai/records";
import { LOCAL_DIR, MUSAI_DIR, type RecordStore, readTrustTip, Store } from "@musai/store";
import { mintAttestation, signAttestation } from "@musai/trust";
import { gitInitWorkTree } from "./own-git.js";
import { describeKey } from "./test-key.js";

/** A module whose one rule holds when `node -e` exits cleanly in the project's tree. */
export const CLEAN_MODULE_RULE = "fixture-clean/exits-cleanly";

export const CLEAN_MODULE_SOURCE = fileURLToPath(new URL("../modules/exits-cleanly/", import.meta.url));

/** A fresh copy of that module's source as a repository of its own, so a test may edit it. */
export async function copyCleanModule(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musai-clean-module-"));
  await cp(CLEAN_MODULE_SOURCE, dir, { recursive: true });
  await gitInitWorkTree(dir);
  return dir;
}

export async function foldedIndex(store: RecordStore): Promise<IndexDb> {
  const index = new IndexDb(":memory:");
  await index.fold(store);
  return index;
}

/** Leaves only the file, for a test that reads or moves it rather than the index. */
export async function foldClosed(path: string, store: RecordStore): Promise<void> {
  using index = new IndexDb(path);
  await index.fold(store);
}

/** Stands in for all but the contributions, for a module a test installs and never builds. */
export function manifestWithContributions(entries: readonly ContributionEntry[]): ModuleManifest {
  return {
    protocolVersion: 1,
    contributions: [...entries],
    sourceTree: { digest: { gitTree: "a".repeat(40) } },
    toolchain: [{ name: "node", version: versionString("24.0.0") }],
    packages: [],
  };
}

/** The records of module `name` the store holds that none of its others supersedes, which a
 * record written around `installModule` replaces as an install does. */
async function liveModuleRecordsIn(store: Store, name: string): Promise<RecordId[]> {
  const named: ModuleRecord[] = [];
  const ids: RecordId[] = [];
  for (const id of await store.list("module")) {
    const record = (await store.read(id, "module")) as ModuleRecord;
    if (record.name === name) {
      named.push(record);
      ids.push(id);
    }
  }
  const superseded = new Set(named.flatMap((record) => record.supersedes));
  return ids.filter((id) => !superseded.has(id)).sort();
}

/** Writes around `installModule`, which has no data-only arm; seed under a name nothing else
 * installs, since a record of it written later supersedes this one and drops the seeded types. */
export async function declareClaimTypes(
  store: Store,
  declarations: readonly ClaimTypeDeclaration[],
): Promise<RecordId[]> {
  const byModule = new Map<string, ClaimTypeDeclaration[]>();
  for (const declaration of declarations) {
    const slash = declaration.type.indexOf("/");
    if (slash === -1) {
      throw new Error(`a module cannot declare a type its own name does not namespace: ${declaration.type}`);
    }
    const moduleName = declaration.type.slice(0, slash);
    byModule.set(moduleName, [...(byModule.get(moduleName) ?? []), declaration]);
  }

  const ids: RecordId[] = [];
  for (const [name, entries] of byModule) {
    const sorted = [...entries].sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
    const manifest = manifestWithContributions(
      sorted.map((declaration) => ({
        kind: "claim-type",
        id: declaration.type,
        version: versionString("1"),
        input: {
          identityDimensions: declaration.identityDimensions,
          ...(declaration.canonical === undefined ? {} : { canonical: declaration.canonical }),
        },
        output: true,
        documentation: `the ${declaration.type} claim type`,
      })),
    );
    const minted = await store.putMany([
      {
        kind: "module",
        value: {
          kind: "module",
          schemaVersion: CURRENT_SCHEMA_VERSIONS.module,
          name,
          version: versionString("1.0.0"),
          manifest,
          bundle: null,
          build: null,
          supersedes: await liveModuleRecordsIn(store, name),
        },
      },
    ]);
    await vouchInstall(store, minted[0]!);
    ids.push(...minted);
  }
  return ids;
}

/** The maker's attestation an install of `id` carries, signed by the workspace's own key as an
 * owner's, so the module counts as one `module build` installs does. */
export async function vouchInstall(store: Store, id: RecordId): Promise<RecordId> {
  const dir = join(store.gitDir, LOCAL_DIR, "signing");
  const key = await describeKey(dir, join(dir, "key"), "musai-workspace");
  const attestation = mintAttestation({
    subject: id,
    principal: key.principal,
    principalClass: "agent",
    via: "process",
    purpose: "made",
    at: timestamp("2026-01-01T00:00:00.000Z"),
    trust: await readTrustTip({ gitDir: store.gitDir }),
  });
  const signature = await signAttestation({ attestation, keyPath: key.keyPath });
  const [vouched] = await store.putMany([{ kind: "attestation", value: attestation.record, signature }]);
  return vouched!;
}

/** Writes through the store, skipping an install's checks, so a contribution at a point no
 * workspace declares lands as it stands. */
export async function installModuleRecord(
  workspace: string,
  scope: string,
  name: string,
  contributions: readonly ContributionEntry[],
  now: Clock,
): Promise<void> {
  const store = new Store({ ctx: { gitDir: join(workspace, MUSAI_DIR) }, scope, now });
  const moduleRecord: ModuleRecord = {
    kind: "module",
    supersedes: await liveModuleRecordsIn(store, name),
    schemaVersion: CURRENT_SCHEMA_VERSIONS.module,
    name,
    version: versionString("1"),
    manifest: manifestWithContributions(contributions),
    bundle: null,
    build: null,
  };
  const [id] = await store.putMany([{ kind: "module", value: moduleRecord }]);
  await vouchInstall(store, id!);
}

export async function installEmptyModule(workspace: string, scope: string, name: string, now: Clock): Promise<void> {
  await installModuleRecord(workspace, scope, name, [], now);
}
