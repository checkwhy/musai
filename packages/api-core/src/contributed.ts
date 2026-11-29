import { isDeepStrictEqual } from "node:util";
import type { Diagnostic, EnvelopeError, OperationPlan, PlannedRecord } from "@musai/modules";
import type { OperationContributionEntry } from "@musai/records";
import {
  type EvidenceEdge,
  isPlainObject,
  isSealedValue,
  KIND_CONTRACTS,
  type MusaiRecord,
  predecessorsOf,
  REASONS,
  type Reason,
  STATUS_REASONS,
} from "@musai/records";
import { DEFAULT_RETRY_POLICY, PlannedTipMovedError, retryPause } from "@musai/store";
import { buildAdmissionWorkspace } from "./admission.js";
import type { AdmissionWorkspace } from "./claims/admission.js";
import type { OperationContext } from "./context.js";
import { invokeAsking, verbRefusal } from "./contribution.js";
import { OperationError } from "./errors.js";
import { installedModules } from "./events.js";
import { admitCitedEdge } from "./evidence.js";
import { openWorkspace } from "./open-workspace.js";
import {
  type AdmittedDeclaration,
  type AppliedPlan,
  admitPlanRecordingRefusal,
  draftRefusal,
  invalidDraft,
  perform,
  planPrincipal,
  realisePlan,
} from "./plan.js";
import type { CliProjection, InstalledOperation, JsonSchema, OperationDescriptor } from "./registry.js";
import type { Workspace } from "./workspace.js";
import { MINTED_ARRAY_SCHEMA, type MintedRecord } from "./write-result.js";

/** A distribution's admission of a pack's drafts after the kernel's. It must refuse a claim at a
 * slot another group holds. */
export type DraftAdmission = (
  plan: OperationPlan,
  realised: AppliedPlan,
  operation: string,
  opened: Workspace,
) => Promise<void>;

/** Reads the sources a call and each of its drafts name and backs each claim by its passages, so
 * the kernel, never the pack, holds what was read. */
export type DraftCitation = (
  plan: OperationPlan,
  from: readonly string[],
  opened: Workspace,
  context: OperationContext,
) => Promise<CitedPlan>;

/** A plan with the edges the kernel itself read onto its claims, which no selector re-admits. */
export interface CitedPlan {
  readonly plan: OperationPlan;
  readonly read: readonly EvidenceEdge[];
}

/** The surface's own input on every operation a pack contributes, read by the kernel and never
 * handed to the pack. */
export const CITED_FROM_SCHEMA: JsonSchema = {
  type: "array",
  items: { type: "string", minLength: 1 },
  description:
    'what the claims this call states were read from, each kept as the evidence they rest on: lines as "notes/design.md#L40-L52", or the words read as a text fragment "notes/design.md#:~:text=the%20parser%20rejects%2C%20a%20trailing%20comma" (start,end for a span, prefix- and -suffix to tell repeats apart), or a URL; words the source does not read are refused, naming the nearest it does',
};

/** A pack's input with the surface's `readFrom` beside its own properties. */
export function citableInput(input: unknown): JsonSchema {
  const schema = input as { readonly properties: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, readFrom: CITED_FROM_SCHEMA } } as JsonSchema;
}

/** The plan as it stands once the sources the call and its drafts name back its claims; unchanged
 * where none are named. */
export async function citedPlan(
  plan: OperationPlan,
  from: readonly string[] | undefined,
  citeDrafts: DraftCitation | undefined,
  opened: Workspace,
  context: OperationContext,
): Promise<CitedPlan> {
  const named = [...(from ?? []), ...plan.put.flatMap((entry) => entry.readFrom ?? [])];
  if (named.length === 0) {
    return { plan, read: [] };
  }
  if (citeDrafts === undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: named,
      detail: "refusing --read-from: this distribution reads no sources for a pack's claims",
    });
  }
  return citeDrafts(plan, from ?? [], opened, context);
}

/** Repeats the module boundary's refusal for a plan that never crossed a host. */
function kindRefusal(draft: MintedRecord): string | undefined {
  return KIND_CONTRACTS[draft.kind].packMayDraft
    ? undefined
    : `a pack drafts no ${draft.kind}, since its kind's contract lets no pack draft one`;
}

