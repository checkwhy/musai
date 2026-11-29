import {
  invocationLimitsFromSlots,
  type Need,
  type OperationPlan,
  type PlannedRecord,
  readSlotDeclarations,
} from "@musai/modules";
import {
  ANY_SCOPE,
  type AttestationRecord,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  type IsolationLevel,
  isComputedRun,
  isKernelError,
  isPlainObject,
  isRelayedChannel,
  type MusaiRecord,
  type PrincipalClass,
  parseInvariance,
  type RecordId,
  type RecordKind,
  type ResourceDescriptor,
  recordId,
  repositoryNamedBy,
  resolveCoreSlot,
  slotFor,
  type ViaChannel,
  validateRecord,
} from "@musai/records";
import { type CasRetryHooks, type PutItem, SLOTS_CONFIG_KEY } from "@musai/store";
import {
  type Attestation,
  allow,
  may,
  mintAttestation,
  POLICY_FILE,
  type PolicyAction,
  type PolicyRefusal,
  receiptGrade,
} from "@musai/trust";
import { buildAdmissionWorkspace } from "./admission.js";
import { ageLimitMsFromSlot, type NeedOutcome, satisfyNeeds } from "./claims/restart.js";
import type { OperationContext } from "./context.js";
import { OperationError } from "./errors.js";
import { installedModules } from "./events.js";
import { countingAttestations } from "./open-workspace.js";
import { actorOf, signerFor } from "./principal.js";
import type { OperationDescriptor } from "./registry.js";
import { verifyInHand, writerOf } from "./signature-check.js";
import { signatureFor, signaturesFor } from "./signing.js";
import { standingDraft } from "./standing.js";
import type { Workspace } from "./workspace.js";
import type { MintedRecord, WriteResult } from "./write-result.js";

/** Minted in the order `[...put, ...attest]`, receipts in the order their needs were answered. */
export interface AppliedPlan extends WriteResult {
  readonly receipts: readonly RecordId[];
}

/** Only the channel decides the class; no field of a plan or an input overrides it. */
export function principalClassForVia(via: ViaChannel): PrincipalClass {
  return isRelayedChannel(via) ? "agent" : "person";
}

interface AttestingChannel {
  readonly via: ViaChannel;
  readonly principal: string;
}

/** No input field stands in for the channel the surface established. */
function viaOf(via: ViaChannel | undefined): ViaChannel {
  if (via === undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: ["via"],
      detail:
        "this call asks for an attestation, and the surface it arrived through established no via to attest under",
    });
  }
  return via;
}

/** `realisePlan` is exported, so a caller may hand it a plan that attests and no principal. */
function principalOf(principal: string | undefined): string {
  if (principal === undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: ["principal"],
      detail:
        "this plan asks for an attestation, and no principal was resolved to attest under: resolve one with planPrincipal",
    });
  }
  return principal;
}

/** The channel and the principal an attestation is minted under, `named` being the key the call
 * names to sign with. */
export async function establishedChannel(
  context: OperationContext,
  view: Workspace,
  named: string | undefined,
): Promise<AttestingChannel> {
  const via = viaOf(context.via);
  return { via, principal: (await signerFor(view, { ...context, via }, named)).principal };
}

/** The caller's signed making or assertion of `subject`, written outside a plan; one this principal
 * made in this session stands, so a repeat writes none. */
export async function attestOwn(
  view: Workspace,
  context: OperationContext,
  subject: RecordId,
  purpose: "made" | "asserted",
  key?: string,
): Promise<RecordId> {
  const via = viaOf(context.via);
  const { principal } = await signerFor(view, { ...context, via }, key);
  const { session } = context;
  const own = view.index
    .attestationsBySubject(subject, principal)
    .filter(
      ({ record }) =>
        record.purpose === purpose &&
        record.session?.harness === session?.harness &&
        record.session?.id === session?.id,
    );
  const [held] = await countingAttestations(view, own);
  if (held !== undefined) {
    return held.id;
  }
  const attestation = mintAttestation({
    subject,
    principal,
    principalClass: principalClassForVia(via),
    via,
    purpose,
    at: view.now(),
    trust: view.matrix.commit,
    ...(session === undefined ? {} : { session }),
  });
  const signature = await signatureFor(view, { id: attestation.id, record: attestation.record }, key);
  const [id] = await view.put([{ kind: "attestation", value: attestation.record, signature }]);
  return id!;
}

