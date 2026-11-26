interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
  readonly input: unknown;
}

interface RuleInput {
  readonly conditions: Readonly<Record<string, unknown>>;
  readonly evidence: readonly { readonly exitCode: number; readonly output: string }[];
  readonly refusals?: readonly { readonly error: { readonly message: string } }[];
}

const RULE_ID = "fixture-freshness/docs-only";
const DEFENCE_TYPE = "fixture-freshness/defence@1";
const DEFEND_ID = "fixture-freshness/defend";

/** A literal, since a pack is handed no kernel constant: it moves when the claim kind moves. */
const CLAIM_SCHEMA_VERSION = 4;

const CONTRIBUTIONS = [
  {
    kind: "rule",
    id: RULE_ID,
    version: "1",
    input: true,
    output: true,
    documentation: "holds when every path that moved since the commit lies under a directory the claim names",
    runsOnTree: "always",
  },
  {
    kind: "claim-type",
    id: DEFENCE_TYPE,
    version: "1",
    input: {
      identityDimensions: ["receipt", "from", "to"],
      canonical: {
        type: "object",
        additionalProperties: false,
        required: ["receipt", "from", "to"],
        properties: { receipt: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
      },
    },
    output: true,
    documentation: "that a receipt still holds over one move of the whole tree, named by its two tree values",
  },
  {
    kind: "operation",
    id: DEFEND_ID,
    version: "1",
    input: {
      type: "object",
      additionalProperties: false,
      required: ["receipt", "from", "to"],
      properties: {
        receipt: { type: "string", description: "the receipt defended" },
        from: { type: "string", description: "the tree the receipt read" },
        to: { type: "string", description: "the tree it moved to" },
      },
    },
    output: true,
    documentation: "drafts an invariance claim, judged by docs-only, defending a receipt against one move of the tree",
    effect: "write",
    authority: null,
  },
];

interface DefendInput {
  readonly receipt: string;
  readonly from: string;
  readonly to: string;
}

/** The kernel reads `rule`, `defends` and `covers`: one move, the tree read to the tree named. */
function defend(input: DefendInput): unknown {
  return {
    put: [
      {
        kind: "claim",
        value: {
          kind: "claim",
          schemaVersion: CLAIM_SCHEMA_VERSION,
          type: DEFENCE_TYPE,
          about: [],
          conditions: {
            rule: RULE_ID,
            defends: input.receipt,
            covers: { kind: "range", from: input.from, to: input.to },
            under: "docs",
            [RULE_ID]: "{}",
            receipt: input.receipt,
            from: input.from,
            to: input.to,
          },
          canonical: { receipt: input.receipt, from: input.from, to: input.to },
          rendering:
            "receipt " + input.receipt + " stands over the tree moving to " + input.to + ", since only docs/ moved",
          evidence: [],
          exclusiveGroup: null,
          supersedes: [],
        },
      },
    ],
    attest: [{ subject: { put: 0 }, purpose: "asserted" }],
    needs: [],
  };
}

/** The paths that differ from the commit the tree is checked out at, one per line. */
const RECIPE = {
  command: ["git", "diff", "--name-only", "HEAD"],
  workingDirectory: ".",
  environment: {},
  declared: [],
  substrates: [{ name: "tree", uri: "musai:tree" }],
  isolation: "hygiene",
};

function directoriesOf(conditions: RuleInput["conditions"]): string[] {
  const named = conditions["under"];
  const values =
    typeof named === "string"
      ? [named]
      : typeof named === "object" && named !== null && "values" in named
        ? (named as { values: unknown[] }).values
        : [];
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.replace(/\/?$/, "/"));
}

function decide(input: RuleInput): unknown {
  const refusal = input.refusals?.[0];
  if (refusal !== undefined) {
    return { kind: "verdict", label: "open", reason: refusal.error.message };
  }
  const directories = directoriesOf(input.conditions);
  if (directories.length === 0) {
    return { kind: "verdict", label: "open", reason: "the claim names no directory under `under`" };
  }
  const run = input.evidence[0];
  if (run === undefined) {
    return { kind: "request", needs: [{ kind: "run", recipe: RECIPE }] };
  }
  if (run.exitCode !== 0) {
    return { kind: "verdict", label: "open", reason: "git diff exited " + run.exitCode };
  }
  const moved = run.output.split("\n").filter((line) => line.length > 0);
  const outside = moved.filter((path) => !directories.some((directory) => path.startsWith(directory)));
  return outside.length === 0
    ? { kind: "verdict", label: "holds", reason: "every moved path lies under " + directories.join(", ") }
    : {
        kind: "verdict",
        label: "fails",
        reason: "moved outside " + directories.join(", ") + ": " + outside.join(", "),
      };
}

function respond(response: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(response));
}

export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond({ ok: true, output: CONTRIBUTIONS, diagnostics: [] });
  }
  if (request.contribution === "operation" && request.id === DEFEND_ID) {
    return respond({
      ok: true,
      output: defend((request.input as { readonly arguments: DefendInput }).arguments),
      diagnostics: [],
    });
  }
  if (request.contribution === "rule" && request.id === RULE_ID) {
    return respond({ ok: true, output: decide(request.input as RuleInput), diagnostics: [] });
  }
  const message = request.id + " names a contribution this module does not answer";
  return respond({ ok: false, error: { code: "unknown-contribution", data: { id: request.id }, message } });
}
