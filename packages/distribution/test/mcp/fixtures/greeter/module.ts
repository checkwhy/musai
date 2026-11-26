interface EnvelopeRequest {
  readonly protocol: number;
  readonly contribution: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
}

interface ContributionEntry {
  readonly kind: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
  readonly output: unknown;
  readonly documentation: string;
  readonly public?: true;
}

const MODULE_NAME = "greeter";

const GREETS_CONTRIBUTION_ID = MODULE_NAME + "/greets";
const WAVES_CONTRIBUTION_ID = MODULE_NAME + "/waves";

const GREETS_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: { name: { type: "string" } },
};

const GREETS_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["greeting"],
  properties: { greeting: { type: "string" } },
};

/** Two `parser`s, each projected as a tool from its own schema. */
const CONTRIBUTIONS: readonly ContributionEntry[] = [
  {
    kind: "parser",
    id: GREETS_CONTRIBUTION_ID,
    version: "1",
    input: GREETS_INPUT_SCHEMA,
    output: GREETS_OUTPUT_SCHEMA,
    documentation: "greets the name its own input names",
  },
  {
    kind: "parser",
    id: WAVES_CONTRIBUTION_ID,
    version: "1",
    input: GREETS_INPUT_SCHEMA,
    output: GREETS_OUTPUT_SCHEMA,
    documentation: "waves at the name its own input names, listed outside lab",
    public: true,
  },
];

function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

/** The envelope's one export; `describe` answers the contribution table a build derives from. */
export function invoke(requestBytes: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(requestBytes);
  const request = JSON.parse(text) as EnvelopeRequest;

  if (request.contribution === "describe") {
    return respond(CONTRIBUTIONS);
  }
  if (request.contribution === "parser" && request.id === GREETS_CONTRIBUTION_ID) {
    const input = request.input as { readonly name: string };
    return respond({ greeting: "hello, " + input.name });
  }
  if (request.contribution === "parser" && request.id === WAVES_CONTRIBUTION_ID) {
    const input = request.input as { readonly name: string };
    return respond({ greeting: "waves at " + input.name });
  }
  return respondError(
    "unknown-contribution",
    { id: request.id, contribution: request.contribution },
    request.id + " names a contribution this module does not answer",
  );
}