/** The principal a plan acts as, resolved only where its authority or an attestation asks. */
export async function planPrincipal(
  plan: OperationPlan,
  declaration: Pick<AdmittedDeclaration, "authority">,
  view: Workspace,
  context: OperationContext,
  named: string | undefined,
): Promise<string | undefined> {
  if (declaration.authority === null && plan.attest.length === 0) {
    return undefined;
  }
  return (await signerFor(view, context, named)).principal;
}

export function invalidDraft(operation: string, index: number, kind: RecordKind, detail: string): OperationError {
  return new OperationError({
    reason: "invalid-output",
    about: [operation, `put/${index}`],
    detail: `${operation} drafts a ${kind} at put ${index} that ${detail}`,
  });
}

/** A workspace or requirement refusal, or a throw with no reason, is answered as raised: blaming
 * the pack's output would send its caller to the wrong place. */
export function draftRefusal(
  error: unknown,
  operation: string,
  index: number,
  kind: RecordKind,
  refusedBy: string,
): unknown {
  if (!isKernelError(error) || error.code === "workspace" || error.code === "requirement") {
    return error;
  }
  return invalidDraft(operation, index, kind, `${refusedBy}: ${error.detail}`);
}

/** The n-th record this plan puts, or a record the store already holds. */
function subjectOf(
  { subject }: OperationPlan["attest"][number],
  putIds: readonly RecordId[],
  view: Workspace,
): RecordId {
  if ("record" in subject) {
    view.read(subject.record);
    return subject.record;
  }
  const id = putIds[subject.put];
  if (id === undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: [String(subject.put)],
      detail: `an attestation names put entry ${subject.put}, and this plan puts ${putIds.length} record${putIds.length === 1 ? "" : "s"}`,
    });
  }
  return id;
}

/** A drafted claim standing in its repository where it runs on a working tree; a slot it names
 * that leaves out the repository the kernel adds is refused, saying so. */
async function standingClaim(
  entry: PlannedRecord,
  view: Workspace,
  operation: string,
  index: number,
): Promise<unknown> {
  const { value } = entry;
  if (entry.kind !== "claim" || !isPlainObject(value) || !isPlainObject(value["conditions"])) {
    return value;
  }
  const drafted = value["conditions"];
  const refusing = `refusing ${operation}: it drafts a claim at put ${index} that runs on the working tree`;
  const conditions = await standingDraft(drafted, view, refusing);
  const added = repositoryNamedBy(drafted) === undefined ? repositoryNamedBy(conditions) : undefined;
  const declaration = typeof value["type"] === "string" ? view.claimTypes.get(value["type"]) : undefined;
  if (added !== undefined && declaration !== undefined && value["slot"] === slotFor(declaration, drafted)) {
    throw invalidDraft(
      operation,
      index,
      "claim",
      `names the slot its type and conditions compute without the repository ${added}, which the kernel adds to both since the claim runs on its working tree: ${slotFor(declaration, conditions)}`,
    );
  }
  return { ...value, conditions };
}

/** Derives a claim's missing slot from its type and conditions; a slot the draft names is kept, so
 * the validator refuses a wrong one rather than silently correcting it. */
