import { isDeepStrictEqual } from "node:util";
import type { IndexDb, IndexedRecord } from "@musai/fold";
import { ANY_SCOPE, type ModuleRecord, type RecordId, rawId, type ShippedModule } from "@musai/records";
import { may } from "@musai/trust";
import { type SignatureChecker, signatureCheck } from "./signature-check.js";

/** What a module record's admission reads: the store's sidecars and the trust branch's history. */
export type ModuleAdmissionSources = SignatureChecker;

export function isShipped(record: ModuleRecord, shipped: readonly ShippedModule[]): boolean {
  return shipped.some(
    (module) =>
      module.name === record.name &&
      module.version === record.version &&
      record.bundle === rawId(module.bundleBytes) &&
      isDeepStrictEqual(module.manifest, record.manifest),
  );
}

/** The shipped modules a workspace holds only as another build, which runs as that build, or not
 * at all where no install vouches for it, until `init` installs this one. */
export function otherBuilds(
  index: IndexDb,
  read: (id: RecordId) => unknown,
  shipped: readonly ShippedModule[],
): string[] {
  const current = new Set(
    index
      .installedModuleRecords()
      .filter((held) => isShipped(read(held.id) as ModuleRecord, shipped))
      .map((held) => held.name),
  );
  const held = new Set(index.recordsOfKind("module").map(({ record }) => (record as ModuleRecord).name));
  return shipped.map((module) => module.name).filter((name) => held.has(name) && !current.has(name));
}

/** Whether a maker's attestation over `id` is signed by its principal's key and names a trust
 * commit at which that principal held `install`, whatever class it claims. */
async function vouchedInstall(index: IndexDb, id: RecordId, sources: ModuleAdmissionSources): Promise<boolean> {
  for (const attestation of index.attestationsBySubject(id)) {
    if (attestation.record.purpose !== "made") {
      continue;
    }
    const checked = await signatureCheck(sources, attestation);
    if (checked.good && may(checked.trust.matrix, attestation.record.principal, "install", ANY_SCOPE)) {
      return true;
    }
  }
  return false;
}

/** The module records that count: one this build ships, or one an installer vouches for. */
export async function moduleAdmission(
  index: IndexDb,
  sources: ModuleAdmissionSources,
  shipped: readonly ShippedModule[],
): Promise<(held: IndexedRecord) => boolean> {
  const admitted = new Set<RecordId>();
  for (const { id, record } of index.recordsOfKind("module")) {
    if (isShipped(record as ModuleRecord, shipped) || (await vouchedInstall(index, id, sources))) {
      admitted.add(id);
    }
  }
  return (held) => admitted.has(held.id);
}
