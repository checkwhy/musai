import { type Clock, isRelayedChannel, pseudonymFor, type ViaChannel } from "@musai/records";
import { workspaceKey } from "@musai/store";
import {
  type AllowedSigner,
  keyPrincipalAt,
  lineLackingKeyForm,
  principalsOf,
  type RoleMatrix,
  resolveSigningKey,
} from "@musai/trust";
import type { OperationContext } from "./context.js";
import { OperationError } from "./errors.js";
import type { Workspace } from "./workspace.js";
import { ownSigningKey } from "./workspace-signer.js";

/** What a principal is resolved from: files only, so a preview names who performing would. */
export interface PrincipalSources {
  readonly localDir: string;
  readonly allowedSigners: readonly AllowedSigner[];
  readonly now: Clock;
}

/** A key an attestation is signed with, and the principal it names. */
export interface Signer {
  readonly principal: string;
  readonly keyPath: string;
}

/** The person's key a call names or this machine is configured with, else the workspace's own. */
async function keyPathOf(
  sources: PrincipalSources,
  name: string | undefined,
  named: string | undefined,
): Promise<string | null> {
  const key = await resolveSigningKey({
    named,
    localDir: sources.localDir,
    principal: name,
    allowedSigners: sources.allowedSigners,
  });
  return key?.path ?? (await ownSigningKey(sources.localDir));
}

/** The key a call acts under, else the pseudonym `name` takes under the workspace key; undefined
 * where neither is there. */
export async function actingPrincipal(
  sources: PrincipalSources,
  name: string | undefined,
  named: string | undefined,
): Promise<string | undefined> {
  const path = await keyPathOf(sources, name, named);
  if (path !== null) {
    return principalOfKey(path, sources.allowedSigners);
  }
  if (name === undefined) {
    return undefined;
  }
  return pseudonymFor(await workspaceKey(sources.localDir, { now: sources.now }), name);
}

/** The key named, else for a relayed call the workspace's own, so what an agent relays is
 * recorded as an agent's, else the person's; refused before writing where no key is listed. */
export async function signerFor(
  view: Workspace,
  context: Pick<OperationContext, "principalName"> & { readonly via?: ViaChannel | undefined },
  named: string | undefined,
): Promise<Signer> {
  const relayed = named === undefined && context.via !== undefined && isRelayedChannel(context.via);
  const keyPath = relayed ? await ownSigningKey(view.localDir) : await keyPathOf(view, context.principalName, named);
  if (keyPath === null) {
    throw unlistedSigner(view, null);
  }
  const principal = await principalOfKey(keyPath, view.allowedSigners);
  if (!view.allowedSigners.some((signer) => principalsOf(signer).includes(principal))) {
    throw unlistedSigner(view, principal);
  }
  return { principal, keyPath };
}

/** The operation that mints this machine's key, which a refusal for want of one names next. */
export const WORKSPACE_INIT_OPERATION = "workspace.init";

/** Who holds `install` here and how this machine gains it, for a refusal to name the next act. */
export function installRemedy(matrix: RoleMatrix): string {
  const holders = [
    ...new Set(matrix.entries.filter((entry) => entry.actions.has("install")).map(({ principal }) => principal)),
  ];
  const named = holders.length === 0 ? "no principal holds install here" : `install is held by ${holders.join(", ")}`;
  return `${named}: one of them installs it with --key naming their private key, or grants this machine's key owner in roles on main`;
}

function unlistedSigner(view: Workspace, principal: string | null): OperationError {
  if (principal === null) {
    return new OperationError({
      reason: "not-authorised",
      about: [view.localDir],
      detail: `this machine holds no signing key for this workspace: run \`musai init\` (the init tool) first, which mints one in ${view.localDir}/signing and lists it where the trust names no other signer; or name a listed private key with --key`,
      next: [{ operation: WORKSPACE_INIT_OPERATION, input: {} }],
    });
  }
  return new OperationError({
    reason: "not-authorised",
    about: [principal],
    detail: `the trust branch does not list ${principal}, the key this call signs with, so nothing it attests would count; name a listed private key with --key, or have an owner add this machine's key to allowed-signers and roles on main (${installRemedy(view.matrix)})`,
  });
}

/** Whoever acts here as `actingPrincipal` names them, else the pseudonym of no name at all under
 * the workspace key, which every workspace holds; a record that must name an actor names this. */
export async function actorOf(sources: PrincipalSources, name: string | undefined): Promise<string> {
  try {
    const acting = await actingPrincipal(sources, name, undefined);
    if (acting !== undefined) {
      return acting;
    }
  } catch {
    // A key that cannot name itself still leaves the workspace's own pseudonym to record under.
  }
  return pseudonymFor(await workspaceKey(sources.localDir, { now: sources.now }), "");
}

/** A trust file binding the key under a name alone is never rewritten from here. */
async function principalOfKey(keyPath: string, signers: readonly AllowedSigner[]): Promise<string> {
  const principal = await keyPrincipalAt(keyPath);
  if (principal === null) {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [keyPath],
      detail: `the signing key ${keyPath} has no public half ssh-keygen reads at ${keyPath}.pub, which names the key a record attests under`,
    });
  }
  const lacking = lineLackingKeyForm(signers, principal);
  if (lacking !== null) {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [principal],
      detail: `allowed-signers binds the signing key ${principal} under a name alone, and a record names the key itself: replace its line on main with\n${lacking}`,
    });
  }
  return principal;
}

export const NO_PRINCIPAL_REMEDY =
  "register a signing key with `musai init --key <private key>`, or set MUSAI_PRINCIPAL to a name to act under as a pseudonym";
