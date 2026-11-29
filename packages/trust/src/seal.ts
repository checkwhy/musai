import { canonicalBytes, type RecordId } from "@musai/records";

/** The first line of a seal: what a reader of the sidecar is holding, and its form's version. */
const SEAL_HEADER = "musai seal 1";

/** The bytes a seal signs: the canonical JSON of the attestation ids it covers, sorted. */
export function sealMessage(ids: readonly RecordId[]): Uint8Array {
  return canonicalBytes([...new Set(ids)].sort());
}

/** A seal's text: the header, the signed message on one line, then the SSH signature over it, so a
 * stranger cuts the second line to a file and runs `ssh-keygen -Y verify` on it. */
export function sealText(ids: readonly RecordId[], signature: string): string {
  return `${SEAL_HEADER}\n${new TextDecoder().decode(sealMessage(ids))}\n${signature}`;
}

export interface Seal {
  readonly ids: readonly RecordId[];
  readonly message: Uint8Array;
  readonly signature: string;
}

/** The seal a sidecar holds, or null for a sidecar that is a bare signature. */
export function sealOf(sidecar: string): Seal | null {
  const [header, listed, ...rest] = sidecar.split("\n");
  if (header !== SEAL_HEADER || listed === undefined) {
    return null;
  }
  return { ids: listedIds(listed), message: new TextEncoder().encode(listed), signature: rest.join("\n") };
}

/** The ids a seal's message lists; a message that lists none in that form covers nothing. */
function listedIds(listed: string): RecordId[] {
  try {
    const parsed: unknown = JSON.parse(listed);
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? (parsed as RecordId[]) : [];
  } catch {
    return [];
  }
}
