import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ATTESTATION_PURPOSES, type AttestationPurpose, canonicalBytes, recordId, timestamp } from "@musai/records";
import { allowedSignersLine, generateTestKey, type TestKey, writeAllowedSigners } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { type Attestation, mintAttestation } from "../src/attestation.js";
import { SIGNATURE_NAMESPACE, type SignAttestationInput, signAttestation } from "../src/sign.js";
import { SigningKeyError } from "../src/signing-key.js";
import { type VerifyAttestationInput, verifyAttestation } from "../src/verify.js";

const TRUST = "a".repeat(40);

const ALICE = `key:SHA256:${"a".repeat(43)}`;
const BOB = `key:SHA256:${"b".repeat(43)}`;

describe("the attestation purposes", () => {
  test("ATTESTATION_PURPOSES names every purpose the kernel attests, in order", () => {
    expect([...ATTESTATION_PURPOSES]).toEqual(["made", "asserted", "disputed"]);
  });

  test("a purpose outside them is refused", () => {
    expect(() =>
      mintAttestation({
        subject: recordId({ example: "content" }),
        principal: ALICE,
        principalClass: "person",
        via: "signature",
        purpose: "witnessed" as AttestationPurpose,
        at: timestamp("2026-01-01T00:00:00.000Z"),
        trust: TRUST,
      }),
    ).toThrow(/not an attestation purpose/);
  });
});

describe("minting an attestation", () => {
  test("names a principal, a time, a purpose and the record it points at, with an id from the kernel canonicalizer", () => {
    const subject = recordId({ example: "content" });
    const attestation = mintAttestation({
      subject,
      principal: ALICE,
      principalClass: "person",
      via: "signature",
      purpose: "asserted",
      at: timestamp("2026-01-01T00:00:00.000Z"),
      trust: TRUST,
    });
    expect(attestation.record.subject).toBe(subject);
    expect(attestation.record.principal).toBe(ALICE);
    expect(attestation.record.purpose).toBe("asserted");
    expect(attestation.record.at).toBe("2026-01-01T00:00:00.000Z");
    expect(attestation.id).toBe(recordId(attestation.record));
  });

  test("names its principal by key, and refuses a pseudonym or a bare name, since only a key signs", () => {
    const by = (principal: string) =>
      mintAttestation({
        subject: recordId({ example: "content" }),
        principal,
        principalClass: "person",
        via: "tty",
        purpose: "made",
        at: timestamp("2026-01-01T00:00:00.000Z"),
        trust: TRUST,
      });
    expect(by(ALICE).record.principal).toBe(ALICE);
    expect(() => by(`pseudonym:key-1:${"3f".repeat(32)}`)).toThrow(/only a key signs/);
    expect(() => by("alice")).toThrow(/only a key signs/);
  });

  test("names the trust commit it was made under, and refuses one that is not git's lowercase hex", () => {
    const under = (trust: string) =>
      mintAttestation({
        subject: recordId({ example: "content" }),
        principal: ALICE,
        principalClass: "person",
        via: "tty",
        purpose: "made",
        at: timestamp("2026-01-01T00:00:00.000Z"),
        trust,
      });
    expect(under("e".repeat(64)).record.trust).toBe("e".repeat(64));
    for (const trust of ["E".repeat(40), "e".repeat(39), "main"]) {
      expect(() => under(trust), trust).toThrow(/not a trust branch commit/);
    }
  });

  test("two principals attesting identical content produce one record id and two attestation records", () => {
    const subject = recordId({ example: "shared content" });
    const at = timestamp("2026-01-01T00:00:00.000Z");
    const fromAlice = mintAttestation({
      subject,
      principal: ALICE,
      principalClass: "person",
      via: "signature",
      purpose: "asserted",
      at,
      trust: TRUST,
    });
    const fromBob = mintAttestation({
      subject,
      principal: BOB,
      principalClass: "person",
      via: "signature",
      purpose: "asserted",
      at,
      trust: TRUST,
    });
    expect(fromAlice.record.subject).toBe(subject);
    expect(fromBob.record.subject).toBe(subject);
    expect(fromAlice.id).not.toBe(fromBob.id);
  });
});

