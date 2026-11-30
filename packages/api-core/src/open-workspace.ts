import { AsyncLocalStorage } from "node:async_hooks";
import type { IndexRebuilt } from "@musai/fold";
import { installModule, type RuleOutput } from "@musai/modules";
import type { AttestationRecord, RecordId, ShippedModule } from "@musai/records";
import type { Store, WorkspaceStore } from "@musai/store";
import type { Attestation, RoleMatrix } from "@musai/trust";
import type { OperationContext } from "./context.js";
import { invokeContribution } from "./contribution.js";
import { otherBuilds } from "./module-admission.js";
import { givesPrincipalClass, makerFirst, signatureCheck } from "./signature-check.js";
import { initStoreOf, Workspace, writerFor } from "./workspace.js";
import { ownSigningKey } from "./workspace-signer.js";

/** What one call opened, and each attestation a reader in it passed over, with why. */
interface CallState {
  readonly opened: Workspace[];
  readonly passedOver: Map<RecordId, string | null>;
  /** The local directory of each workspace an unsigned attestation was passed over in. */
  readonly unsignedIn: Set<string>;
}

const openedInCall = new AsyncLocalStorage<CallState>();

/** Runs one call, then closes every workspace it opened, so no fold outlives the call; where a
 * reader passed attestations over, `report` is told once how many and why. */
export async function closingWorkspaces<T>(
  call: () => Promise<T>,
  report?: (notice: string) => void | Promise<void>,
): Promise<T> {
  const state: CallState = { opened: [], passedOver: new Map(), unsignedIn: new Set() };
  try {
    const result = await openedInCall.run(state, call);
    const notice = await passedOverNotice(state);
    if (notice !== null) {
      await report?.(notice);
    }
    return result;
  } finally {
    for (const workspace of state.opened) {
      workspace.close();
    }
  }
}

/** One sentence per call, so a reader learns why what it expected is absent without a line per
 * attestation. */
async function passedOverNotice(state: CallState): Promise<string | null> {
  if (state.passedOver.size === 0) {
    return null;
  }
  const reasons = new Map<string | null, number>();
  for (const failure of state.passedOver.values()) {
    reasons.set(failure, (reasons.get(failure) ?? 0) + 1);
  }
  const why = [...reasons]
    .map(([failure, count]) =>
      failure === null
        ? `${count} carr${count === 1 ? "ies" : "y"} no signature`
        : `${count} fail${count === 1 ? "s" : ""}: ${failure}`,
    )
    .join("; ");
  const total = state.passedOver.size;
  const notice = `passed over ${total} attestation${total === 1 ? "" : "s"} as if absent, since no signature over ${total === 1 ? "it" : "them"} verifies against the trust branch: ${why}`;
  for (const localDir of state.unsignedIn) {
    if ((await ownSigningKey(localDir)) === null) {
      return `${notice}. This workspace holds no signing key of its own, as one made before every attestation was signed does: run \`init\` and what is attested here from then on is signed`;
    }
  }
  return notice;
}

/** One line, as a branch switch moves the ledger under the index several times a day. */
function rebuiltNotice({ folded, tip, resumed }: IndexRebuilt): string {
  const how = resumed === null ? "rebuilt the index from the ledger" : `took up the index set aside at ${resumed}`;
  return `${how}: it was folded at ${folded}, which the scope's tip no longer descends from, and it now follows ${tip}`;
}

/** The store an operation's context names, for a call that reads or writes it with no fold open. */
export function storageOf(context: Pick<OperationContext, "workspace" | "store">): WorkspaceStore {
  return initStoreOf(context).open(context.workspace);
}

/** The context's scope with no fold open, writing as this machine's writer. */
export function scopeStoreOf(
  context: Pick<OperationContext, "workspace" | "store" | "scope" | "now" | "session">,
): Store {
  const storage = storageOf(context);
  return storage.scope({
    scope: context.scope,
    now: context.now,
    writer: () => writerFor(storage.localDir),
    ...(context.session === undefined ? {} : { session: `${context.session.harness}:${context.session.id}` }),
  });
}