function withDerivedSlot(
  value: unknown,
  entry: PlannedRecord,
  view: Workspace,
  operation: string,
  index: number,
): unknown {
  if (
    entry.kind !== "claim" ||
    !isPlainObject(value) ||
    Object.hasOwn(value, "slot") ||
    typeof value["type"] !== "string"
  ) {
    return value;
  }
  const declaration = view.claimTypes.get(value["type"]);
  if (declaration === undefined) {
    throw invalidDraft(
      operation,
      index,
      "claim",
      `names no slot and a type the workspace declares no identity for, so there is no slot to derive: ${value["type"]}`,
    );
  }
  const conditions = value["conditions"];
  if (!isPlainObject(conditions)) {
    throw invalidDraft(
      operation,
      index,
      "claim",
      "names no slot and conditions that are not an object, so there is no slot to derive",
    );
  }
  return { ...value, slot: slotFor(declaration, conditions) };
}

/** The draft, salted where it asks, keeping any salt it names, since the module boundary refuses a
 * pack's and a distribution's own verb salts only through the kernel. */
async function draftedRecord(
  entry: PlannedRecord,
  record: MusaiRecord,
  view: Workspace,
  operation: string,
  index: number,
): Promise<MusaiRecord> {
  if (entry.salt !== true) {
    return record;
  }
  try {
    return await view.store.salted(record);
  } catch (error) {
    throw draftRefusal(error, operation, index, entry.kind, "the kernel refuses to salt it");
  }
}

async function draftPut(
  entry: PlannedRecord,
  index: number,
  view: Workspace,
  operation: string,
): Promise<MintedRecord> {
  // The store hashes the validated form, so the raw value would digest to an id never written.
  const standing = await standingClaim(entry, view, operation, index);
  const drafted = withDerivedSlot(standing, entry, view, operation, index);
  const validation = validateRecord(drafted, {
    unregisteredClaimTypes: "refuse",
    claimTypes: view.claimTypes,
  });
  if (!validation.ok) {
    throw invalidDraft(operation, index, entry.kind, `is not a valid record: ${validation.error}`);
  }
  if (validation.record.kind !== entry.kind) {
    throw invalidDraft(operation, index, entry.kind, `is a ${validation.record.kind} record`);
  }
  const record = await draftedRecord(entry, validation.record, view, operation, index);
  return { id: recordId(record), kind: entry.kind, record };
}

/** Computes what a plan would mint, writing no record, signing and spawning nothing (a salted draft
 * may create the workspace key), once per call, since a second would mint a second attestation. */
export async function realisePlan(
  plan: OperationPlan,
  view: Workspace,
  context: OperationContext,
  operation: string,
  principal: string | undefined,
  held: "refused" | "lands-nothing" = "refused",
): Promise<AppliedPlan> {
  const put: MintedRecord[] = [];
  for (const [index, entry] of plan.put.entries()) {
    put.push(await draftPut(entry, index, view, operation));
  }
  const putIds = put.map((entry) => entry.id);

  const attest: MintedRecord[] = [];
  if (plan.attest.length > 0) {
    const via = viaOf(context.via);
    const attesting = principalOf(principal);
    for (const intent of plan.attest) {
      const subject = subjectOf(intent, putIds, view);
      const attestation = mintAttestation({
        subject,
        principal: attesting,
        principalClass: principalClassForVia(via),
        via,
        purpose: intent.purpose,
        at: view.now(),
        trust: view.matrix.commit,
        ...(intent.supersedes === undefined ? {} : { supersedes: intent.supersedes }),
        ...(context.session === undefined || !(context.trace ?? view.trace) ? {} : { session: context.session }),
      });
      // A person reviews a held record by an act of their own, never by a plan that restates it.
      if (
        "record" in intent.subject &&
        (attestation.record.principalClass === "person" ||
          (await writerHolds(view, subject as RecordId, attestation.record)))
      ) {
        continue;
      }
      attest.push({ id: attestation.id, kind: "attestation", record: attestation.record });
    }
  }

  if (put.length === 0 && attest.length === 0 && plan.attest.length > 0 && held === "refused") {
    throw new OperationError({
      reason: "invalid-input",
      about: [operation],
      detail: `every record ${operation} names is held already, and this call adds no writer to any: nothing to land`,
    });
  }
  return { minted: [...put, ...attest], receipts: [] };
}

