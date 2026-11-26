import { ownSigningKey, type Workspace, workspaceSignerTrust } from "@musai/api-core";
import { KEY_PRINCIPAL_PREFIX, type Scope } from "@musai/records";
import {
  AGENT_ANSWER_TIMEOUT_MS,
  aliasOf,
  keyCustody,
  keyPrincipalAt,
  parseRoles,
  principalsOf,
  readSignerConfig,
} from "@musai/trust";

function scopeWords(scope: Scope): string {
  return scope.kind === "any" ? "any" : scope.kind === "point" ? String(scope.value) : JSON.stringify(scope);
}

/** Each key the trust lists, by the name a person reads, with the roles granted it. */
async function listedKeys(opened: Workspace, own: string | null): Promise<string> {
  const grants = parseRoles((await opened.storage.trust()).roles);
  const keys = [
    ...new Set(
      opened.allowedSigners.flatMap((signer) =>
        principalsOf(signer).filter((principal) => principal.startsWith(KEY_PRINCIPAL_PREFIX)),
      ),
    ),
  ];
  const described = keys.map((principal) => {
    const alias = aliasOf(opened.allowedSigners, principal);
    const who =
      principal === own
        ? `the workspace's own key ${principal}`
        : alias === undefined
          ? principal
          : `${alias} (${principal})`;
    const roles = grants
      .filter((grant) => grant.principal === principal || grant.principal === alias)
      .map((grant) => `${grant.role} ${scopeWords(grant.scope)}`);
    return `${who} as ${roles.length === 0 ? "no role" : roles.join(", ")}`;
  });
  const revoked = opened.history.revoked.size;
  const revoking = revoked === 0 ? "" : `, and revokes ${revoked} key${revoked === 1 ? "" : "s"}`;
  return keys.length === 0
    ? `The trust branch lists no key${revoking}.`
    : `The trust branch lists ${described.join("; ")}${revoking}.`;
}

/** What a record called a person's rests on here: which key signs it, and who can reach it. */
async function custody(opened: Workspace, own: string | null): Promise<string> {
  const ownKey =
    (await ownSigningKey(opened.localDir)) === null
      ? "this machine holds no key of the workspace's own, so `init` should be run"
      : "the workspace's own key is a file any process running here as you can sign with, an agent's included";
  const { keyPath } = await readSignerConfig(opened.localDir);
  const configured = keyPath === undefined ? null : await keyPrincipalAt(keyPath);
  if (keyPath === undefined || configured === null || configured === own) {
    const others = opened.allowedSigners.some((signer) =>
      principalsOf(signer).some((principal) => principal.startsWith(KEY_PRINCIPAL_PREFIX) && principal !== own),
    );
    return `${capitalised(ownKey)}; ${
      others
        ? "no person's key is configured to sign here, so what this machine signs, it signs as the workspace's key"
        : "no person's key is registered, so every record here is signed by the workspace's key, and `init --key` registers one"
    }.`;
  }
  const who = aliasOf(opened.allowedSigners, configured) ?? configured;
  const held = await keyCustody(keyPath);
  const signs =
    held === "agent-beside-file"
      ? "; ssh-agent signs for it, yet the file stays readable"
      : held === "file-agent-silent"
        ? `; the ssh-agent at SSH_AUTH_SOCK did not answer within ${AGENT_ANSWER_TIMEOUT_MS / 1000} s, so the file signs`
        : "";
  const person =
    held === "agent-alone"
      ? `${who}'s key is held by ssh-agent alone, its private half no file here, so a record called ${who}'s means what that agent's confirmation, or the hardware holding the key, makes it mean`
      : `${who}'s key is a file at ${keyPath}, which an agent here can sign with too${signs}, so a record called ${who}'s is a label on this machine until the key is held where an agent cannot read it (ssh-agent asking for confirmation, or a hardware key)`;
  return `${capitalised(ownKey)}; ${person}.`;
}

function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** What the workspace's trust amounts to, in two sentences: who is listed with what roles, and who
 * can reach the keys that sign. */
export async function trustSummary(opened: Workspace): Promise<string> {
  const own = (await workspaceSignerTrust(opened.localDir))?.principal ?? null;
  return [await listedKeys(opened, own), await custody(opened, own)].join(" ");
}
