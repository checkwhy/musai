interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
  readonly input: unknown;
}

interface RuleInput {
  readonly conditions: Readonly<Record<string, string>>;
  readonly evidence: readonly { readonly exitCode: number }[];
  readonly refusals?: readonly { readonly error: { readonly message: string } }[];
}

const RULE_ID = "tree-command/exits-cleanly";

const CONTRIBUTIONS = [
  {
    kind: "rule",
    id: RULE_ID,
    version: "1",
    input: true,
    output: true,
    documentation: "holds when the command its condition names exits cleanly in the project's working tree",
    runsOnTree: "always",
  },
];

function inTree(command: readonly string[]): unknown {
  return {
    command,
    workingDirectory: ".",
    environment: {},
    declared: [],
    substrates: [{ name: "tree", uri: "musai:tree" }],
    isolation: "hygiene",
  };
}

function decide(input: RuleInput): unknown {
  const refusal = input.refusals?.[0];
  if (refusal !== undefined) {
    return { kind: "verdict", label: "open", reason: refusal.error.message };
  }
  const run = input.evidence[0];
  if (run === undefined) {
    const recipe = inTree(JSON.parse(input.conditions[RULE_ID]!) as string[]);
    return { kind: "request", needs: [{ kind: "run", recipe }] };
  }
  return run.exitCode === 0
    ? { kind: "verdict", label: "holds", reason: "the command exited cleanly" }
    : { kind: "verdict", label: "fails", reason: "the command exited " + run.exitCode };
}

function respond(response: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(response));
}

export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond({ ok: true, output: CONTRIBUTIONS, diagnostics: [] });
  }
  if (request.contribution === "rule" && request.id === RULE_ID) {
    return respond({ ok: true, output: decide(request.input as RuleInput), diagnostics: [] });
  }
  const message = request.id + " names a contribution this module does not answer";
  return respond({ ok: false, error: { code: "unknown-contribution", data: { id: request.id }, message } });
}