/** Asserting a held record again counts once per writer, so a repeat by the same one mints none. */
async function writerHolds(view: Workspace, subject: RecordId, attestation: AttestationRecord): Promise<boolean> {
  const writer = writerOf(attestation);
  const own = view.index
    .attestationsBySubject(subject, attestation.principal)
    .filter(({ record }) => record.purpose === attestation.purpose && writerOf(record) === writer);
  return (await countingAttestations(view, own)).length > 0;
}

/** The needs belong to no case, so every slot but the invocation limits takes its default. */
async function performNeeds(needs: readonly Need[], view: Workspace): Promise<readonly RecordId[]> {
  const slotRegistry = readSlotDeclarations(view.index, view.core);
  const requirementRegistry = view.requirements();
  const admission = await buildAdmissionWorkspace(view, await installedModules(view));
  const outcomes = await satisfyNeeds({
    needs,
    index: view.index,
    store: view.store,
    localDir: view.localDir,
    treeRoot: (await view.repository())?.top,
    layerDeclarations: view.layerDeclarations,
    fetchStore: view.fetchStore,
    evaluationOutcomes: new Map<string, NeedOutcome>(),
    now: view.now,
    slotRegistry,
    requirementRegistry,
    slotLayers: {},
    ageLimitMs: ageLimitMsFromSlot(slotRegistry, {}),
    modulePath: admission.modulePath,
    moduleHost: admission.moduleHost,
    invocationLimits: invocationLimitsFromSlots(slotRegistry, { project: view.projectSlots }),
  });

  const receipts: RecordId[] = [];
  for (const [id, outcome] of outcomes) {
    if (outcome.kind === "refused") {
      throw new OperationError({
        reason: outcome.reason,
        about: [id],
        detail: outcome.error.message,
      });
    }
    if (outcome.kind === "satisfied") {
      receipts.push(outcome.recordId);
    }
  }
  return receipts;
}

/** The refusal of a person's act arriving through a relayed channel, or through none. */
export function refusedThroughRelay(operation: string, act: string, why: string, channel: string): OperationError {
  return new OperationError({
    reason: "not-authorised",
    about: [operation, channel],
    detail: `${operation} asks to ${act} through ${channel}: ${why}`,
  });
}

export interface AdmittedDeclaration extends Pick<OperationDescriptor, "id" | "version" | "effect" | "authority"> {
  readonly contributed: boolean;
}

const NEEDING_EFFECTS: ReadonlySet<AdmittedDeclaration["effect"]> = new Set(["performs", "irreversible"]);

/** Checks the plan's declared effect, a pack's irreversible effect, what each attestation may be
 * over, the authority `principal` holds, then the policy; it reads. */
