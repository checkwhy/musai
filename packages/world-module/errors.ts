export function refusal(detail: string, data: unknown): never {
  throw new ReaderRefusal(detail, data);
}

export class ReaderRefusal extends Error {
  constructor(
    message: string,
    readonly data: unknown,
  ) {
    super(message);
  }
}

export function respond(output: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: true, output, diagnostics: [] }));
}

export function respondError(code: string, data: unknown, message: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ ok: false, error: { code, data, message } }));
}

/** A verb's refusal in a world's words, with the calls that would go through instead. */
export class VerbRefusal extends Error {
  constructor(
    message: string,
    readonly next: readonly { readonly operation: string; readonly input: unknown }[] = [],
  ) {
    super(message);
  }
}
