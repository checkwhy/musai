import { type OperationDescriptor, openWorkspace, signatureCheck, type Workspace } from "@musai/api-core";
import type { IndexedAttestation } from "@musai/fold";
import { versionString } from "@musai/records";
import { heldMatch, idPrefixOf } from "../claim-ref.js";

export interface AttestationShowInput {
  readonly id: string;
}

export interface AttestationShowOutput {
  readonly id: string;
  readonly schemaVersion: number;
  readonly purpose: string;
  readonly subject: string;
  readonly principal: string | null;
  readonly via: string | null;
  readonly at: string | null;
  readonly supersedes: readonly string[];
  readonly verified: boolean;
  /** Why the signature does not verify; `null` where it does. */
  readonly failure: string | null;
}

function foundAttestation(opened: Workspace, named: string): IndexedAttestation {
  const hex = idPrefixOf(named, "attestation");
  return heldMatch(opened.index, named, hex, opened.index.attestationsWithHexPrefix(hex), "attestation");
}

async function verdictOf(
  opened: Workspace,
  { id, record }: IndexedAttestation,
): Promise<Pick<AttestationShowOutput, "verified" | "failure">> {
  if (record.principal === null || record.at === null || record.trust === null) {
    return {
      verified: false,
      failure: "it names no principal, time or trust commit a signature could be checked against",
    };
  }
  const check = await signatureCheck(opened, {
    id,
    record: { principal: record.principal, at: record.at, trust: record.trust },
  });
  return check.good ? { verified: true, failure: null } : { verified: false, failure: check.failure ?? "no signature" };
}

function renderAttestationText(output: AttestationShowOutput): string {
  const rows: [string, string][] = [
    ["purpose", output.purpose],
    ["subject", output.subject],
    ["signer", `${output.principal ?? "none named"}, via ${output.via ?? "none named"}, at ${output.at ?? "no time"}`],
    ["supersedes", output.supersedes.length === 0 ? "nothing" : output.supersedes.join(", ")],
    ["signature", output.verified ? "verifies" : `does not verify: ${output.failure}`],
  ];
  return [output.id, ...rows.map(([label, value]) => `${label.padEnd(11)}${value}`)].join("\n");
}

const NULLABLE_STRING = { type: ["string", "null"] } as const;

/** `attestation.show@1`: one attestation by id or prefix, and whether its signature verifies. */
export const attestationShow: OperationDescriptor<AttestationShowInput, AttestationShowOutput> = {
  id: "attestation.show",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      id: { type: "string", description: "the attestation's record id, or eight or more of its hex digits" },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: [
      "id",
      "schemaVersion",
      "purpose",
      "subject",
      "principal",
      "via",
      "at",
      "supersedes",
      "verified",
      "failure",
    ],
    properties: {
      id: { type: "string" },
      schemaVersion: { type: "integer" },
      purpose: { type: "string" },
      subject: { type: "string" },
      principal: NULLABLE_STRING,
      via: NULLABLE_STRING,
      at: NULLABLE_STRING,
      supersedes: { type: "array", items: { type: "string" } },
      verified: { type: "boolean" },
      failure: NULLABLE_STRING,
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "no-such-record"],
  documentation:
    "Shows one attestation by its id or a prefix of it: what it attests, its signer, what it supersedes and whether its signature verifies.",
  cli: {
    verb: "show",
    group: "attestation",
    positional: ["id"],
    flags: [],
    describe: "show one attestation, its signer and what it supersedes, and whether it verifies",
  },
  renderText: renderAttestationText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const found = foundAttestation(opened, input.id);
    const { id, record } = found;
    return {
      id,
      schemaVersion: record.schemaVersion,
      purpose: record.purpose,
      subject: record.subject,
      principal: record.principal,
      via: record.via,
      at: record.at,
      supersedes: [...record.supersedes],
      ...(await verdictOf(opened, found)),
    };
  },
};
