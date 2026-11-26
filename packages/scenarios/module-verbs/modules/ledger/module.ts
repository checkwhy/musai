interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
  readonly input: unknown;
}

interface NoteInput {
  readonly about: string;
  readonly line: readonly string[];
}

const NOTE_ID = "fixture-ledger/note";

/** A literal, since a pack is handed no kernel constant: it moves when the claim kind moves. */
const CLAIM_SCHEMA_VERSION = 4;

const CONTRIBUTIONS = [
  {
    kind: "operation",
    id: NOTE_ID,
    version: "1",
    input: {
      type: "object",
      additionalProperties: false,
      required: ["about", "line"],
      properties: {
        about: { type: "string", description: "the URL the note is about" },
        line: { type: "array", items: { type: "string" }, minItems: 1, description: "one line of the note" },
      },
    },
    output: true,
    documentation: "notes lines about a URL: one claim holding them, which nothing yet backs",
    effect: "write",
    authority: null,
  },
];

/** A draft names no slot, salt or id: the kernel derives all three. */
function note(input: NoteInput): unknown {
  const conditions = { subject: input.about, predicate: "notes", object: input.line.join("; ") };
  const claim = {
    kind: "claim",
    schemaVersion: CLAIM_SCHEMA_VERSION,
    supersedes: [],
    type: "triple@1",
    about: [input.about],
    conditions,
    canonical: conditions,
    rendering: input.about + " notes " + conditions.object,
    evidence: [],
    exclusiveGroup: null,
  };
  return { put: [{ kind: "claim", value: claim }], attest: [], needs: [] };
}

function respond(response: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(response));
}

/** The one export the envelope defines: request bytes in, response bytes out, nothing ambient. */
export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
  if (request.contribution === "describe") {
    return respond({ ok: true, output: CONTRIBUTIONS, diagnostics: [] });
  }
  if (request.contribution === "operation" && request.id === NOTE_ID) {
    const input = (request.input as { readonly arguments: NoteInput }).arguments;
    if (!input.about.startsWith("https://")) {
      return respond({
        ok: false,
        error: { code: "invalid-input", data: input.about, message: "a note names what it is about by URL" },
      });
    }
    return respond({ ok: true, output: note(input), diagnostics: [] });
  }
  return respond({
    ok: false,
    error: { code: "unknown-contribution", data: request.id, message: "no contribution " + request.id },
  });
}
