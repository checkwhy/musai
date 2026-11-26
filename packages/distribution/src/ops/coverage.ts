import type { OperationDescriptor, Workspace } from "@musai/api-core";
import { openWorkspace } from "@musai/api-core";
import {
  type ClaimTemplate,
  claimTemplateFor,
  ITEM_CONDITION,
  readClaimTemplates,
  TEMPLATE_CONDITION,
  VANISHED_CONDITION,
} from "@musai/modules";
import { type ClaimRecord, type RecordId, repositoryNamedBy, versionString } from "@musai/records";
import { type Evaluation, type LabelledClaim, labelledClaims } from "../claim.js";
import { namesHere, shortIdOf } from "../claim-ref.js";
import { markOf } from "../text.js";

/** A template claim's standing, stale told apart from the other ways a claim reads open. */
type CoverageLabel = "holds" | "fails" | "stale" | "open";

export interface CoverageItem {
  readonly item: string;
  readonly short: string;
  readonly label: CoverageLabel;
  readonly reason: string | null;
}

export interface Coverage {
  readonly template: string;
  readonly holds: number;
  readonly fails: number;
  readonly stale: number;
  readonly open: number;
  /** In item order. */
  readonly items: readonly CoverageItem[];
  /** How many of the template's live claims are over other repositories, where any are. */
  readonly elsewhere?: number;
}

const COVERAGE_LABELS: readonly CoverageLabel[] = ["holds", "fails", "stale", "open"];

export const COVERAGE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["template", ...COVERAGE_LABELS, "items"],
  properties: {
    template: { type: "string" },
    ...Object.fromEntries(COVERAGE_LABELS.map((label) => [label, { type: "integer" }])),
    elsewhere: { type: "integer", minimum: 1 },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["item", "short", "label", "reason"],
        properties: {
          item: { type: "string" },
          short: { type: "string" },
          label: { enum: [...COVERAGE_LABELS] },
          reason: { type: ["string", "null"] },
        },
      },
    },
  },
};

export interface TemplateClaim {
  readonly id: RecordId;
  readonly slot: string;
  readonly record: ClaimRecord;
}

/** The template's live claims in item order, leaving out each one retired as its item left. */
export function templateClaims(opened: Workspace, template: ClaimTemplate): TemplateClaim[] {
  const claims: TemplateClaim[] = [];
  for (const slot of opened.index.claimSlotsOfType(template.claim.type)) {
    const held = opened.index.claimAtSlot(slot);
    if (held?.record.kind !== "claim") {
      continue;
    }
    const { conditions } = held.record;
    if (conditions[TEMPLATE_CONDITION] === template.id && conditions[VANISHED_CONDITION] === undefined) {
      claims.push({ id: held.id, slot, record: held.record });
    }
  }
  const itemOf = (claim: TemplateClaim): string => String(claim.record.conditions[ITEM_CONDITION]);
  return claims.sort((a, b) => (itemOf(a) < itemOf(b) ? -1 : itemOf(a) > itemOf(b) ? 1 : 0));
}

/** Counts each label over `labelled`, which answers `claims` in their order. */
function coverageOf(
  template: ClaimTemplate,
  claims: readonly TemplateClaim[],
  labelled: readonly LabelledClaim[],
  elsewhere: number,
): Coverage {
  const items = claims.map(({ slot, record }, at): CoverageItem => {
    const { status } = labelled[at]!;
    const stale = status.label === "open" && status.reason === "stale";
    return {
      item: String(record.conditions[ITEM_CONDITION]),
      short: shortIdOf(slot),
      label: stale ? "stale" : status.label,
      reason: status.label === "open" && !stale ? status.reason : null,
    };
  });
  const count = (label: CoverageLabel): number => items.filter((item) => item.label === label).length;
  return {
    template: template.id,
    holds: count("holds"),
    fails: count("fails"),
    stale: count("stale"),
    open: count("open"),
    items,
    ...(elsewhere === 0 ? {} : { elsewhere }),
  };
}

/** How the template's live claims over the caller's repository stand, each read or performed as
 * `evaluation` says, counting those over other repositories. */
export async function coverageNow(
  opened: Workspace,
  template: ClaimTemplate,
  evaluation: Evaluation,
  runTimeoutMs?: number,
): Promise<Coverage> {
  const names = await namesHere(opened);
  const live = templateClaims(opened, template);
  const claims = live.filter(({ record }) => names.includes(repositoryNamedBy(record.conditions) ?? ""));
  const labelled = await labelledClaims(
    opened,
    claims.map(({ slot }) => slot),
    evaluation,
    { runTimeoutMs },
  );
  return coverageOf(template, claims, labelled, live.length - claims.length);
}

export function renderCoverageText(coverage: Coverage): string {
  const counted = COVERAGE_LABELS.filter((label) => coverage[label] > 0).map((label) => `${label} ${coverage[label]}`);
  const named = coverage.items
    .filter((item) => item.label !== "holds")
    .map((item) => {
      const mark = markOf(item.label === "stale" ? "open" : item.label);
      return `${mark} ${item.item} · ${item.label}${item.reason === null ? "" : ` (${item.reason})`} · ${item.short}`;
    });
  const elsewhere =
    coverage.elsewhere === undefined
      ? []
      : [
          `${coverage.elsewhere} ${coverage.elsewhere === 1 ? "claim" : "claims"} over other repositories left out: run from a checkout of one to list its own.`,
        ];
  return [
    counted.length === 0 ? `${coverage.template} has no claims` : counted.join(" · "),
    ...named,
    ...elsewhere,
  ].join("\n");
}

export interface TemplateCoverageInput {
  readonly template: string;
}

/** `template.coverage@1`: how a template's claims stand, read from their latest receipts and never
 * performed. */
export const templateCoverage: OperationDescriptor<TemplateCoverageInput, Coverage> = {
  id: "template.coverage",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["template"],
    properties: { template: { type: "string", minLength: 1 } },
  },
  output: COVERAGE_OUTPUT_SCHEMA,
  effect: "read",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "no-such-record"],
  documentation: "Counts how an installed claim template's claims stand, naming each item that does not hold.",
  cli: {
    group: "template",
    verb: "coverage",
    positional: ["template"],
    flags: [],
    describe: "count a template's claims that hold, fail, read stale or stay open, naming each that does not hold",
  },
  renderText: renderCoverageText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    return coverageNow(opened, claimTemplateFor(input.template, readClaimTemplates(opened.index)), "recorded");
  },
};
