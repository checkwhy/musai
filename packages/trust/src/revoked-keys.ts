import { isKeyPrincipal, REVOKED_KEYS_FILE, TrustFileError } from "@musai/records";

/** Parses the revoked-keys file, one key principal per line; an empty file revokes nothing. */
export function parseRevokedKeys(content: string): ReadonlySet<string> {
  const revoked = new Set<string>();
  for (const [index, rawLine] of content.split("\n").entries()) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    if (!isKeyPrincipal(line)) {
      throw TrustFileError.atLine(REVOKED_KEYS_FILE, index, "no key:SHA256:<fingerprint>", rawLine);
    }
    revoked.add(line);
  }
  return revoked;
}
