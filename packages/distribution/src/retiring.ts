import {
  actingPrincipal,
  NO_PRINCIPAL_REMEDY,
  OperationError,
  verifiedAttestationsFor,
  type Workspace,
} from "@musai/api-core";
import { ANY_SCOPE, type RecordId } from "@musai/records";
import { may } from "@musai/trust";

/** Refuses retiring a record another principal made or asserted unless the acting one holds
 * `set-aside`; a record no attestation names is no principal's, so retiring it asks no grant. */
export async function refuseRetiringAnothers(
  opened: Workspace,
  retired: readonly RecordId[],
  principalName: string | undefined,
): Promise<void> {
  const attested: { readonly id: RecordId; readonly principals: readonly string[] }[] = [];
  for (const id of retired) {
    const principals = (await verifiedAttestationsFor(opened, id)).map(({ principal }) => principal);
    if (principals.length > 0) {
      attested.push({ id, principals: [...new Set(principals)] });
    }
  }
  if (attested.length === 0) {
    return;
  }
  const actor = await actingPrincipal(opened, principalName, undefined);
  const anothers = attested.filter(({ principals }) => principals.some((principal) => principal !== actor));
  if (anothers.length === 0 || (actor !== undefined && may(opened.matrix, actor, "set-aside", ANY_SCOPE))) {
    return;
  }
  const named = anothers.map(({ id, principals }) => `${id} (${principals.join(", ")})`).join(", ");
  const lacking =
    actor === undefined
      ? `no principal was established to hold it: ${NO_PRINCIPAL_REMEDY}`
      : `the role matrix does not grant it to ${actor}`;
  throw new OperationError({
    reason: "not-authorised",
    about: [actor ?? anothers[0]!.id, "set-aside"],
    detail: `refusing to retire ${named}: retiring a record another principal made or asserted needs set-aside, and ${lacking}`,
  });
}
