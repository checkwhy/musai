import { chmodSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const COMMITTED = fileURLToPath(new URL("conformance-keys/", import.meta.url));

/** The trust commit every attestation a generator mints names: one no repository holds. */
export const CONFORMANCE_TRUST = "c0".repeat(20);

/** The committed pair `name` copied into `dir` owner-only, since git keeps no file mode and
 * `ssh-keygen` refuses a key others may read; the same key every run, so its cases reproduce. */
export function committedKey(dir: string, name: string): string {
  const path = join(dir, name);
  copyFileSync(join(COMMITTED, name), path);
  copyFileSync(join(COMMITTED, `${name}.pub`), `${path}.pub`);
  chmodSync(path, 0o600);
  return path;
}
