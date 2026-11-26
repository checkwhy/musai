import { instantOf, narrowerThan, type Scope, type Timestamp } from "@musai/records";
import { kernel, plain, Session, type Value } from "@musai/stave";
import type { Argument } from "./ordering.js";
import type { CheckedAuthority } from "./rulings.js";

export interface AttackEdge {
  readonly attacker: string;
  readonly target: string;
}

export type AttackGraph = readonly AttackEdge[];

/** A ruling as the status program weighs it: its tier, its time and its verdict. */
export interface ProgramRuling {
  readonly id: string;
  readonly claim: string;
  readonly authority: CheckedAuthority;
  readonly decidedAt: Timestamp;
  readonly verdict: "holds" | "fails";
}

export interface StatusGraph {
  readonly claims: readonly { readonly id: string; readonly supports: readonly string[] }[];
  readonly arguments: ReadonlyMap<string, Argument>;
  readonly attacks: AttackGraph;
  readonly rulings: readonly ProgramRuling[];
}

export type RulingRead =
  | { readonly outcome: "decided"; readonly winner: string; readonly verdict: "holds" | "fails" }
  | { readonly outcome: "contested"; readonly tied: readonly [string, string] };

/** What the kernel's status program answers over one graph. */
export interface StatusRead {
  readonly status: (claim: string) => "holds" | "fails" | "open";
  readonly label: (node: string) => "in" | "out" | "undec";
  readonly defeatedBy: (node: string) => string | null;
  readonly leading: (claim: string) => readonly string[];
  readonly ruling: (claim: string) => RulingRead | null;
}

const TIERS: Readonly<Record<string, number>> = { floor: 0, person: 1, policy: 2, delegate: 3 };

/** Reads a claim graph as statements under the kernel vocabulary, so status is its well-founded
 * model; ids become names in their sorted order, since the program breaks ties by name. */
export function readStatus(graph: StatusGraph): StatusRead {
  const claimIds = new Set(graph.claims.map((claim) => claim.id));
  const nodes = [
    ...new Set([
      ...graph.arguments.keys(),
      ...claimIds,
      ...graph.attacks.flatMap((attack) => [attack.attacker, attack.target]),
    ]),
  ].sort();
  const nameOf = new Map(nodes.map((id, index) => [id, "n" + String(index).padStart(6, "0")]));
  const rulingIds = [...new Set(graph.rulings.map((ruling) => ruling.id))].sort();
  const rulingName = new Map(rulingIds.map((id, index) => [id, "r" + String(index).padStart(6, "0")]));
  const idOf = new Map([...nameOf, ...rulingName].map(([id, name]) => [name, id]));
  const scopes: Scope[] = [];
  const scopeName = (scope: Scope): string => {
    const key = JSON.stringify(scope);
    let index = scopes.findIndex((known) => JSON.stringify(known) === key);
    if (index < 0) {
      index = scopes.push(scope) - 1;
    }
    return "s" + String(index);
  };
  const lines: string[] = ["uses musai.kernel@1", "in workspace(w)"];
  const node = (id: string): string => nameOf.get(id) as string;
  for (const [id, argument] of graph.arguments) {
    lines.push(`  evidence-kind(${node(id)}) = ${argument.evidenceKind}`);
    lines.push(`  scope-of(${node(id)}) = ${scopeName(argument.scope)}`);
    lines.push(`  weight(${node(id)}) = ${argument.declaredWeight}`);
  }
  for (const claim of graph.claims) {
    lines.push(`  claim(${node(claim.id)})`);
    for (const support of claim.supports) {
      lines.push(`  supports(${node(support)}, ${node(claim.id)})`);
    }
  }
  for (const attack of graph.attacks) {
    const relation = claimIds.has(attack.target) ? "attacks" : "challenges";
    lines.push(`  ${relation}(${node(attack.attacker)}, ${node(attack.target)})`);
  }
  for (const ruling of graph.rulings) {
    if (TIERS[ruling.authority] === undefined) {
      throw new RangeError(`not an authority the ordering ranks: ${String(ruling.authority)}`);
    }
    const name = rulingName.get(ruling.id) as string;
    lines.push(`  rules-on(${name}, ${node(ruling.claim)})`);
    lines.push(`  verdict(${name}) = ${ruling.verdict}`);
    lines.push(`  tier(${name}) = ${TIERS[ruling.authority]}`);
    lines.push(`  decided-at(${name}) = ${instantOf(ruling.decidedAt)}`);
  }
  lines.push(...scopes.map((_, index) => `  s${index} is scope`));
  const scopeOf = (value: Value): Scope => scopes[Number(plain(value).slice(1))] as Scope;
  const session = new Session([kernel], [{ file: "claims.stave", text: lines.join("\n") + "\n" }], {
    functions: new Map([
      [
        "musai.kernel/scope-narrower",
        ([a, b]: readonly Value[]) => String(narrowerThan(scopeOf(a as Value), scopeOf(b as Value))),
      ],
    ]),
  });
  const failed = session.types.find((finding) => finding.severity === "error");
  if (failed !== undefined) {
    throw new RangeError(`the status program refused a claim graph: ${failed.text}`);
  }
  const rows = (query: string): string[][] =>
    session.view(query, []).map(({ row }) => row.map((value) => idOf.get(plain(value)) ?? plain(value)));
  const accepted = new Set(rows("in-nodes").map(([id]) => id as string));
  const defeaters = new Map<string, string>();
  for (const [target, by] of rows("out-nodes").sort(([, a], [, b]) => ((a as string) < (b as string) ? -1 : 1))) {
    if (!defeaters.has(target as string)) {
      defeaters.set(target as string, by as string);
    }
  }
  const grouped = (query: string): Map<string, string[]> => {
    const by = new Map<string, string[]>();
    for (const [claim, member] of rows(query)) {
      by.set(claim as string, [...(by.get(claim as string) ?? []), member as string].sort());
    }
    return by;
  };
  const leading = grouped("leading");
  const latest = grouped("latest-rulings");
  const dissents = grouped("dissents");
  const split = new Set(rows("splits").map(([claim]) => claim as string));
  const verdictOf = new Map(graph.rulings.map((ruling) => [ruling.id, ruling.verdict]));
  return {
    status: (claim) => session.truth(`status(${node(claim)})`) as "holds" | "fails" | "open",
    label: (id) => (accepted.has(id) ? "in" : defeaters.has(id) ? "out" : "undec"),
    defeatedBy: (id) => defeaters.get(id) ?? null,
    leading: (claim) => leading.get(claim) ?? [],
    ruling: (claim) => {
      const winner = latest.get(claim)?.[0];
      if (winner === undefined) {
        return null;
      }
      return split.has(claim)
        ? { outcome: "contested", tied: [winner, dissents.get(claim)?.[0] as string] }
        : { outcome: "decided", winner, verdict: verdictOf.get(winner) as "holds" | "fails" };
    },
  };
}
