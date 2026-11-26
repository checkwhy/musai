import type { RecordId, Timestamp } from "@musai/records";
import { readTrustTip, type Store } from "@musai/store";
import { allowedSignersLine, generateTestKey, type TestKey } from "@musai/test-support";
import { mintAttestation, signAttestation } from "@musai/trust";

let installer: Promise<TestKey> | undefined;

/** One key a fixture names as the principal who installed its modules. */
export function installerKey(): Promise<TestKey> {
  installer ??= generateTestKey("fixture-installer");
  return installer;
}

/** What a fixture's trust adds so its installer may install: its signer and an owner's role. */
export async function installerLines(): Promise<{ readonly signers: string; readonly roles: string }> {
  const key = await installerKey();
  return { signers: allowedSignersLine(key), roles: `${key.principal} owner any\n` };
}

/** Every module record `store` holds vouched for by `by`, signed by its key, as `module build`
 * vouches for its own, so a trust naming that key an installer admits them. */
export async function vouchForModules(store: Store, by: TestKey, at: Timestamp): Promise<readonly RecordId[]> {
  const vouched: RecordId[] = [];
  for (const id of await store.list("module")) {
    const attestation = mintAttestation({
      subject: id,
      principal: by.principal,
      principalClass: "person",
      via: "tty",
      purpose: "made",
      at,
      trust: await readTrustTip({ gitDir: store.gitDir }),
    });
    const signature = await signAttestation({ attestation, keyPath: by.keyPath });
    const [put] = await store.putMany([{ kind: "attestation", value: attestation.record, signature }]);
    vouched.push(put!);
  }
  return vouched;
}
