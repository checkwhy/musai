import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANY_SCOPE,
  exactDecimal,
  point,
  REASON_PRECEDENCE,
  type ReasonClass,
  reasonPrecedence,
  type Scope,
  timestamp,
} from "@musai/records";
import { type Role, type RoleMatrix, roleMatrix } from "@musai/trust";
import { describe, expect, test } from "vitest";
import { type EvaluateClaim, type EvaluateRuling, evaluate } from "../src/claims/evaluate.js";
import type { Argument } from "../src/claims/ordering.js";
import type { AttackGraph } from "../src/claims/program.js";
import { type FloorRuling, floorFrom, type RulingAuthority } from "../src/claims/rulings.js";
import type { ClaimStatus } from "../src/claims/status.js";

const CYCLES_FIXTURES_DIR = fileURLToPath(new URL("./fixtures/cycles", import.meta.url));

function receipt(id: string, scope: Scope = ANY_SCOPE, weight = "1"): Argument {
  return { id, evidenceKind: "receipt", scope, declaredWeight: exactDecimal(weight) };
}

/** Alice as owner, for tests that need a checked ruling without exercising the matrix. */
const OWNER_MATRIX: RoleMatrix = roleMatrix(
  [],
  [{ principal: "alice@example.com", role: "owner", scope: ANY_SCOPE }],
  "deadbeef",
);

interface TestClaim extends EvaluateClaim {
  readonly rulings?: readonly Omit<EvaluateRuling, "claim">[];
}

function claimOf(id: string, supports: readonly string[], extra: Partial<TestClaim> = {}): TestClaim {
  return { id, applicable: true, overBudget: false, supportingArgumentIds: supports, ...extra };
}

/** A claim standing on itself, as a node every attack in the graph may reach. */
function selfReferentialClaim(id: string, extra: Partial<TestClaim> = {}): TestClaim {
  return claimOf(id, [id], extra);
}

function ruling(
  id: string,
  verdict: "holds" | "fails",
  reads: readonly string[] = [],
  currentIds: readonly string[] = [],
): Omit<EvaluateRuling, "claim"> {
  return {
    id,
    principal: "alice@example.com",
    scope: ANY_SCOPE,
    authority: "person",
    decidedAt: timestamp("2026-01-01T00:00:00.000Z"),
    verdict,
    reads,
    currentIds,
    matrix: OWNER_MATRIX,
  };
}

/** Each claim's status over arguments that are all receipts, so every attack defeats. */
function labelled(
  claims: readonly TestClaim[],
  attacks: AttackGraph = [],
  args: ReadonlyMap<string, Argument> = new Map(),
): ReadonlyMap<string, ClaimStatus> {
  const nodes = new Map(args);
  for (const id of [...claims.flatMap((claim) => [claim.id, ...claim.supportingArgumentIds])]) {
    if (!nodes.has(id)) {
      nodes.set(id, receipt(id));
    }
  }
  const { statuses } = evaluate({
    claims,
    arguments: nodes,
    attacks,
    rulings: claims.flatMap((claim) => (claim.rulings ?? []).map((each) => ({ ...each, claim: claim.id }))),
    floor: null,
  });
  return new Map(statuses.map((entry) => [entry.id, entry.status]));
}

/** A floor from a fixture configuration, for tests that do not exercise `floorFrom` itself. */
function fixtureFloor(verdict: "holds" | "fails"): FloorRuling {
  return floorFrom({ commit: "deadbeef", values: { floor: { verdict } } })!;
}

describe("the grounded labelling over a bare graph", () => {
  test("an empty graph labels nothing", () => {
    const { labelling } = evaluate({ claims: [], arguments: new Map(), attacks: [], rulings: [], floor: null });
    expect(labelling.labels.size).toBe(0);
    expect(labelling.witnesses.size).toBe(0);
  });

  test("a single unattacked node is labelled in", () => {
    const { labelling } = evaluate({
      claims: [],
      arguments: new Map([["only", receipt("only")]]),
      attacks: [],
      rulings: [],
      floor: null,
    });
    expect(labelling.labels.get("only")).toBe("in");
  });
});

