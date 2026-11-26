import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ANY_SCOPE, type AttestationRecord } from "@musai/records";
import { LOCAL_DIR, MUSAI_DIR } from "@musai/store";
import { allowedSignersLine, generateTestKey, writeTrustFile } from "@musai/test-support";
import { keyPrincipalAt, may } from "@musai/trust";
import { describe, expect, test } from "vitest";
import { runHandler } from "../src/handler.js";
import { openWorkspace } from "../src/open-workspace.js";
import { fixtureAttested, fixtureWorkspace, refusalOf } from "./fixture-distribution.js";

const attestationOf = (minted: readonly { kind: string; record: unknown }[]): AttestationRecord =>
  minted.find((item) => item.kind === "attestation")!.record as AttestationRecord;

describe("the principal a call acts as is the key it signs with", () => {
  test("a configured key is the principal the authority check grants and the attestation names", async () => {
    const key = await generateTestKey("ruler");
    const workspace = await fixtureWorkspace({
      roles: `${key.principal} delegate any\n`,
      allowedSigners: allowedSignersLine(key),
      signingKey: key.keyPath,
    });

    const made = await runHandler(
      fixtureAttested,
      { label: "by the ruler's key" },
      workspace.context({ via: "tty", principalName: "someone-else" }),
    );

    expect(attestationOf(made.minted).principal).toBe(key.principal);
  });

  test("a key named at the invocation outranks the configured one", async () => {
    const configured = await generateTestKey("configured");
    const named = await generateTestKey("named");
    const workspace = await fixtureWorkspace({
      roles: `${configured.principal} delegate any\n${named.principal} delegate any\n`,
      allowedSigners: allowedSignersLine(configured) + allowedSignersLine(named),
      signingKey: configured.keyPath,
    });

    const made = await runHandler(
      fixtureAttested,
      { label: "by the named key", key: named.keyPath },
      workspace.context({ via: "tty" }),
    );

    expect(attestationOf(made.minted).principal).toBe(named.principal);
  });

  test("a preview names the principal performing writes, reading the public half alone", async () => {
    const key = await generateTestKey("ruler");
    const workspace = await fixtureWorkspace({
      roles: `${key.principal} delegate any\n`,
      allowedSigners: allowedSignersLine(key),
      signingKey: key.keyPath,
    });
    const aside = `${key.keyPath}.aside`;
    await rename(key.keyPath, aside);

    const previewed = await runHandler(
      fixtureAttested,
      { label: "previewed" },
      workspace.context({ via: "tty", mode: "plan" }),
    );
    await rename(aside, key.keyPath);
    const performed = await runHandler(fixtureAttested, { label: "previewed" }, workspace.context({ via: "tty" }));

    expect(attestationOf(previewed.minted)).toEqual(attestationOf(performed.minted));
    expect(attestationOf(previewed.minted).principal).toBe(key.principal);
  });

  test("with no key configured, a named call attests as the workspace's own key, never as its name's pseudonym", async () => {
    const workspace = await fixtureWorkspace();

    const made = await runHandler(
      fixtureAttested,
      { label: "by a name" },
      workspace.context({ via: "tty", principalName: "florin" }),
    );

    expect(attestationOf(made.minted).principal).toBe(workspace.key.principal);
  });

  test("with neither a key nor a name, a call attests as the workspace's own key, which its trust lists as owner", async () => {
    const workspace = await fixtureWorkspace();
    const localDir = join(workspace.dir, MUSAI_DIR, LOCAL_DIR);

    const first = await runHandler(fixtureAttested, { label: "by nobody" }, workspace.context({ via: "tty" }));
    const second = await runHandler(fixtureAttested, { label: "by nobody again" }, workspace.context({ via: "tty" }));

    const principal = attestationOf(first.minted).principal;
    expect(principal).toBe(await keyPrincipalAt(join(localDir, "signing", "key")));
    expect(attestationOf(second.minted).principal).toBe(principal);
    using opened = await openWorkspace(workspace.context());
    expect(opened.allowedSigners.flatMap((signer) => signer.principals.split(","))).toEqual([principal]);
    expect(may(opened.matrix, principal, "set-aside", ANY_SCOPE)).toBe(true);
  });

  test("a call relayed through a process attests as the workspace's own key, never as the person's key configured here", async () => {
    const person = await generateTestKey("person");
    const workspace = await fixtureWorkspace({ signingKey: person.keyPath });
    const gitDir = join(workspace.dir, MUSAI_DIR);
    await writeTrustFile({ gitDir }, "allowed-signers", allowedSignersLine(workspace.key) + allowedSignersLine(person));
    await writeTrustFile({ gitDir }, "roles", `${workspace.key.principal} owner any\n${person.principal} owner any\n`);

    const made = await runHandler(
      fixtureAttested,
      { label: "relayed" },
      workspace.context({ via: "process", principalName: "agent" }),
    );

    const attestation = attestationOf(made.minted);
    expect(attestation.principal).toBe(workspace.key.principal);
    expect(attestation.principalClass).toBe("agent");
  });

  test("a call on a machine holding no signing key is refused with musai init as its way out and its next call", async () => {
    const workspace = await fixtureWorkspace();
    await rm(join(workspace.dir, MUSAI_DIR, LOCAL_DIR, "signing"), { recursive: true });
    const before = await workspace.head();

    const refusal = await refusalOf(() =>
      runHandler(fixtureAttested, { label: "keyless" }, workspace.context({ via: "process" })),
    );

    expect(refusal.reason).toBe("not-authorised");
    expect(refusal.message).toContain("run `musai init`");
    expect(refusal.next).toEqual([{ operation: "workspace.init", input: {} }]);
    expect(await workspace.head()).toBe(before);
  });

  test("a trust branch naming other signers is never extended with the workspace's own key", async () => {
    const other = await generateTestKey("other");
    const workspace = await fixtureWorkspace({
      roles: `${other.principal} owner any\n`,
      allowedSigners: allowedSignersLine(other),
    });
    const before = await workspace.head();

    const refusal = await refusalOf(() =>
      runHandler(fixtureAttested, { label: "by nobody" }, workspace.context({ via: "tty" })),
    );

    expect(refusal.reason).toBe("not-authorised");
    expect(refusal.message).toContain("--key");
    expect(await workspace.head()).toBe(before);
    using opened = await openWorkspace(workspace.context());
    expect(opened.allowedSigners.map((signer) => signer.key)).toEqual([other.pubKeyLine.split(" ")[1]]);
  });

  test("a key registered under a name alone is refused with the line that names it, and no file is rewritten", async () => {
    const key = await generateTestKey("florin");
    const registered = `florin namespaces="musai" ${key.pubKeyLine}\n`;
    const workspace = await fixtureWorkspace({ allowedSigners: registered, signingKey: key.keyPath });
    const before = await workspace.head();

    const refusal = await refusalOf(() =>
      runHandler(fixtureAttested, { label: "by an old line" }, workspace.context({ via: "tty" })),
    );

    expect(refusal.reason).toBe("workspace-incomplete");
    expect(refusal.message).toContain(`florin,${key.principal} namespaces="musai" ${key.pubKeyLine}`);
    expect(await workspace.head()).toBe(before);
    using opened = await openWorkspace(workspace.context());
    expect(opened.allowedSigners.map((signer) => signer.principals)).toEqual(["florin"]);
  });
});
