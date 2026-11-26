import { isRecordId, type RecordId } from "../canonical/canonicalize.js";
import type { Conditions, ConditionValue } from "../conditions/condition-value.js";

/** The condition naming the rule contribution that judges an invariance claim. */
export const INVARIANCE_RULE_KEY = "rule";

/** The condition naming the receipt an invariance claim defends. */
export const DEFENDS_KEY = "defends";

/** The condition naming the moves the defence covers, one per subject. */
export const COVERS_KEY = "covers";

/** One move of one subject, from the reading the receipt cites to a later one: a minted reading by
 * id, the whole tree, which the kernel compares without minting, by its git digest. */
export interface Move {
  readonly from: string;
  readonly to: string;
}

export interface Coverage {
  readonly moves: readonly Move[];
}

export interface Invariance {
  readonly rule: string;
  readonly defends: RecordId;
  readonly covers: Coverage;
}

/** A git tree's object id under SHA-1 or SHA-256, the value a whole-tree reading holds. */
const GIT_TREE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function pairOf({ from, to }: Move): string {
  return `${from} ${to}`;
}

/** Orders strings by UTF-16 code unit, the order every listing that must spell alike sorts by. */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One move is a range and several a set of `<from> <to>` pairs in code-unit order, so a coverage
 * has one spelling. */
function coverageCondition({ moves }: Coverage): ConditionValue {
  const pairs = [...new Set(moves.map(pairOf))].sort(byCodeUnit);
  if (pairs.length === 1) {
    return { kind: "range", from: moves[0]!.from, to: moves[0]!.to };
  }
  return { kind: "set", values: pairs };
}

/** The conditions an invariance claim carries, in the one spelling `parseInvariance` admits. */
export function invarianceConditions(invariance: Invariance): Conditions {
  const conditions: Conditions = {
    [INVARIANCE_RULE_KEY]: invariance.rule,
    [DEFENDS_KEY]: invariance.defends,
    [COVERS_KEY]: coverageCondition(invariance.covers),
  };
  const parsed = parseInvariance(conditions)!;
  if (!parsed.ok) {
    throw new RangeError(parsed.error);
  }
  return conditions;
}

function moveRefusal({ from, to }: Move): string | null {
  if (from === to) {
    return `${COVERS_KEY} moves each subject from one reading to another`;
  }
  const bothIds = isRecordId(from) && isRecordId(to);
  return bothIds || (GIT_TREE.test(from) && GIT_TREE.test(to))
    ? null
    : `${COVERS_KEY} names a move's two readings by id, or both as whole-tree git digests`;
}

function parseCoverage(
  value: ConditionValue | undefined,
): { readonly ok: true; readonly covers: Coverage } | { readonly ok: false; readonly error: string } {
  let moves: Move[];
  if (typeof value !== "string" && value?.kind === "range") {
    moves = [{ from: value.from, to: value.to }];
  } else if (typeof value !== "string" && value?.kind === "set") {
    const { values } = value;
    const sorted = values.every((entry, index) => index === 0 || byCodeUnit(values[index - 1]!, entry) < 0);
    if (values.length < 2 || !sorted) {
      return { ok: false, error: `${COVERS_KEY} as a set lists two moves or more, once each, in code-unit order` };
    }
    moves = [];
    for (const pair of values) {
      const [from, to, ...rest] = pair.split(" ");
      if (from === undefined || to === undefined || rest.length > 0) {
        return { ok: false, error: `${COVERS_KEY} spells each move in a set as "<from> <to>"` };
      }
      moves.push({ from, to });
    }
  } else {
    return { ok: false, error: `${COVERS_KEY} is one move as a range, or several as a set of "<from> <to>" pairs` };
  }
  const refusal = moves.map(moveRefusal).find((found) => found !== null);
  return refusal === undefined ? { ok: true, covers: { moves } } : { ok: false, error: refusal };
}

/** What an invariance claim's conditions state, `null` for a claim naming no defence, or why the
 * conditions do not state one. */
export function parseInvariance(
  conditions: Readonly<Conditions>,
): { readonly ok: true; readonly invariance: Invariance } | { readonly ok: false; readonly error: string } | null {
  if (!(DEFENDS_KEY in conditions) && !(COVERS_KEY in conditions)) {
    return null;
  }
  const rule = conditions[INVARIANCE_RULE_KEY];
  if (typeof rule !== "string" || rule.length === 0) {
    return { ok: false, error: `an invariance claim names the rule contribution judging it at ${INVARIANCE_RULE_KEY}` };
  }
  const defends = conditions[DEFENDS_KEY];
  if (!isRecordId(defends)) {
    return { ok: false, error: `${DEFENDS_KEY} names the receipt defended by its record id` };
  }
  const covers = parseCoverage(conditions[COVERS_KEY]);
  if (!covers.ok) {
    return covers;
  }
  return { ok: true, invariance: { rule, defends, covers: covers.covers } };
}