describe("cycles leave every member open with reason cycle", () => {
  test("a claim that attacks itself is open with reason cycle", () => {
    const statuses = labelled([selfReferentialClaim("a")], [{ attacker: "a", target: "a" }]);
    expect(statuses.get("a")).toEqual({ label: "open", reason: "cycle", comparison: expect.any(Object) });
  });

  test("a two-node mutual attack leaves both open with reason cycle", () => {
    const statuses = labelled(
      ["a", "b"].map((id) => selfReferentialClaim(id)),
      [
        { attacker: "a", target: "b" },
        { attacker: "b", target: "a" },
      ],
    );
    for (const id of ["a", "b"]) {
      expect(statuses.get(id)).toMatchObject({ label: "open", reason: "cycle" });
    }
  });

  test("a three-node cycle leaves all three open with reason cycle", () => {
    const statuses = labelled(
      ["a", "b", "c"].map((id) => selfReferentialClaim(id)),
      [
        { attacker: "a", target: "b" },
        { attacker: "b", target: "c" },
        { attacker: "c", target: "a" },
      ],
    );
    for (const id of ["a", "b", "c"]) {
      expect(statuses.get(id)).toMatchObject({ label: "open", reason: "cycle" });
    }
  });

  test("a four-node cycle leaves all four open with reason cycle", () => {
    const statuses = labelled(
      ["a", "b", "c", "d"].map((id) => selfReferentialClaim(id)),
      [
        { attacker: "a", target: "b" },
        { attacker: "b", target: "c" },
        { attacker: "c", target: "d" },
        { attacker: "d", target: "a" },
      ],
    );
    for (const id of ["a", "b", "c", "d"]) {
      expect(statuses.get(id)).toMatchObject({ label: "open", reason: "cycle" });
    }
  });

  test("shuffled node and attack orderings over one cycle leave the same members open", () => {
    const ids = ["a", "b", "c"];
    const attacks = [
      { attacker: "a", target: "b" },
      { attacker: "b", target: "c" },
      { attacker: "c", target: "a" },
    ];
    for (let attempt = 0; attempt < 20; attempt++) {
      const shuffled = [...ids].sort(() => Math.random() - 0.5);
      const statuses = labelled(
        shuffled.map((id) => selfReferentialClaim(id)),
        [...attacks].sort(() => Math.random() - 0.5),
      );
      const members = [...statuses.entries()]
        .filter(([, status]) => status.label === "open" && status.reason === "cycle")
        .map(([id]) => id)
        .sort();
      expect(members).toEqual(ids);
    }
  });
});

describe("the reasons the labelling alone cannot produce", () => {
  test("a claim with no evidence and no attacks is open with reason no-evidence", () => {
    expect(labelled([claimOf("a", [])]).get("a")).toEqual({
      label: "open",
      reason: "no-evidence",
      comparison: expect.any(Object),
    });
  });

  test("two supporting arguments equal at every ordering step corroborate: the claim holds, beating neither", () => {
    expect(labelled([claimOf("claim", ["arg-1", "arg-2"])]).get("claim")).toEqual({
      label: "holds",
      comparison: { winner: "arg-1", rival: null, via: "receipt", corroborated: ["arg-2"] },
    });
  });

  test("an inapplicable claim is open with reason inapplicable regardless of its evidence", () => {
    expect(labelled([claimOf("claim", ["arg-1"], { applicable: false })]).get("claim")).toEqual({
      label: "open",
      reason: "inapplicable",
      comparison: expect.any(Object),
    });
  });

  test("a claim whose winning ruling is stale reads the ruling's verdict, flagged decided on stale evidence", () => {
    const winning = ruling("sha256:ruling", "holds", ["sha256:evidence-the-ruling-saw"], ["sha256:since-replaced"]);
    expect(labelled([claimOf("claim", ["arg-1"], { rulings: [winning] })]).get("claim")).toEqual({
      label: "holds",
      comparison: expect.any(Object),
      decidedOnStaleEvidence: true,
    });
  });

  test("two rulings tied in authority leave the claim open with reason contested-authority", () => {
    const rulings = [ruling("sha256:one", "holds"), ruling("sha256:two", "fails")];
    expect(labelled([claimOf("claim", ["arg-1"], { rulings })]).get("claim")).toEqual({
      label: "open",
      reason: "contested-authority",
      comparison: expect.any(Object),
    });
  });

  test("a claim over budget is open with reason over-budget", () => {
    expect(labelled([claimOf("claim", [], { overBudget: true })]).get("claim")).toEqual({
      label: "open",
      reason: "over-budget",
      comparison: expect.any(Object),
    });
  });

  test("a decided ruling that disagrees with a decided receipt applies its own verdict", () => {
    const rulings = [ruling("sha256:ruling", "fails")];
    expect(labelled([claimOf("claim", ["arg-1"], { rulings })]).get("claim")).toEqual({
      label: "fails",
      comparison: expect.any(Object),
    });
  });
});

