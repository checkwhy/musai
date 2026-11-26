import type { FoldRefusal, IndexDb, IndexedContribution } from "@musai/fold";
import { canonicalBytes, isPlainObject, KernelError, type RecordId, SchemaCompiler } from "@musai/records";
import { kernelPoint } from "../rule/envelope.js";
import { onFirstUse } from "./on-first-use.js";

/** Raised when a `claim-template` cannot stand, or a caller names one none declares. */
export class ClaimTemplateRefusedError extends KernelError {
  constructor(message: string, about: readonly string[], reason: "invalid-input" | "no-such-record") {
    super({ reason, detail: message, about });
    this.name = "ClaimTemplateRefusedError";
  }
}

export type TemplateSelector =
  | { readonly glob: string }
  | { readonly query: string }
  | { readonly list: readonly string[] };

/** A claim as a template drafts it, before `$item` is replaced. */
export interface TemplateClaim {
  readonly type: string;
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly canonical: unknown;
  readonly rendering: string;
  readonly about?: readonly string[];
}

export interface ClaimTemplate {
  readonly id: string;
  readonly version: string;
  readonly moduleName: string;
  readonly moduleRecord: RecordId;
  readonly over: TemplateSelector;
  readonly claim: TemplateClaim;
  /** What each item's run reads beside the tree, spelled as `check --input`, with `$item`. */
  readonly inputs: readonly string[];
}

/** One item's claim, every condition a string, as a claim record carries it. */
export interface ItemClaim {
  readonly type: string;
  readonly conditions: Readonly<Record<string, string>>;
  readonly canonical: unknown;
  readonly rendering: string;
  readonly about: readonly string[];
}

export const TEMPLATE_CONDITION = "template";
export const ITEM_CONDITION = "item";
/** Set on the successor that retires a claim whose item left the set, naming what witnessed it. */
export const VANISHED_CONDITION = "vanished";

const KERNEL_CONDITIONS: readonly string[] = [TEMPLATE_CONDITION, ITEM_CONDITION, VANISHED_CONDITION];

const ITEM = "$item";

const schemas = new SchemaCompiler();

const templateOperand = onFirstUse(() =>
  schemas.compile<
    Omit<ClaimTemplate, "id" | "version" | "moduleName" | "moduleRecord" | "inputs"> & {
      readonly inputs?: readonly string[];
    }
  >(kernelPoint("claim-template")!.input as Record<string, unknown> | boolean),
);

function namesItem(value: unknown): boolean {
  if (typeof value === "string") {
    return value.includes(ITEM);
  }
  if (Array.isArray(value)) {
    return value.some(namesItem);
  }
  return isPlainObject(value) && Object.values(value).some(namesItem);
}

function withItem(value: unknown, item: string): unknown {
  if (typeof value === "string") {
    return value.replaceAll(ITEM, item);
  }
  if (Array.isArray(value)) {
    return value.map((each) => withItem(each, item));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, withItem(each, item)]));
  }
  return value;
}

function canonicalText(value: unknown): string {
  return new TextDecoder().decode(canonicalBytes(value));
}

export function claimTemplateFromRow(row: IndexedContribution): ClaimTemplate {
  const { entry } = row;
  const validate = templateOperand();
  if (!validate(entry.input)) {
    throw new ClaimTemplateRefusedError(
      `refusing to register ${entry.id}: a claim template's input must name what it expands over and the claim it drafts for each item: ${schemas.errorsText(validate.errors ?? [], { dataVar: "template" })}`,
      [entry.id],
      "invalid-input",
    );
  }
  const { over, claim, inputs = [] } = entry.input;
  const reserved = KERNEL_CONDITIONS.filter((key) => Object.hasOwn(claim.conditions, key));
  if (reserved.length > 0) {
    throw new ClaimTemplateRefusedError(
      `refusing to register ${entry.id}: its claim's conditions carry ${reserved.join(", ")}, which the kernel writes on every claim a template mints`,
      [entry.id, ...reserved],
      "invalid-input",
    );
  }
  if (!namesItem(claim.conditions)) {
    throw new ClaimTemplateRefusedError(
      `refusing to register ${entry.id}: no condition of its claim names ${ITEM}, so every item would draft one claim at one slot`,
      [entry.id],
      "invalid-input",
    );
  }
  return {
    id: entry.id,
    version: entry.version,
    moduleName: row.moduleName,
    moduleRecord: row.moduleRecord,
    over,
    claim,
    inputs,
  };
}

/** The templates that stand, and one refusal per declaration that cannot. */
export interface ClaimTemplateDeclarations {
  readonly templates: readonly ClaimTemplate[];
  readonly refused: readonly FoldRefusal[];
}

/** Every declared template, read from manifests in the fold, so no module code runs. */
export function readClaimTemplates(index: IndexDb): ClaimTemplateDeclarations {
  const templates: ClaimTemplate[] = [];
  const refused: FoldRefusal[] = [];
  for (const row of index.contributionsOf("claim-template")) {
    try {
      templates.push(claimTemplateFromRow(row));
    } catch (error) {
      if (!(error instanceof ClaimTemplateRefusedError)) {
        throw error;
      }
      refused.push({
        name: row.entry.id,
        contributionId: row.entry.id,
        moduleRecord: row.moduleRecord,
        version: row.entry.version,
        reason: error.detail,
        settled: true,
      });
    }
  }
  return { templates, refused };
}

/** The template `id` names; a refused one is refused by its own reason. */
export function claimTemplateFor(id: string, declarations: ClaimTemplateDeclarations): ClaimTemplate {
  const held = declarations.templates.find((template) => template.id === id);
  if (held !== undefined) {
    return held;
  }
  const refused = declarations.refused.find((refusal) => refusal.name === id);
  if (refused !== undefined) {
    throw new ClaimTemplateRefusedError(refused.reason, [id], "invalid-input");
  }
  const installed = declarations.templates.map((template) => template.id).sort();
  throw new ClaimTemplateRefusedError(
    `no installed module declares a claim template ${id}; the templates installed here: ${installed.join(", ") || "none"}`,
    [id],
    "no-such-record",
  );
}

/** `$item` replaced in every string, a condition that is not a string spelled as RFC 8785 text,
 * and the template and the item added as conditions. */
export function claimForItem(template: ClaimTemplate, item: string): ItemClaim {
  const conditions: Record<string, string> = {};
  for (const [key, value] of Object.entries(template.claim.conditions)) {
    const replaced = withItem(value, item);
    conditions[key] = typeof replaced === "string" ? replaced : canonicalText(replaced);
  }
  conditions[TEMPLATE_CONDITION] = template.id;
  conditions[ITEM_CONDITION] = item;
  return {
    type: template.claim.type,
    conditions,
    canonical: withItem(template.claim.canonical, item),
    rendering: withItem(template.claim.rendering, item) as string,
    about: withItem(template.claim.about ?? [], item) as string[],
  };
}

/** The inputs one item's run reads, `$item` replaced in each. */
export function inputsForItem(template: ClaimTemplate, item: string): readonly string[] {
  return [...new Set(template.inputs.map((spec) => spec.replaceAll(ITEM, item)))];
}
