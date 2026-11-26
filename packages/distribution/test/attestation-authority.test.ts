import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler, workspaceSignerTrust } from "@musai/api-core";
import {
  type AdoptionRecord,
  type AttestationPurpose,
  CURRENT_SCHEMA_VERSIONS,
  type RecordId,
  type RulingRecord,
  type Subject,
  timestamp,
} from "@musai/records";
import { readTrustTip, Store } from "@musai/store";
import { allowedSignersLine, fixedClock, generateTestKey, type TestKey, writeTrustFile } from "@musai/test-support";
import { type MintAttestationInput, mintAttestation, signAttestation } from "@musai/trust";
import { execa } from "execa";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { standingAdoptions } from "../src/adoptions.js";
import { MUSAI_CORE } from "../src/core.js";
import { claimStatus } from "../src/ops/claim.js";
import { rulingMake } from "../src/ops/ruling.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { checkedClaim } from "./checked-claim.js";

const now = fixedClock(timestamp("2026-09-29T00:00:00.000Z"));
const AT = timestamp("2026-09-29T00:00:00.000Z");

let person: TestKey;
let former: TestKey;
let stranger: TestKey;

beforeAll(async () => {
  [person, former, stranger] = await Promise.all(["person", "former", "stranger"].map((name) => generateTestKey(name)));
}, 60_000);

afterAll(async () => {
  for (const key of [person, former, stranger]) {
    await rm(key.dir, { recursive: true, force: true });
  }
});

let workspace: string;
let context: OperationContext;
let gitDir: string;
let ownLine: string;
let own: string;

/** A forgery of the kinds every authority-conferring attestation must refuse at the default
 * configuration: each names a principal holding the role, or one that held it. */
type Forgery =
  | "unsigned"
  | "unlisted key"
  | "the signature of another purpose"
  | "removed role"
  | "a trust commit off the trust branch";

const FORGERIES: readonly Forgery[] = [
  "unsigned",
  "unlisted key",
  "the signature of another purpose",
  "removed role",
  "a trust commit off the trust branch",
];

const COMMITTER = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

/** A commit holding the trust branch's own files that is neither its tip nor below it. */
async function offBranchCommit(): Promise<string> {
  const tip = await readTrustTip({ gitDir });
  const made = await execa("git", ["--git-dir", gitDir, "commit-tree", `${tip}^{tree}`, "-m", "off the branch"], {
    env: COMMITTER,
  });
  return made.stdout.trim();
}

function store(): Store {
  return new Store({ ctx: { gitDir }, scope: "default", now });
}

/** A signed attestation `by` made, over `subject`, for borrowing its signature. */
async function signedBy(by: TestKey, input: Omit<MintAttestationInput, "trust" | "principal">): Promise<string> {
  const attestation = mintAttestation({ ...input, principal: by.principal, trust: await readTrustTip({ gitDir }) });
  return signAttestation({ attestation, keyPath: by.keyPath });
}

