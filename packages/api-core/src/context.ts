import type { EnvelopeError, EventPayload, HostFactory } from "@musai/modules";
import {
  type AttestingSession,
  type Clock,
  type CoreDeclaration,
  type Timestamp,
  timestamp,
  timestampFrom,
  type ViaChannel,
} from "@musai/records";
import type { StoreBackend } from "@musai/store";
import { OperationError } from "./errors.js";

/** A file a fold found under `records/` and left out of the index. */
export interface WorkspaceRefusal {
  readonly id: string | null;
  readonly commit: string;
  readonly path: string;
  readonly reason: string;
}

/** What a write that landed does not carry back: a subscription's error answer, or a need of its
 * run the kernel refused. */
export interface SubscriptionTrace {
  readonly subscription: string;
  readonly version: string;
  readonly event: EventPayload;
  readonly error: EnvelopeError;
}

/** `plan` returns what an operation would mint without writing anything. */
export const MODES = ["perform", "plan"] as const;

export type Mode = (typeof MODES)[number];

export interface OperationContext {
  readonly workspace: string;
  /** Set by the surface where `--workspace` or `MUSAI_WORKSPACE` named the workspace. */
  readonly workspaceNamedBy?: "--workspace" | "MUSAI_WORKSPACE";
  /** The directory the caller stands in, set by the surface, whose repository is the working tree
   * a run stands on; absent, the workspace's. */
  readonly checkout?: string;
  readonly scope: string;
  /** The distribution's store, set by the surface; absent, git's. */
  readonly store?: StoreBackend;
  readonly expectHead?: string;
  readonly mode?: Mode;
  /** Handed identically to a plan and the perform that follows it, so both mint the same id. */
  readonly now: Clock;
  /** Set by the surface, never the caller; an attestation takes its channel from it alone. */
  readonly via?: ViaChannel;
  /** The name the surface was launched under; a key the call signs with outranks it, and a record
   * carries it only as a pseudonym. */
  readonly principalName?: string;
  /** Set by the surface from what its harness says of itself; an attestation names it, deciding
   * nothing. */
  readonly session?: AttestingSession;
  /** Set by a call that asks for it, outranking the workspace's `trace`: a plan's made and
   * asserted attestations name the session only where one of the two is on. */
  readonly trace?: boolean;
  /** How long each run `check` performs may take; one outliving it ends the call, unreceipted. */
  readonly runTimeoutMs?: number;
  /** Set by the surface from its distribution, so the workspace reads that distribution's core. */
  readonly core?: CoreDeclaration;
  /** Fixed where the surface is launched; absent, every host, the first one available taken. */
  readonly moduleHost?: HostFactory;
  reportRefusal?(refusal: WorkspaceRefusal): void | Promise<void>;
  /** Told what a call did that its caller did not ask for: an index it rebuilt, or, once as the
   * call ends, how many attestations its readers passed over, and why. */
  reportNotice?(notice: string): void | Promise<void>;
  /** Told a line as each unit of a long call settles, so a watcher tells progress from a hang. */
  reportProgress?(line: string): void | Promise<void>;
  /** Where a subscription's refused answer is left, since a write that landed cannot carry it. */
  reportSubscription?(trace: SubscriptionTrace): Promise<void>;
}

/** The one place "now" is decided: `MUSAI_NOW` when set, else the machine's clock. */
export function clockFromEnvironment(): Clock {
  const pinned = process.env["MUSAI_NOW"];
  if (pinned === undefined) {
    return (): Timestamp => timestamp(new Date().toISOString());
  }
  const instant = timestampFrom(pinned);
  if (instant === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: ["MUSAI_NOW"],
      detail: `MUSAI_NOW is ${pinned}, which is not an RFC 3339 instant with an explicit offset or Z: set it to one, or unset it to read the machine's clock`,
    });
  }
  return (): Timestamp => instant;
}

/** The harness session the surface acts for: `MUSAI_SESSION` as `<harness>:<id>` where set, else
 * Claude Code's own session id, else none. */
export function sessionFromEnvironment(): AttestingSession | undefined {
  const named = process.env["MUSAI_SESSION"];
  if (named !== undefined) {
    const split = named.indexOf(":");
    if (split <= 0 || split === named.length - 1) {
      throw new OperationError({
        reason: "invalid-input",
        about: ["MUSAI_SESSION"],
        detail: `MUSAI_SESSION is ${JSON.stringify(named)}, which is not <harness>:<id>: set it to one, or unset it`,
      });
    }
    return { harness: named.slice(0, split), id: named.slice(split + 1) };
  }
  const claudeCode = process.env["CLAUDE_CODE_SESSION_ID"];
  return claudeCode === undefined || claudeCode === "" ? undefined : { harness: "claude-code", id: claudeCode };
}

/** `MUSAI_OBSERVE=off` says no run is watched here, as where nothing can watch one; any other
 * value is refused. */
export function observationOffFromEnvironment(): boolean {
  const named = process.env["MUSAI_OBSERVE"];
  if (named === undefined || named === "off") {
    return named === "off";
  }
  throw new OperationError({
    reason: "invalid-input",
    about: ["MUSAI_OBSERVE"],
    detail: `MUSAI_OBSERVE is ${JSON.stringify(named)}: set it to off to run every check unwatched, or unset it`,
  });
}

/** `MUSAI_PRINCIPAL` as a context names it, when set; it grants no authority, which the role matrix
 * alone decides. */
export function principalNameFromEnvironment(): Pick<OperationContext, "principalName"> {
  const principalName = process.env["MUSAI_PRINCIPAL"];
  return principalName === undefined ? {} : { principalName };
}
