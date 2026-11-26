import { verifiedAttestationsFor, type Workspace } from "@musai/api-core";
import type { AttestationRecord, PrincipalClass, RecordId, ViaChannel } from "@musai/records";
import { shownPrincipal } from "@musai/trust";

/** Who stands behind a claim: a counting maker's or asserter's attestation, as a reader sees it. */
export interface Asserter {
  /** The key, with any alias the allowed signers give it beside it. */
  readonly principal: string;
  readonly principalClass: PrincipalClass;
  readonly via: ViaChannel;
  /** `<harness>:<id>` of the session the key acted for, by the harness's word. */
  readonly session?: string;
  readonly at: string;
}

export const ASSERTERS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["principal", "principalClass", "via", "at"],
    properties: {
      principal: { type: "string" },
      principalClass: { enum: ["person", "agent"] },
      via: { type: "string" },
      session: { type: "string" },
      at: { type: "string" },
    },
  },
} as const;

/** Every principal that made or asserts `claim` and signed it, earliest first. */
export async function assertersOf(opened: Workspace, claim: RecordId): Promise<Asserter[]> {
  const attestations = (await verifiedAttestationsFor(opened, claim)) as readonly AttestationRecord[];
  return [...attestations]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(({ principal, principalClass, via, session, at }) => ({
      principal: shownPrincipal(opened.allowedSigners, principal),
      principalClass,
      via,
      ...(session === undefined ? {} : { session: `${session.harness}:${session.id}` }),
      at,
    }));
}

/** Whether `asker` names one of the asserters: `session` for the caller's own session, else a
 * session as `<harness>:<id>`, a key, or an alias. */
export function assertedBy(
  asserters: readonly Asserter[],
  asker: string,
  own: { readonly session?: string } = {},
): boolean {
  const wanted = asker === "session" ? own.session : asker;
  if (wanted === undefined) {
    return false;
  }
  return asserters.some(
    ({ principal, session }) =>
      session === wanted ||
      principal === wanted ||
      principal.startsWith(`${wanted} (`) ||
      principal.endsWith(`(${wanted})`),
  );
}

/** One line naming who asserted a claim, for a person reading text. */
export function assertersLine(asserters: readonly Asserter[]): string | undefined {
  if (asserters.length === 0) {
    return undefined;
  }
  const shown = asserters.map(
    ({ principal, principalClass, session }) =>
      `${principalClass === "agent" ? "an agent" : "a person"} under ${principal}${session === undefined ? "" : ` in ${session}`}`,
  );
  return `asserted by ${shown.join("; ")}`;
}