function successionRefusal(draft: MintedRecord): string | undefined {
  const record = draft.record as MusaiRecord;
  return predecessorsOf(record).length === 0
    ? undefined
    : `a ${record.kind} that supersedes a record retires it, and that is an act its own verb asks authority for`;
}

function sealedValueRefusal(draft: MintedRecord): string | undefined {
  for (const path of KIND_CONTRACTS[draft.kind].sealedPaths) {
    const fields = path.split(".").slice(1);
    let value: unknown = draft.record;
    for (const field of fields) {
      value = isPlainObject(value) ? value[field] : undefined;
    }
    if (isSealedValue(value)) {
      return `its ${fields.join(".")} is sealed, and a value a pack hands over was sealed under no key this workspace holds`;
    }
  }
  return undefined;
}

function saltRefusal(entry: PlannedRecord): string | undefined {
  return isPlainObject(entry.value) && Object.hasOwn(entry.value, "salt")
    ? "a pack names no salt: the kernel mints one where a draft asks for it"
    : undefined;
}

function citedEdges(draft: MintedRecord): readonly EvidenceEdge[] {
  const record = draft.record as MusaiRecord;
  return "evidence" in record ? record.evidence : [];
}

const REFUSED_BY_THE_KERNEL = "the kernel refuses of every draft";

async function admitAnyDraft(
  plan: OperationPlan,
  realised: AppliedPlan,
  operation: string,
  opened: Workspace,
  read: readonly EvidenceEdge[],
): Promise<void> {
  // Built at the first cited edge, so a plan citing none loads no bundle.
  let admissionWorkspace: AdmissionWorkspace | undefined;
  for (const [index, draft] of realised.minted.slice(0, plan.put.length).entries()) {
    const refusal =
      kindRefusal(draft) ?? saltRefusal(plan.put[index]!) ?? successionRefusal(draft) ?? sealedValueRefusal(draft);
    if (refusal !== undefined) {
      throw invalidDraft(operation, index, draft.kind, `${REFUSED_BY_THE_KERNEL}: ${refusal}`);
    }
    try {
      for (const edge of citedEdges(draft).filter((edge) => !read.some((own) => isDeepStrictEqual(own, edge)))) {
        admissionWorkspace ??= await buildAdmissionWorkspace(opened, await installedModules(opened));
        await admitCitedEdge(edge, opened, admissionWorkspace);
      }
    } catch (error) {
      throw draftRefusal(error, operation, index, draft.kind, REFUSED_BY_THE_KERNEL);
    }
  }
}

/** Runs a pack's plan through every gate in the one order that holds; a pack cannot declare
 * away the gates it alone faces. */
export async function applyContributedOperation(
  plan: OperationPlan,
  declaration: Omit<AdmittedDeclaration, "contributed">,
  opened: Workspace,
  context: OperationContext,
  admitDrafts: DraftAdmission,
  read: readonly EvidenceEdge[] = [],
  decidedAt?: string | null,
  held: "refused" | "lands-nothing" = "refused",
): Promise<AppliedPlan> {
  const operation = `${declaration.id}@${declaration.version}`;
  const principal = await planPrincipal(plan, declaration, opened, context, undefined);
  await admitPlanRecordingRefusal(plan, { ...declaration, contributed: true }, opened, context, principal);
  const realised = await realisePlan(plan, opened, context, operation, principal, held);
  await admitAnyDraft(plan, realised, operation, opened, read);
  await admitDrafts(plan, realised, operation, opened);
  // A plan with needs lands their receipts first, so only one without them can hold its own tip.
  const planned = decidedAt !== undefined && plan.needs.length === 0 ? { planned: { tip: decidedAt } } : undefined;
  const applied = context.mode === "plan" ? realised : await perform(realised, plan.needs, opened, undefined, planned);
  return applied;
}

/** Any gate a pack's plan passes may refuse it, so the kernel cannot close the set for it. */
const CONTRIBUTED_REASONS: readonly Reason[] = REASONS.filter(
  (reason) => !(STATUS_REASONS as readonly Reason[]).includes(reason),
);

const CONTRIBUTED_RESULT_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["minted", "receipts"],
  properties: {
    minted: MINTED_ARRAY_SCHEMA,
    receipts: { type: "array", items: { type: "string" } },
  },
};

/** Past this many records the text counts them by kind: a model reading it pays for every id. */
const LISTED_RECORDS = 4;

/** A table of what the plan minted, or would under `plan`, or past a few records their count by
 * kind, then the receipts its needs left. */