export function admitPlan(
  plan: OperationPlan,
  declaration: AdmittedDeclaration,
  view: Workspace,
  principal: string | undefined,
): void {
  const operation = `${declaration.id}@${declaration.version}`;

  // Every later gate is chosen by the declared effect, and a pack writes its own declaration.
  const writes = plan.put.length > 0 || plan.attest.length > 0;
  if (declaration.effect === "read" && (writes || plan.needs.length > 0)) {
    throw new OperationError({
      reason: "invalid-output",
      about: [operation],
      detail: `${operation} declares a read, and its plan ${writes ? "writes records" : "carries needs"}: a read answers with an empty plan`,
    });
  }
  if (plan.needs.length > 0 && !NEEDING_EFFECTS.has(declaration.effect)) {
    throw new OperationError({
      reason: "invalid-output",
      about: [operation],
      detail: `${operation} declares ${declaration.effect}, and its plan carries needs: only an operation declaring performs or irreversible has anything performed for it`,
    });
  }

  if (declaration.contributed && declaration.effect === "irreversible") {
    const allowed = resolveCoreSlot("packIrreversible", readSlotDeclarations(view.index, view.core), {
      project: view.projectSlots,
    });
    if (allowed.value !== true) {
      const moduleName = declaration.id.slice(0, declaration.id.indexOf("/"));
      throw new OperationError({
        reason: "not-authorised",
        about: [operation, allowed.id],
        detail: `${operation}, contributed by module ${moduleName}, declares an irreversible effect, and ${allowed.id} is not true for this project: only the project's own configuration grants it, as {"${SLOTS_CONFIG_KEY}": {"${allowed.id}": true}} in the trust branch's config.json`,
      });
    }
  }

  for (const intent of plan.attest) {
    if (intent.purpose === "made" && "record" in intent.subject) {
      throw new OperationError({
        reason: "invalid-output",
        about: [operation, intent.subject.record],
        detail: `${operation} asks for a made attestation over ${intent.subject.record}, a record its plan does not put: a making is only over what the operation drafts, and a held record is only asserted again or disputed`,
      });
    }
    if (intent.purpose === "disputed" && !("record" in intent.subject)) {
      throw new OperationError({
        reason: "invalid-output",
        about: [operation],
        detail: `${operation} asks to dispute a record its own plan puts: a disputing is only over a record held already`,
      });
    }
  }

  if (declaration.authority !== null) {
    if (principal === undefined || !may(view.matrix, principal, declaration.authority, ANY_SCOPE)) {
      throw new OperationError({
        reason: "not-authorised",
        about: [principal ?? operation, declaration.authority],
        detail: `${operation} needs ${declaration.authority}, and the role matrix does not grant it to ${principal ?? "a call naming no principal"}`,
      });
    }
  }

  admitPolicy(plan, declaration, view);
}

/** A policy's no, carrying what the kernel records of it before the surface hears it. */
export class PolicyRefusedError extends OperationError {
  readonly operation: string;
  readonly key: string;
  readonly policyReason: string;
  readonly target: ResourceDescriptor;

  constructor(operation: string, refusal: PolicyRefusal, target: ResourceDescriptor, recorded?: RecordId) {
    super({
      reason: "not-authorised",
      about: [operation, refusal.key, ...(recorded === undefined ? [] : [recorded])],
      detail: `${operation} is refused by the trust branch's ${POLICY_FILE} at ${refusal.reason}${recorded === undefined ? "" : `; refusal ${recorded} records it`}`,
    });
    this.name = "PolicyRefusedError";
    this.operation = operation;
    this.key = refusal.key;
    this.policyReason = refusal.reason;
    this.target = target;
  }
}

/** How the receipt's run was held, `null` for a computed run or anything not a run. */
function isolationOf(id: RecordId, view: Workspace): IsolationLevel | null {
  const record = view.index.recordById(id)?.record;
  return record?.kind === "run" && !isComputedRun(record) ? record.observation.isolationHeld : null;
}

/** Whether a held invariance claim defends `id`, which then holds only as that argument does. */
export function isDefended(id: RecordId, view: Workspace): boolean {
  return view.index.claimsWithHexPrefix("").some(({ id: claimId }) => {
    const claim = view.index.recordById(claimId)?.record;
    if (claim?.kind !== "claim") {
      return false;
    }
    const invariance = parseInvariance(claim.conditions);
    return invariance?.ok === true && invariance.invariance.defends === id;
  });
}

/** What the policy judges of a receipt offered to be counted at `ref`, or where it was not run. */
export function floorAction(id: RecordId, view: Workspace, ref: string | null): PolicyAction {
  return {
    kind: "floor",
    ref,
    receipt: id,
    grade: receiptGrade(isolationOf(id, view)),
    defended: isDefended(id, view),
  };
}

/** An action the policy judges, with what it would act on, as a refusal names it. */
interface Policed {
  readonly action: PolicyAction;
  readonly target: ResourceDescriptor;
}

