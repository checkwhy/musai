import { isDeepStrictEqual } from "node:util";
import { type OperationContext, openWorkspace } from "@musai/api-core";
import {
  type ClaimRecord,
  type PerformedRunRecord,
  type RunRecipe,
  revertedOf,
  TREE_SUBSTRATE_URI,
} from "@musai/records";
import type { LabelledClaim } from "./claim.js";
import { CHECK_CLAIM_TYPE, type Family, familyMembers, namesHere } from "./claim-ref.js";
import { DECLARATIVE_RULE } from "./core.js";
import { sentenceFamily } from "./near-claims.js";

/** The condition a family member names its control's target by. */
export const CONTROL_CONDITION = "control";

/** What the control answered, and the sentence that says it. */
export interface ControlAnswer {
  readonly target: string;
  readonly expects: "holds" | "fails";
  readonly answered: "holds" | "fails" | "undecided";
  readonly exitCode: number | null;
  readonly sentence: string;
}

export const CONTROL_ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["target", "expects", "answered", "exitCode", "sentence"],
  properties: {
    target: { type: "string" },
    expects: { enum: ["holds", "fails"] },
    answered: { enum: ["holds", "fails", "undecided"] },
    exitCode: { type: ["integer", "null"] },
    sentence: { type: "string" },
  },
} as const;

/** The members a name calls a family by: those made over targets under it, else the claims whose
 * sentence is it followed by " on <target>", over one place; `null` for a claim or no family. */
export async function familyNamed(context: OperationContext, named: string): Promise<Family | null> {
  using opened = await openWorkspace(context);
  if (opened.index.claimSlotsRendering(CHECK_CLAIM_TYPE, named).length > 0 || opened.index.claimAtSlot(named)) {
    return null;
  }
  const names = await namesHere(opened);
  const family = familyMembers(opened.index, named, names);
  if (family.members.length > 0) {
    return family;
  }
  const bySentence = sentenceFamily(opened.index, named, names);
  return bySentence.members.length === 0 ? null : bySentence;
}

/** A family holds where every member holds, is open where any is, and fails otherwise. */
export function familyLabel(labels: readonly ("holds" | "fails" | "open")[]): "holds" | "fails" | "open" {
  if (labels.includes("open")) {
    return "open";
  }
  return labels.every((label) => label === "holds") ? "holds" : "fails";
}

/** What the control answered, read from its receipt beside the member's own run. */
function controlAnswer(
  target: string,
  expects: "holds" | "fails",
  run: PerformedRunRecord | undefined,
  beside: PerformedRunRecord | undefined,
  reverted: boolean,
): ControlAnswer {
  const exitCode = run?.observation.exitCode ?? null;
  const answered =
    run === undefined || run.observation.timedOut === true
      ? "undecided"
      : exitCode === 0
        ? "holds"
        : exitCode === 1
          ? "fails"
          : "undecided";
  const said = { holds: "yes", fails: "no", undecided: "nothing it could decide" }[answered];
  const exit = exitCode === null ? "" : ` (exit ${exitCode})`;
  const verdict =
    answered === expects
      ? ", as it should"
      : answered === "undecided"
        ? ", so nothing backs this target's answer"
        : `, where it should answer ${expects === "holds" ? "yes" : "no"}, so nothing shows the command tells ${reverted ? "the change" : "the two"} apart${unchanged(run, beside)}`;
  const on = reverted ? `the same command with ${target}` : `the control, the same command on ${target},`;
  return {
    target,
    expects,
    answered,
    exitCode,
    sentence: `${on} answered ${said}${exit}${verdict}${olderThan(run, beside)}`,
  };
}

/** Says where the control stood on the very tree the check did, so its paths held no change. */
function unchanged(control: PerformedRunRecord | undefined, own: PerformedRunRecord | undefined): string {
  const tree = (run: PerformedRunRecord | undefined) =>
    run?.observation.resolved.find((resolved) => resolved.digest?.gitTree !== undefined)?.digest?.gitTree;
  const held = tree(control);
  return held === undefined || held !== tree(own)
    ? ""
    : "; its tree is the check's own, so the run saw no change in those paths: name the base the change was made from, or paths the command reads";
}

/** Says when the control last ran, where that was before the target's own run began, so its answer
 * was not given beside the verdict it sits under. */
function olderThan(control: PerformedRunRecord | undefined, own: PerformedRunRecord | undefined): string {
  const ran = control?.observation.finishedAt;
  const began = own?.observation.startedAt;
  return ran === undefined || began === undefined || ran >= began
    ? ""
    : `; that answer is from its run at ${ran}, before this target's run at ${began}, and the control did not run again with it`;
}

/** A member's control as its claim names it and its last evaluation read it, else `undefined`. */
export function memberControl(labelled: LabelledClaim): ControlAnswer | undefined {
  const conditions = (labelled.indexed.record as ClaimRecord).conditions;
  const target = conditions[CONTROL_CONDITION];
  const declared = conditions[DECLARATIVE_RULE];
  if (typeof target !== "string" || typeof declared !== "string") {
    return undefined;
  }
  const { recipes, expectations } = JSON.parse(declared) as {
    recipes: { name: string; recipe: unknown }[];
    expectations: { recipe?: string; value?: number }[];
  };
  const value = expectations.find((expectation) => expectation.recipe === "control")?.value;
  const recipeNamed = (wanted: string) => recipes.find(({ name }) => name === wanted)?.recipe;
  // A recorded evaluation lists its runs by id, so each run is found by its recipe.
  const runOf = (wanted: string) =>
    (labelled.ruleRuns ?? [])
      .filter(({ record }) => isDeepStrictEqual(record.recipe, recipeNamed(wanted)))
      .map(({ record }) => record)
      .reduce<PerformedRunRecord | undefined>(
        (latest, run) =>
          latest === undefined || (run.observation.startedAt ?? "") > (latest.observation.startedAt ?? "")
            ? run
            : latest,
        undefined,
      );
  const tree = (recipeNamed("control") as RunRecipe | undefined)?.substrates.find(
    (substrate) => substrate.uri === TREE_SUBSTRATE_URI,
  );
  return controlAnswer(
    target,
    value === 0 ? "holds" : "fails",
    runOf("control"),
    runOf("check"),
    revertedOf(tree) !== undefined,
  );
}

/** Pure: a family's sentence as a reader sees it, `{target}` filled with its one target, or with
 * the list of its targets. */
export function familyHeading(statement: string, targets: readonly string[]): string {
  const filling = targets.length === 1 ? targets[0]! : `each of ${targets.join(", ")}`;
  return statement.replaceAll("{target}", filling);
}