export function renderContributedText(result: AppliedPlan): string {
  const width = Math.max("kind".length, ...result.minted.map((item) => item.kind.length));
  const counts = new Map<string, number>();
  for (const item of result.minted) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  const counted = [...counts].map(([kind, count]) => `${count} ${kind}${count === 1 ? "" : "s"}`).join(", ");
  const lines =
    result.minted.length === 0
      ? ["minted nothing"]
      : result.minted.length > LISTED_RECORDS
        ? [`minted ${counted}; --json lists every id`]
        : [`${"kind".padEnd(width)}  id`, ...result.minted.map((item) => `${item.kind.padEnd(width)}  ${item.id}`)];
  lines.push(...result.receipts.map((id) => `receipt ${id}`));
  return lines.join("\n");
}

/** Every input property is a flag, since a pack's closed input schema names no order to take
 * positionals in. */
export function contributedCli(installed: InstalledOperation): CliProjection {
  const properties = (installed.entry.input as { readonly properties: Record<string, unknown> }).properties;
  return {
    verb: installed.verb,
    positional: [],
    flags: Object.keys(properties).sort(),
    describe: installed.entry.documentation,
    group: installed.moduleName,
  };
}

/** Plans a module's operation and applies the plan, planning again from a fresh fold where another
 * write landed in between, so a refusal the module decided on still holds when the records land. */
export async function planAndApply(
  first: Workspace,
  context: OperationContext,
  installed: Pick<InstalledOperation, "moduleName" | "entry">,
  args: Record<string, unknown>,
  readFrom: readonly string[] | undefined,
  drafts: {
    readonly admitDrafts: DraftAdmission;
    readonly citeDrafts?: DraftCitation;
    /** Whether a plan whose every record is held lands nothing rather than refusing. */
    readonly held?: "refused" | "lands-nothing";
  },
  refused?: { readonly as: string; readonly seen: (error: EnvelopeError) => void },
): Promise<{ readonly applied: AppliedPlan; readonly diagnostics: readonly Diagnostic[] }> {
  const { id, version, effect, authority } = installed.entry as OperationContributionEntry;
  let opened = first;
  for (let round = 1; ; round++) {
    // Read before the module asks: the fold is shared, so another process may refold it meanwhile.
    const decidedAt = opened.index.watermark();
    const response = await invokeAsking(opened, installed.moduleName, installed.entry, args);
    if (!response.ok) {
      refused?.seen(response.error);
      throw verbRefusal(refused?.as ?? id, response.error);
    }
    const cited = await citedPlan(response.output as OperationPlan, readFrom, drafts.citeDrafts, opened, context);
    try {
      const applied = await applyContributedOperation(
        cited.plan,
        { id, version, effect, authority },
        opened,
        context,
        drafts.admitDrafts,
        cited.read,
        decidedAt,
        drafts.held,
      );
      return { applied, diagnostics: response.diagnostics };
    } catch (error) {
      if (!(error instanceof PlannedTipMovedError) || round === DEFAULT_RETRY_POLICY.maxAttempts) {
        throw error;
      }
      opened.close();
      await retryPause(round);
      opened = await openWorkspace(context);
    }
  }
}

/** A module's operation as a surface runs a kernel one, through the same gates in the same order
 * as every other surface that applies a pack's plan. */
export function contributedOperationDescriptor(
  installed: InstalledOperation,
  admitDrafts: DraftAdmission,
  citeDrafts?: DraftCitation,
): OperationDescriptor<Record<string, unknown>, AppliedPlan> {
  const { id, version, effect, authority, input, documentation } = installed.entry as OperationContributionEntry;
  return {
    id,
    version,
    input: citableInput(input),
    output: CONTRIBUTED_RESULT_SCHEMA,
    effect,
    authority,
    plans: true,
    reasons: CONTRIBUTED_REASONS,
    documentation,
    cli: { ...contributedCli(installed), flags: [...contributedCli(installed).flags, "readFrom"].sort() },
    renderText: renderContributedText,
    exitCode: () => 0,
    async handler(operationInput, context) {
      const { readFrom, ...packInput } = operationInput as { readFrom?: string[] } & Record<string, unknown>;
      const { applied } = await planAndApply(await openWorkspace(context), context, installed, packInput, readFrom, {
        admitDrafts,
        citeDrafts,
      });
      return applied;
    },
  };
}