/** Every fetch a plan needs, in plan order, the one action of a plan the policy has a say over. */
function policyActions(plan: OperationPlan, declaration: AdmittedDeclaration): Policed[] {
  const actions: Policed[] = [];
  const module = declaration.contributed ? declaration.id.slice(0, declaration.id.indexOf("/")) : null;
  for (const need of plan.needs) {
    if (need.kind === "fetch") {
      actions.push({
        action: { kind: "network", module, host: hostOf(need.recipe.locator) },
        target: { uri: need.recipe.locator },
      });
    }
  }
  return actions;
}

/** A locator that parses as no URL is its own host, so a policy naming it still matches. */
function hostOf(locator: string): string {
  try {
    return new URL(locator).host;
  } catch {
    return locator;
  }
}

/** Refuses the plan's first action the trust branch's policy refuses; it only reads. */
export function admitPolicy(plan: OperationPlan, declaration: AdmittedDeclaration, view: Workspace): void {
  const operation = `${declaration.id}@${declaration.version}`;
  for (const { action, target } of policyActions(plan, declaration)) {
    const verdict = allow(view.policy, action);
    if (!verdict.ok) {
      throw new PolicyRefusedError(operation, verdict, target);
    }
  }
}

/** Admits a plan, minting the refusal record of a policy's no on a performing call before it
 * reaches the surface, so the no can be cited; a preview writes nothing. */
export async function admitPlanRecordingRefusal(
  plan: OperationPlan,
  declaration: AdmittedDeclaration,
  view: Workspace,
  context: OperationContext,
  principal: string | undefined,
): Promise<void> {
  try {
    admitPlan(plan, declaration, view, principal);
  } catch (error) {
    if (!(error instanceof PolicyRefusedError) || context.mode === "plan") {
      throw error;
    }
    const recorded = await recordRefusal(error, view, context, principal);
    throw new PolicyRefusedError(
      error.operation,
      { ok: false, key: error.key, reason: error.policyReason },
      error.target,
      recorded,
    );
  }
}

/** Always recorded: where no principal resolves, under the workspace's own pseudonym. */
async function recordRefusal(
  error: PolicyRefusedError,
  view: Workspace,
  context: OperationContext,
  principal: string | undefined,
): Promise<RecordId> {
  const actor = principal ?? (await actorOf(view, context.principalName));
  const [id] = await view.put([
    {
      kind: "refusal",
      value: {
        kind: "refusal",
        schemaVersion: CURRENT_SCHEMA_VERSIONS.refusal,
        action: error.operation,
        rule: error.key,
        actor,
        target: error.target,
        reason: error.policyReason,
        policy: { name: POLICY_FILE, digest: { gitCommit: view.matrix.commit } },
        supersedes: [],
      },
    },
  ]);
  return id!;
}

/** Takes the realised answer, so the ids and instants written are those a preview showed. Signs
 * here and never in realisation, so a preview spawns no signer. */
export async function perform(
  realised: AppliedPlan,
  needs: readonly Need[],
  view: Workspace,
  key?: string,
  hooks?: CasRetryHooks,
): Promise<AppliedPlan> {
  const receipts = needs.length > 0 ? await performNeeds(needs, view) : [];

  if (realised.minted.length > 0) {
    const attestations: Attestation[] = realised.minted
      .filter((item) => item.kind === "attestation")
      .map((item) => ({ id: item.id, record: item.record as AttestationRecord }));
    const signatures = new Map(
      (await signaturesFor(view, attestations, key)).map((signature, at) => [attestations[at]!.id, signature]),
    );
    const items: PutItem[] = realised.minted.map((item) =>
      item.kind === "attestation"
        ? { kind: "attestation", value: item.record, signature: signatures.get(item.id)! }
        : { kind: item.kind, value: item.record },
    );
    await view.put(items, hooks);
    await verifyInHand(
      view,
      attestations.map((attestation) => ({
        attestation,
        signedBytes: canonicalBytes(attestation.record),
        signature: signatures.get(attestation.id)!,
      })),
    );
  }

  return { minted: realised.minted, receipts };
}
