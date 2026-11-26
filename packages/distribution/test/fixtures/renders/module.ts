interface EnvelopeRequest {
  readonly protocol: number;
  readonly contribution: string;
  readonly id: string;
  readonly version: string;
  readonly input: unknown;
}

const MODULE_NAME = "renders";

const RENDERING_ID = MODULE_NAME + "/greeting";

/** One parser whose answer is a fixed text, so a swapped bundle shows in what it answers. */
const CONTRIBUTIONS = [
  {
    kind: "parser",
    id: RENDERING_ID,
    version: "1",
    input: true,
    output: true,
    documentation: "answers this module's own greeting, whatever it is handed",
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
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond(CONTRIBUTIONS);
  }
  if (request.contribution === "parser" && request.id === RENDERING_ID) {
    return respond({ format: "text", content: "the renders module's own greeting, answered for real." });
  }
  return respondError(
    "unknown-contribution",
    { id: request.id, contribution: request.contribution },
    request.id + " names a contribution this module does not answer",
  );
}