/** Lands an attestation over `subject` as `forgery` makes it, every one naming an owner. */
async function forge(
  forgery: Forgery,
  subject: RecordId,
  purpose: AttestationPurpose,
  extra: Partial<MintAttestationInput> = {},
): Promise<void> {
  if (forgery === "removed role") {
    await writeTrustFile(
      { gitDir },
      "allowed-signers",
      `${ownLine}${allowedSignersLine(person)}${allowedSignersLine(former)}`,
    );
    await writeTrustFile({ gitDir }, "roles", `${own} owner any\n${person.principal} owner any\n`);
  }
  const by = forgery === "unlisted key" ? stranger : forgery === "removed role" ? former : person;
  const input = {
    subject,
    principal: by.principal,
    principalClass: "person",
    via: "tty",
    purpose,
    at: AT,
    trust: forgery === "a trust commit off the trust branch" ? await offBranchCommit() : await readTrustTip({ gitDir }),
    ...extra,
  } as MintAttestationInput;
  const attestation = mintAttestation(input);
  const signature =
    forgery === "unsigned"
      ? undefined
      : forgery === "the signature of another purpose"
        ? await signedBy(person, {
            subject: own as RecordId,
            principalClass: "person",
            via: "tty",
            purpose: "asserted",
            at: AT,
          })
        : await signAttestation({ attestation, keyPath: by.keyPath });
  await store().putMany([
    { kind: "attestation", value: attestation.record, ...(signature === undefined ? {} : { signature }) },
  ]);
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "musai-attestation-authority-"));
  context = { core: MUSAI_CORE, workspace, scope: "default", now, via: "tty", principalName: "person" };
  const made = await runHandler(workspaceInit, { workspace, key: person.keyPath }, context);
  gitDir = made.gitDir;
  own = made.own.principal;
  ownLine = (await workspaceSignerTrust(join(gitDir, "local")))!["allowed-signers"];
  await writeTrustFile(
    { gitDir },
    "allowed-signers",
    `${ownLine}${allowedSignersLine(person)}${allowedSignersLine(former)}`,
  );
  await writeTrustFile(
    { gitDir },
    "roles",
    `${own} owner any\n${person.principal} owner any\n${former.principal} owner any\n`,
  );
}, 60_000);

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

async function heldClaim(): Promise<RecordId> {
  return checkedClaim(context, "the held claim holds");
}

describe("an attestation conferring authority counts only on a signature its trust commit lists", () => {
  test.each(FORGERIES)(
    "a ruling vouched for by %s decides nothing",
    async (forgery) => {
      const claim = await heldClaim();
      const planned = await runHandler(
        rulingMake,
        { claim, verdict: "fails", reason: "a forged word" },
        { ...context, mode: "plan" },
      );
      const ruling = planned.minted.find((item) => item.kind === "ruling")!.record as RulingRecord;
      const [id] = await store().putMany([{ kind: "ruling", value: ruling }]);
      await forge(forgery, id!, "made");
      const after = await runHandler(claimStatus, { claim }, context);
      // An unvouched ruling leaves the run-held claim open rather than deciding it either way.
      expect(after).toMatchObject({ label: "open", reason: "contested-authority" });
    },
    120_000,
  );

  test("the person's own signed ruling decides, so the harness sees a ruling count", async () => {
    const claim = await heldClaim();
    await runHandler(
      rulingMake,
      { claim, verdict: "fails", reason: "the person's word", key: person.keyPath },
      context,
    );
    expect((await runHandler(claimStatus, { claim }, context)).label).toBe("fails");
  }, 120_000);

  test("a signed ruling naming a trust commit this repository does not hold is judged at the tip", async () => {
    const claim = await heldClaim();
    const planned = await runHandler(
      rulingMake,
      { claim, verdict: "fails", reason: "a peer's word" },
      { ...context, mode: "plan" },
    );
    const ruling = planned.minted.find((item) => item.kind === "ruling")!.record as RulingRecord;
    const [id] = await store().putMany([{ kind: "ruling", value: ruling }]);
    const attestation = mintAttestation({
      subject: id!,
      principal: person.principal,
      principalClass: "person",
      via: "tty",
      purpose: "made",
      at: AT,
      trust: "f".repeat(40),
    });
    const signature = await signAttestation({ attestation, keyPath: person.keyPath });
    await store().putMany([{ kind: "attestation", value: attestation.record, signature }]);

    expect((await runHandler(claimStatus, { claim }, context)).label).toBe("fails");
  }, 120_000);

  test.each(FORGERIES)(
    "an adoption vouched for by %s is not counted",
    async (forgery) => {
      const claim = await heldClaim();
      const adoption: AdoptionRecord = {
        kind: "adoption",
        schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
        claims: [{ claim, subjects: ['musai.core/subtree({"path":"src"})#git-tree' as Subject], trace: claim }],
        supersedes: [],
      };
      const [id] = await store().putMany([{ kind: "adoption", value: adoption }]);
      await forge(forgery, id!, "made");
      using opened = await openWorkspace(context);
      expect((await standingAdoptions(opened)).live.map((each) => each.id)).not.toContain(id);
    },
    120_000,
  );
});
