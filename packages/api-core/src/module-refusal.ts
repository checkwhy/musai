import { ANY_SCOPE, type ModuleRecord, type RecordId, type ShippedModule } from "@musai/records";
import { may } from "@musai/trust";
import { installRemedy, signerFor } from "./principal.js";
import { signatureCheck } from "./signature-check.js";
import type { Workspace } from "./workspace.js";

/** Why a module record does not count, as the next act that would make it count. */
export async function unadmittedBecause(
  opened: Workspace,
  id: RecordId,
  shipped: readonly ShippedModule[],
): Promise<string> {
  const record = opened.read(id) as ModuleRecord;
  const ownName = shipped.find((module) => module.name === record.name);
  if (ownName !== undefined) {
    return `${record.name} ${record.version} is a build of a module this distribution ships, and not this build's ${ownName.version}; run musai init to install this build's`;
  }
  const made = opened.index.attestationsBySubject(id).filter(({ record: each }) => each.purpose === "made");
  for (const attestation of made) {
    const checked = await signatureCheck(opened, attestation);
    if (checked.good) {
      return `${attestation.record.principal} installed it, and held no install grant at the trust it signed under; ${installRemedy(opened.matrix)}`;
    }
  }
  const unsigned =
    made.length === 0
      ? "nobody here vouched for its install: it was written by no install of this workspace"
      : "its install carries no signature that verifies against a key this workspace lists";
  const signer = await signerFor(opened, { principalName: undefined }, undefined).catch(() => null);
  const rebuild = "musai lab module build <its source directory>";
  return signer !== null && may(opened.matrix, signer.principal, "install", ANY_SCOPE)
    ? `${unsigned}; if you trust its source, ${rebuild} installs it signed by this workspace's key ${signer.principal}`
    : `${unsigned}; ${installRemedy(opened.matrix)}, by ${rebuild}`;
}
