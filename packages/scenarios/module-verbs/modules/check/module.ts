interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
}

const STATUS_ID = "check/status";

const CONTRIBUTIONS = [
  {
    kind: "operation",
    id: STATUS_ID,
    version: "1",
    input: { type: "object", additionalProperties: false, properties: {} },
    output: true,
    documentation: "answers with an empty plan, from a module named for the kernel's own check",
    effect: "read",
    authority: null,
  },
];

function respond(response: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(response));
}

/** The one export the envelope defines: request bytes in, response bytes out, nothing ambient. */
export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond({ ok: true, output: CONTRIBUTIONS, diagnostics: [] });
  }
  if (request.contribution === "operation" && request.id === STATUS_ID) {
    return respond({ ok: true, output: { put: [], attest: [], needs: [] }, diagnostics: [] });
  }
  return respond({
    ok: false,
    error: { code: "unknown-contribution", data: request.id, message: "no contribution " + request.id },
  });
}