describe("reasonPrecedence", () => {
  test("the fixed order puts what was never attempted first, a read outside the inputs before a lapsed or moved one, then one not re-read, then a run that could not decide, and no-evidence last", () => {
    expect(REASON_PRECEDENCE).toEqual([
      "forked-slot",
      "inapplicable",
      "over-budget",
      "cycle",
      "contested-authority",
      "undeclared-read",
      "expired",
      "stale",
      "unmeasured",
      "undecided",
      "no-evidence",
    ]);
  });

  test("a claim whose run could not decide reads open as undecided, not as having no evidence", () => {
    const statuses = labelled([selfReferentialClaim("crashed", { undecided: true })]);
    expect(statuses.get("crashed")).toMatchObject({ label: "open", reason: "undecided" });
  });

  test("a claim whose reading outlived its window reads open as expired, not stale, whatever a ruling decides", () => {
    const statuses = labelled([
      selfReferentialClaim("lapsed", { expired: true, rulings: [ruling("ruling", "holds")] }),
    ]);
    expect(statuses.get("lapsed")).toMatchObject({ label: "open", reason: "expired" });
  });

  test("when three classes apply to one claim, the earliest in the fixed precedence is recorded", () => {
    expect(reasonPrecedence(new Set<ReasonClass>(["stale", "cycle", "no-evidence"]))).toBe("cycle");
  });

  test("a claim at a forked slot reads open, whatever a ruling on it decides", () => {
    const statuses = labelled([selfReferentialClaim("forked", { forked: true, rulings: [ruling("ruling", "holds")] })]);
    expect(statuses.get("forked")).toMatchObject({ label: "open", reason: "forked-slot" });
  });

  test("over-budget outranks every reason but forked-slot and inapplicable, asserted directly", () => {
    expect(
      reasonPrecedence(new Set<ReasonClass>(["over-budget", "cycle", "contested-authority", "stale", "no-evidence"])),
    ).toBe("over-budget");
    expect(reasonPrecedence(new Set<ReasonClass>(["inapplicable", "over-budget"]))).toBe("inapplicable");
  });

  test("supplying no applicable reason throws rather than silently falling back", () => {
    expect(() => reasonPrecedence(new Set())).toThrow();
  });
});

describe("constructing an open status with no reason fails at the type level", () => {
  test("the discriminated union refuses a bare open literal", () => {
    // @ts-expect-error an open ClaimStatus must carry a reason class
    const bareOpen: ClaimStatus = { label: "open", comparison: { winner: "(none)", rival: null, via: "no evidence" } };
    void bareOpen;
  });
});

describe("evaluate: determinism regardless of insertion order", () => {
  test("two evaluations of the same graph in reversed insertion order produce byte-identical serialized output", () => {
    const claimA: EvaluateClaim = {
      id: "claim-a",
      applicable: true,
      overBudget: false,
      supportingArgumentIds: ["arg-a1", "arg-a2"],
    };
    const claimB: EvaluateClaim = {
      id: "claim-b",
      applicable: true,
      overBudget: false,
      supportingArgumentIds: ["arg-b1"],
    };

    const argsForward = new Map<string, Argument>([
      ["arg-a1", receipt("arg-a1", point("x"))],
      ["arg-a2", receipt("arg-a2", ANY_SCOPE)],
      ["arg-b1", receipt("arg-b1")],
      [
        "challenger",
        { id: "challenger", evidenceKind: "agent-judgment", scope: ANY_SCOPE, declaredWeight: exactDecimal("1") },
      ],
    ]);
    const argsReversed = new Map([...argsForward.entries()].reverse());

    const attacks = [{ attacker: "challenger", target: "arg-b1" }];

    const forward = evaluate({
      claims: [claimA, claimB],
      arguments: argsForward,
      attacks,
      rulings: [],
      floor: null,
    });
    const reversed = evaluate({
      claims: [claimB, claimA],
      arguments: argsReversed,
      attacks: [...attacks].reverse(),
      rulings: [],
      floor: null,
    });

    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
  });
});