/** The one place an operation's context opens a workspace. */
export async function openWorkspace(context: OperationContext): Promise<Workspace> {
  const opened = await Workspace.open({
    dir: context.workspace,
    checkout: context.checkout,
    scope: context.scope,
    store: context.store,
    onRefusal: context.reportRefusal,
    onRebuilt: (rebuilt) => context.reportNotice?.(rebuiltNotice(rebuilt)),
    onSubscriptionTrace: context.reportSubscription,
    now: context.now,
    core: context.core,
    moduleHost: context.moduleHost,
    ...(context.session === undefined ? {} : { session: `${context.session.harness}:${context.session.id}` }),
    subscriptionInvoker: async (opened, subscription, event): Promise<RuleOutput> => {
      // A module's refusal is that subscription's answer, not the write's failure.
      const response = await invokeContribution(opened, subscription.moduleName, subscription.entry, event);
      return response.ok ? (response.output as RuleOutput) : { kind: "error", error: response.error };
    },
  });
  if (await installedOverOtherBuilds(opened, context)) {
    opened.close();
    return openWorkspace(context);
  }
  openedInCall.getStore()?.opened.push(opened);
  return opened;
}

/** Installs this build of each shipped module held here only as another build no install vouches
 * for, as `init` would, so an upgraded musai reads by its own rules; a plan only says so. */
async function installedOverOtherBuilds(opened: Workspace, context: OperationContext): Promise<boolean> {
  const shipped = (await context.core?.shipped?.()) ?? [];
  const running = new Set(opened.index.installedModuleRecords().map(({ name }) => name));
  const names = otherBuilds(opened.index, (id) => opened.read(id), shipped).filter((name) => !running.has(name));
  if (context.mode === "plan") {
    for (const name of names) {
      await context.reportNotice?.(`${name} here is another build than this musai ships; musai init installs this one`);
    }
    return false;
  }
  const installing = shipped.filter(
    (module): module is ShippedModule & Required<Pick<ShippedModule, "buildReceipt">> =>
      names.includes(module.name) && module.buildReceipt !== undefined,
  );
  for (const module of installing) {
    const receipt = await opened.store.put("run", module.buildReceipt);
    const { name, version, manifest, bundleBytes } = module;
    await installModule(name, version, manifest, bundleBytes, receipt, opened.store, opened.blobs, opened.index);
  }
  if (installing.length > 0) {
    const named = installing.map(({ name }) => name).join(", ");
    await context.reportNotice?.(`installed this musai's build of ${named} over the other build held here`);
  }
  return installing.length > 0;
}

function attestationsFor(opened: Workspace, subject: RecordId, principal?: string): readonly Attestation[] {
  return opened.index.attestationsBySubject(subject, principal).filter(({ record }) => givesPrincipalClass(record));
}

/** Whether an attestation counts: signed by the key its principal names, as the trust it was made
 * under lists it. One that does not count is passed over as if absent, whatever it claims. */
async function counts(opened: Workspace, attestation: Attestation): Promise<boolean> {
  const check = await signatureCheck(opened, attestation);
  if (check.good) {
    return true;
  }
  const state = openedInCall.getStore();
  state?.passedOver.set(attestation.id, check.failure);
  if (check.failure === null) {
    state?.unsignedIn.add(opened.localDir);
  }
  return false;
}

/** The attestations among `found` that count, in their order. */
export async function countingAttestations<T extends Attestation>(
  opened: Workspace,
  found: readonly T[],
): Promise<T[]> {
  const counting: T[] = [];
  for (const attestation of found) {
    if (await counts(opened, attestation)) {
      counting.push(attestation);
    }
  }
  return counting;
}

export async function verifiedAttestationsFor(
  opened: Workspace,
  subject: RecordId,
  principal?: string,
): Promise<readonly AttestationRecord[]> {
  return (await countingAttestations(opened, attestationsFor(opened, subject, principal))).map(({ record }) => record);
}

export async function verifiedAttestationFor(
  opened: Workspace,
  subject: RecordId,
  principal?: string,
): Promise<AttestationRecord | null> {
  return makerFirst(await countingAttestations(opened, attestationsFor(opened, subject, principal)))?.record ?? null;
}

/** The roles each attestation's own trust commit grants, read once, to check its authority by. */
export async function grantsOf(
  opened: Workspace,
  attestations: readonly AttestationRecord[],
): Promise<(attestation: AttestationRecord) => RoleMatrix> {
  const matrices = new Map<AttestationRecord, RoleMatrix>();
  for (const attestation of attestations) {
    const trust = await opened.history.at(attestation.trust);
    if (trust !== null) {
      matrices.set(attestation, trust.matrix);
    }
  }
  return (attestation) => matrices.get(attestation) ?? opened.matrix;
}
