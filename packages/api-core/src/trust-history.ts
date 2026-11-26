import { join } from "node:path";
import { hexOfRecordId, type RecordId, rawId } from "@musai/records";
import { scopeVerificationCachePath, type TrustBranch, type WorkspaceStore, writeWhole } from "@musai/store";
import {
  type AllowedSigner,
  AttestationVerificationCache,
  parseAllowedSigners,
  parseRevokedKeys,
  parseRoles,
  type RoleMatrix,
  roleMatrix,
} from "@musai/trust";

/** Who held which key and role at one trust commit, as a signature over it is judged. */
export interface TrustAt {
  readonly commit: string;
  readonly matrix: RoleMatrix;
  readonly allowedSigners: readonly AllowedSigner[];
  /** The allowed-signers file of that commit materialised, for `ssh-keygen` to read. */
  readonly allowedSignersPath: string;
  readonly attestationVerification: AttestationVerificationCache;
}

/** Named by its bytes and written whole, so a verifier reads neither another trust commit's
 * signers nor a file half written. */
async function materialisedSigners(localDir: string, bytes: Uint8Array, digest: RecordId): Promise<string> {
  const path = join(localDir, `allowed-signers-${hexOfRecordId(digest)}`);
  await writeWhole(path, bytes);
  return path;
}

async function trustOf(storage: WorkspaceStore, scope: string, trust: TrustBranch): Promise<TrustAt> {
  const allowedSigners = parseAllowedSigners(trust.allowedSigners);
  const bytes = new TextEncoder().encode(trust.allowedSigners);
  const digest = rawId(bytes);
  return {
    commit: trust.commit,
    matrix: roleMatrix(allowedSigners, parseRoles(trust.roles), trust.commit),
    allowedSigners,
    allowedSignersPath: await materialisedSigners(storage.localDir, bytes, digest),
    attestationVerification: await AttestationVerificationCache.open(
      scopeVerificationCachePath(storage.location, scope, digest),
      bytes,
      writeWhole,
    ),
  };
}

/** The trust branch an attestation is judged against: the commit it names where that is the tip
 * or an ancestor of it, else the tip, and the keys the tip revokes whatever commit is named. */
export class TrustHistory {
  readonly tip: TrustAt;
  readonly revoked: ReadonlySet<string>;
  private readonly storage: WorkspaceStore;
  private readonly scope: string;
  private readonly read = new Map<string, Promise<TrustAt | null>>();

  private constructor(storage: WorkspaceStore, scope: string, tip: TrustAt, revoked: ReadonlySet<string>) {
    this.storage = storage;
    this.scope = scope;
    this.tip = tip;
    this.revoked = revoked;
    this.read.set(tip.commit, Promise.resolve(tip));
  }

  static async open(storage: WorkspaceStore, scope: string, trust: TrustBranch): Promise<TrustHistory> {
    const tip = await trustOf(storage, scope, trust);
    return new TrustHistory(storage, scope, tip, parseRevokedKeys(trust.revokedKeys));
  }

  /** `null` for a commit held here off the branch, a trust history this one never took; the tip
   * judges a commit not held here, as a peer that has not fetched the sender's trust must. */
  at(commit: string): Promise<TrustAt | null> {
    let found = this.read.get(commit);
    if (found === undefined) {
      found = this.storage
        .trustAt(commit)
        .then((trust) =>
          trust === "off-branch" ? null : trust === null ? this.tip : trustOf(this.storage, this.scope, trust),
        );
      this.read.set(commit, found);
    }
    return found;
  }
}