describe("evaluate: the role matrix and the trust branch's floor gate a ruling's path to a status, not just the checker in isolation", () => {
  const claimId = "claim";
  const argId = "arg-1";
  const args = new Map<string, Argument>([[argId, receipt(argId)]]);
  const claim: EvaluateClaim = { id: claimId, applicable: true, overBudget: false, supportingArgumentIds: [argId] };

  function statusFor(entries: ReturnType<typeof evaluate>["statuses"], id: string): ClaimStatus {
    const found = entries.find((entry) => entry.id === id);
    if (!found) {
      throw new Error(`no status computed for claim ${id}`);
    }
    return found.status;
  }

  test("two evaluations differing only in the matrix a ruling was made under reach different outcomes for the same claim and the same declared ruling", () => {
    const trustingMatrix = roleMatrix(
      [],
      [{ principal: "alice@example.com", role: "owner", scope: ANY_SCOPE }],
      "deadbeef",
    );
    const declared: EvaluateRuling = {
      id: "sha256:ruling",
      claim: claimId,
      principal: "alice@example.com",
      scope: ANY_SCOPE,
      authority: "person",
      decidedAt: timestamp("2026-01-01T00:00:00.000Z"),
      verdict: "fails",
      reads: [],
      currentIds: [],
      matrix: trustingMatrix,
    };

    const trusted = evaluate({
      claims: [claim],
      arguments: args,
      attacks: [],
      rulings: [declared],
      floor: null,
    });
    expect(statusFor(trusted.statuses, claimId).label).toBe("fails");

    // A matrix with no grant at all: nobody, including alice, holds any role.
    const noGrantMatrix: RoleMatrix = roleMatrix(
      [{ principals: "someone-else@example.com", certAuthority: false, keyType: "ssh-ed25519", key: "AAAA" }],
      [],
      "deadbeef",
    );
    expect(() =>
      evaluate({
        claims: [claim],
        arguments: args,
        attacks: [],
        rulings: [{ ...declared, matrix: noGrantMatrix }],
        floor: null,
      }),
    ).toThrow("alice@example.com holds no role beyond delegate and cannot rule as person");
  });

  test("two evaluations differing only in whether the configuration declares a floor produce different statuses for the same claim and the same ruling", () => {
    const trustingMatrix = roleMatrix(
      [],
      [{ principal: "alice@example.com", role: "owner", scope: ANY_SCOPE }],
      "deadbeef",
    );
    const declared: EvaluateRuling = {
      id: "sha256:ruling",
      claim: claimId,
      principal: "alice@example.com",
      scope: ANY_SCOPE,
      authority: "person",
      decidedAt: timestamp("2026-01-01T00:00:00.000Z"),
      verdict: "holds",
      reads: [],
      currentIds: [],
      matrix: trustingMatrix,
    };

    const withoutFloor = evaluate({
      claims: [claim],
      arguments: args,
      attacks: [],
      rulings: [declared],
      floor: null,
    });
    expect(statusFor(withoutFloor.statuses, claimId).label).toBe("holds");

    const floor = fixtureFloor("fails");
    const withFloor = evaluate({
      claims: [claim],
      arguments: args,
      attacks: [],
      rulings: [declared],
      floor,
    });
    expect(statusFor(withFloor.statuses, claimId).label).toBe("fails");
  });

  test("a ruling is held to its own current ids, whatever its claim's supporting arguments hold", () => {
    const trustingMatrix = roleMatrix(
      [],
      [{ principal: "alice@example.com", role: "owner", scope: ANY_SCOPE }],
      "deadbeef",
    );
    const ruled = (currentIds: readonly string[]) =>
      evaluate({
        claims: [claim],
        arguments: args,
        attacks: [],
        rulings: [
          {
            id: "sha256:ruling",
            claim: claimId,
            principal: "alice@example.com",
            scope: ANY_SCOPE,
            authority: "person",
            decidedAt: timestamp("2026-01-01T00:00:00.000Z"),
            verdict: "holds",
            reads: [argId],
            currentIds,
            matrix: trustingMatrix,
          },
        ],
        floor: null,
      });

    expect(statusFor(ruled([]).statuses, claimId)).toMatchObject({ label: "holds", decidedOnStaleEvidence: true });
    expect(statusFor(ruled([argId]).statuses, claimId)).not.toHaveProperty("decidedOnStaleEvidence");
  });
});

interface CycleFixtureRuling {
  readonly id: string;
  readonly principal: string;
  readonly authority: RulingAuthority;
  readonly decidedAt: string;
  readonly verdict: "holds" | "fails";
  readonly evidenceSnapshot?: readonly string[];
}

interface CycleFixtureGrant {
  readonly principal: string;
  readonly role: Role;
}