describe("the namespace is the kernel's own, never a call site's", () => {
  const attestation = mintAttestation({
    subject: recordId({ example: "content" }),
    principal: ALICE,
    principalClass: "person",
    via: "signature",
    purpose: "asserted",
    at: timestamp("2026-01-01T00:00:00.000Z"),
    trust: TRUST,
  });

  test("a signing invocation admits no namespace field", () => {
    const input: SignAttestationInput = {
      attestation,
      keyPath: "/tmp/key",
      // @ts-expect-error a namespace field here would mean the choice came back to the call site
      namespace: SIGNATURE_NAMESPACE,
    };
    expect(input.keyPath).toBe("/tmp/key");
  });

  test("a verification invocation admits no namespace field", () => {
    const input: VerifyAttestationInput = {
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature: "",
      allowedSignersPath: "/tmp/allowed_signers",
      // @ts-expect-error a namespace field here would mean the choice came back to the call site
      namespace: SIGNATURE_NAMESPACE,
    };
    expect(input.allowedSignersPath).toBe("/tmp/allowed_signers");
  });
});

describe("signing with a key that is not there", () => {
  test("a signing key path that is not a file is refused workspace-incomplete by its path, never as a missing tool", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-sign-missing-"));
    const attestation = mintAttestation({
      subject: recordId({ example: "signed by nothing" }),
      principal: ALICE,
      principalClass: "person",
      via: "signature",
      purpose: "asserted",
      at: timestamp("2026-01-01T00:00:00.000Z"),
      trust: TRUST,
    });
    try {
      for (const keyPath of [join(dir, "no-such-key"), dir]) {
        const signing = signAttestation({ attestation, keyPath });
        await expect(signing).rejects.toThrow(SigningKeyError);
        await expect(signAttestation({ attestation, keyPath })).rejects.toMatchObject({
          reason: "workspace-incomplete",
          detail: expect.stringContaining(keyPath),
        });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("no key material reaches a result or a message", () => {
  test("signing and verifying name no private key material, so a refusal can be pasted anywhere", async () => {
    const signSource = await readFile(new URL("../src/sign.ts", import.meta.url), "utf8");
    const verifySource = await readFile(new URL("../src/verify.ts", import.meta.url), "utf8");
    const forbidden = /PRIVATE KEY|passphrase|privateKeyPath/;
    for (const line of `${signSource}\n${verifySource}`.split("\n")) {
      const stripped = line.trim();
      if (stripped.startsWith("//") || stripped.startsWith("*") || stripped.startsWith("/*")) {
        continue;
      }
      expect(line).not.toMatch(forbidden);
    }
  });
});

describe("signing and verifying with the system OpenSSH binary", () => {
  let key: TestKey;
  let attestation: Attestation;
  let signature: string;

  beforeAll(async () => {
    key = await generateTestKey("alice@example.com");
    attestation = mintAttestation({
      subject: recordId({ example: "a case's evidence" }),
      principal: key.principal,
      principalClass: "person",
      via: "signature",
      purpose: "asserted",
      at: timestamp("2026-01-01T00:00:00.000Z"),
      trust: TRUST,
    });
    signature = await signAttestation({ attestation, keyPath: key.keyPath });
  });

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
  });

  test("a bare ssh-keygen -Y verify of a seal's listed ids, with no git configuration, reports a good signature", async () => {
    const allowedSignersPath = await writeAllowedSigners(key.dir, allowedSignersLine(key));
    const sigPath = join(key.dir, "raw-check.sig");
    const [, listed, ...signed] = signature.split("\n");
    expect(JSON.parse(listed as string)).toContain(attestation.id);
    await writeFile(sigPath, signed.join("\n"));

    const result = await execa(
      "ssh-keygen",
      ["-Y", "verify", "-f", allowedSignersPath, "-I", key.principal, "-n", SIGNATURE_NAMESPACE, "-s", sigPath],
      {
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
        extendEnv: false,
        input: listed as string,
        reject: false,
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Good");
  });

  test("a signature made under the pinned namespace over the same bytes verifies", async () => {
    const allowedSignersPath = await writeAllowedSigners(key.dir, allowedSignersLine(key));
    const result = await verifyAttestation({
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath,
    });
    expect(result.good).toBe(true);
    expect(result.principal).toBe(key.principal);
  });

  test("a signature made under a different namespace over the same bytes does not verify", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "musai-namespace-test-"));
    try {
      const messagePath = join(tmpDir, "attestation.json");
      await writeFile(messagePath, canonicalBytes(attestation.record));
      await execa("ssh-keygen", ["-Y", "sign", "-f", key.keyPath, "-n", "other-namespace", messagePath], {
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" },
        extendEnv: false,
      });
      const wrongNamespaceSignature = await readFile(`${messagePath}.sig`, "utf8");
      const allowedSignersPath = await writeAllowedSigners(tmpDir, allowedSignersLine(key));

      const result = await verifyAttestation({
        attestation,
        signedBytes: canonicalBytes(attestation.record),
        signature: wrongNamespaceSignature,
        allowedSignersPath,
      });
      expect(result.good).toBe(false);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  test("an attestation made while a key's window was open still verifies after the window has closed", async () => {
    // The window covers the claimed time (2026-01-01) and closes before now: a key rotated out.
    const allowedSignersPath = await writeAllowedSigners(
      key.dir,
      allowedSignersLine(key, 'valid-after="20250101000000",valid-before="20260201000000"'),
    );
    const result = await verifyAttestation({
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath,
    });
    expect(result.good).toBe(true);
  });

  test("an attestation claiming a time before the key's window opened fails verification naming the window check", async () => {
    const allowedSignersPath = await writeAllowedSigners(
      key.dir,
      allowedSignersLine(key, 'valid-after="20990101000000"'),
    );
    const result = await verifyAttestation({
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath,
    });
    expect(result.good).toBe(false);
    expect(result.failureReason).toBe("not-yet-valid");
  });

  test("an attestation claiming a time after the key's window closed fails verification naming the window check", async () => {
    const allowedSignersPath = await writeAllowedSigners(
      key.dir,
      allowedSignersLine(key, 'valid-before="20200101000000"'),
    );
    const result = await verifyAttestation({
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath,
    });
    expect(result.good).toBe(false);
    expect(result.failureReason).toBe("no-longer-valid");
  });

  test("tampered bytes fail verification as a signature-invalid result", async () => {
    const allowedSignersPath = await writeAllowedSigners(key.dir, allowedSignersLine(key));
    const tamperedAttestation: Attestation = {
      ...attestation,
      record: {
        ...attestation.record,
        principal: key.principal,
        subject: recordId({ different: "content" }),
      },
    };
    const result = await verifyAttestation({
      attestation: tamperedAttestation,
      signedBytes: canonicalBytes(tamperedAttestation.record),
      signature,
      allowedSignersPath,
    });
    expect(result.good).toBe(false);
    expect(result.failureReason).toBe("signature-invalid");
  });

  test("an allowed-signers file naming no key for the principal is a signature-invalid result", async () => {
    const result = await verifyAttestation({
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath: await writeAllowedSigners(key.dir, ""),
    });
    expect(result.good).toBe(false);
    expect(result.failureReason).toBe("signature-invalid");
  });

  test("a verification finding no allowed-signers file refuses rather than judge the signature", async () => {
    const input: VerifyAttestationInput = {
      attestation,
      signedBytes: canonicalBytes(attestation.record),
      signature,
      allowedSignersPath: join(key.dir, "no-such-allowed-signers"),
    };
    await expect(verifyAttestation(input)).rejects.toMatchObject({
      reason: "workspace-incomplete",
      about: [attestation.id],
    });
    const directory = join(key.dir, "allowed-signers-directory");
    await mkdir(directory, { recursive: true });
    await expect(verifyAttestation({ ...input, allowedSignersPath: directory })).rejects.toMatchObject({
      reason: "workspace-incomplete",
    });
  });

  describe("an ssh-keygen that cannot give a verdict", () => {
    let bin: string;

    beforeAll(async () => {
      bin = await mkdtemp(join(tmpdir(), "musai-verify-stub-"));
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    afterAll(async () => {
      await rm(bin, { recursive: true, force: true });
    });

    test.each([
      ["exits 0 printing no good signature", "exit 0"],
      [
        "exits 0 vouching for another namespace",
        // `$7` is the principal the kernel passes after `-I`, so only the namespace is wrong.
        'echo "Good \\"git\\" signature for $7 with ED25519 key SHA256:x"; exit 0',
      ],
      ["exits with its usage code", "exit 1"],
      ["exits as a fatal error does, printing no verdict", "echo 'out of memory' >&2; exit 255"],
      ["exits with a code ssh-keygen never gives a verdict under", "echo 'Could not verify signature.'; exit 2"],
      ["is ended by a signal", "kill -SEGV $$"],
      [
        "cannot read the signature it was handed",
        "echo \"Couldn't read signature file: I/O error\" >&2; echo 'Could not verify signature.'; exit 255",
      ],
    ])("refuses, never judging the signature, when ssh-keygen %s", async (_, body) => {
      await writeFile(join(bin, "ssh-keygen"), `#!/bin/sh\n${body}\n`);
      await chmod(join(bin, "ssh-keygen"), 0o755);
      const allowedSignersPath = await writeAllowedSigners(key.dir, allowedSignersLine(key));
      vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"] ?? ""}`);

      await expect(
        verifyAttestation({
          attestation,
          signedBytes: canonicalBytes(attestation.record),
          signature,
          allowedSignersPath,
        }),
      ).rejects.toMatchObject({ reason: "tool-unavailable", about: [attestation.id] });
    });
  });
});
