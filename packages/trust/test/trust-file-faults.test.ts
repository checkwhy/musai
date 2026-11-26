import { rm } from "node:fs/promises";
import { TrustFileError } from "@musai/records";
import { readTrustBranch } from "@musai/store";
import { type FixtureRepo, generateTestKey, makeFixtureRepo, writeTrustFile } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { parseAllowedSigners } from "../src/allowed-signers.js";
import { parseRevokedKeys } from "../src/revoked-keys.js";
import { parseRoles } from "../src/roles.js";
import { trustFileFaults } from "../src/trust-file-faults.js";

function refusalOf(read: () => unknown): unknown {
  try {
    read();
  } catch (error) {
    return error;
  }
  throw new Error("the read did not refuse");
}

describe("a trust file no reader takes is a workspace to fix, named where it is and how to clear it", () => {
  let repo: FixtureRepo | undefined;

  afterEach(async () => {
    await repo?.cleanup();
    repo = undefined;
  });

  test("an allowed-signers line OpenSSH would not read names its line and the fix on the trust branch", () => {
    const refusal = refusalOf(() => parseAllowedSigners("# the team\nalice ssh-ed25519\n"));

    expect(refusal).toBeInstanceOf(TrustFileError);
    expect(refusal).toMatchObject({ reason: "workspace-incomplete", file: "allowed-signers", line: 2 });
    expect((refusal as Error).message).toContain("fix or remove line 2 of allowed-signers on the trust branch");
  });

  test("a roles line that grants no shipped role names its line and the fix", () => {
    const refusal = refusalOf(() => parseRoles("alice owner any\nbob overlord any\n"));

    expect(refusal).toMatchObject({ reason: "workspace-incomplete", file: "roles", line: 2 });
    expect((refusal as Error).message).toContain("bob overlord any");
    expect((refusal as Error).message).toContain("fix or remove line 2 of roles on the trust branch");
  });

  test("a revoked-keys line naming no key names its line and the fix, and an empty file revokes nothing", () => {
    const refusal = refusalOf(() => parseRevokedKeys(`# retired\nkey:SHA256:${"k".repeat(43)}\nalice\n`));

    expect(refusal).toBeInstanceOf(TrustFileError);
    expect(refusal).toMatchObject({ reason: "workspace-incomplete", file: "revoked-keys", line: 3 });
    expect((refusal as Error).message).toContain("fix or remove line 3 of revoked-keys on the trust branch");
    expect(parseRevokedKeys("")).toEqual(new Set());
  });

  test("a configuration that is no JSON names the file and the fix", async () => {
    repo = await makeFixtureRepo("trust-file-json");
    await writeTrustFile(repo.ctx, "config.json", "not json\n");

    const refusal = await readTrustBranch(repo.ctx).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(TrustFileError);
    expect((refusal as Error).message).toContain("fix config.json on the trust branch");
  });

  test("every line no reader takes is listed, across the trust files, each by its own number", async () => {
    const key = await generateTestKey("alice");
    try {
      const faults = trustFileFaults({
        allowedSigners: `alice ssh-ed25519\n${key.principal} ${key.pubKeyLine}\nbob ssh-foo AAAA\n`,
        roles: "alice owner\n",
        revokedKeys: "",
      });

      expect(
        faults.map((fault) => (fault instanceof TrustFileError ? [fault.file, fault.line] : fault.reason)),
      ).toEqual([
        ["allowed-signers", 1],
        ["allowed-signers", 3],
        ["roles", 1],
      ]);
    } finally {
      await rm(key.dir, { recursive: true, force: true });
    }
  });

  test("a trust branch whose every line is read lists none", () => {
    expect(trustFileFaults({ allowedSigners: "", roles: "# none yet\n", revokedKeys: "" })).toEqual([]);
  });
});