interface CycleFixture {
  readonly kind: "cycle" | "adversarial";
  readonly source: string;
  readonly description: string;
  readonly reasoning: string;
  readonly grants?: readonly CycleFixtureGrant[];
  readonly claims: readonly {
    readonly id: string;
    readonly supportingArgumentIds: readonly string[];
    readonly applicable?: boolean;
    readonly overBudget?: boolean;
    readonly stale?: boolean;
    readonly ruling?: CycleFixtureRuling;
  }[];
  readonly arguments: readonly {
    readonly id: string;
    readonly evidenceKind: Argument["evidenceKind"];
    readonly scope: Scope;
    readonly weight: string;
  }[];
  readonly attacks: readonly { readonly attacker: string; readonly target: string }[];
  readonly expected: Readonly<
    Record<
      string,
      {
        readonly label: "holds" | "fails" | "open";
        readonly reason?: ReasonClass;
        readonly winner?: string;
        readonly rival?: string | null;
        readonly corroborated?: readonly string[];
        readonly decidedOnStaleEvidence?: true;
      }
    >
  >;
}

async function runCycleFixtures(dir: string): Promise<void> {
  const entries = await readdir(dir);
  const fixtureFiles = entries.filter((entry) => entry.endsWith(".json")).sort();
  expect(fixtureFiles.length, `no fixtures found under ${dir}`).toBeGreaterThanOrEqual(10);

  for (const file of fixtureFiles) {
    const raw = await readFile(join(dir, file), "utf8");
    const fixture = JSON.parse(raw) as CycleFixture;
    if (!fixture.reasoning || fixture.reasoning.trim().length === 0) {
      throw new Error(`fixture ${file} (${fixture.source}) declares no reasoning behind its expectation`);
    }
    const context = `fixture ${file} (${fixture.source}): ${fixture.description}`;

    const args = new Map<string, Argument>(
      fixture.arguments.map((arg) => [
        arg.id,
        { id: arg.id, evidenceKind: arg.evidenceKind, scope: arg.scope, declaredWeight: exactDecimal(arg.weight) },
      ]),
    );
    const claims: EvaluateClaim[] = fixture.claims.map((claim) => ({
      id: claim.id,
      applicable: claim.applicable ?? true,
      overBudget: claim.overBudget ?? false,
      supportingArgumentIds: claim.supportingArgumentIds,
      stale: claim.stale ?? false,
    }));
    const grants = (fixture.grants ?? []).map((grant) => ({
      principal: grant.principal,
      role: grant.role,
      scope: ANY_SCOPE,
    }));
    const matrix = roleMatrix([], grants, "deadbeef");
    const rulings: EvaluateRuling[] = fixture.claims.flatMap((claim) =>
      claim.ruling
        ? [
            {
              id: claim.ruling.id,
              claim: claim.id,
              principal: claim.ruling.principal,
              scope: ANY_SCOPE,
              authority: claim.ruling.authority,
              decidedAt: timestamp(claim.ruling.decidedAt),
              verdict: claim.ruling.verdict,
              reads: claim.ruling.evidenceSnapshot ?? [],
              currentIds: claim.supportingArgumentIds,
              matrix,
            },
          ]
        : [],
    );

    const result = evaluate({ claims, arguments: args, attacks: fixture.attacks, rulings, floor: null });
    for (const entry of result.statuses) {
      const expected = fixture.expected[entry.id];
      expect(expected, `${context} — no expectation declared for claim ${entry.id}`).toBeDefined();
      expect(entry.status.label, `${context} — claim ${entry.id} label`).toBe(expected!.label);
      if (expected!.label === "open") {
        expect((entry.status as { reason: ReasonClass }).reason, `${context} — claim ${entry.id} reason`).toBe(
          expected!.reason,
        );
      }
      expect(
        (entry.status as { decidedOnStaleEvidence?: true }).decidedOnStaleEvidence,
        `${context} — claim ${entry.id} flagged decided on stale evidence`,
      ).toBe(expected!.decidedOnStaleEvidence);
      if (expected!.winner !== undefined) {
        expect(entry.status.comparison, `${context} — claim ${entry.id} comparison`).toMatchObject({
          winner: expected!.winner,
          rival: expected!.rival,
          corroborated: expected!.corroborated ?? [],
        });
      }
    }
  }
}

describe("cycle and adversarial third-tier corpus", () => {
  test("every third-tier fixture states its expected labelling, its expected justification, and the reasoning behind it", async () => {
    await runCycleFixtures(CYCLES_FIXTURES_DIR);
  });
});
