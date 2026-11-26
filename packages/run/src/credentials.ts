export interface CredentialFound {
  readonly kind: string;
  readonly at: number;
}

/** Narrow on purpose: a match refuses a citation or an export outright, so each is a shape no
 * ordinary document wears. AWS documents its example key ids by an `EXAMPLE` suffix. */
const CREDENTIAL_SHAPES: readonly { readonly kind: string; readonly pattern: RegExp }[] = [
  { kind: "a private key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  // A distinctive prefix needs no boundary before it, so a token glued to a word is still seen.
  {
    kind: "an AWS access key id",
    pattern: /(?<![0-9A-Z])(?:AKIA|ASIA|ABIA|ACCA)(?![0-9A-Z]{9}EXAMPLE(?![0-9A-Z]))[0-9A-Z]{16}(?![0-9A-Z])/,
  },
  {
    kind: "an AWS secret access key",
    pattern:
      /aws_?secret_?access_?key["']?\s*[:=]\s*["']?(?![A-Za-z0-9/+]*EXAMPLEKEY)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i,
  },
  { kind: "a GitHub token", pattern: /(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})(?![A-Za-z0-9_])/ },
  { kind: "an npm token", pattern: /npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/ },
  { kind: "a Slack token", pattern: /xox[abposr]-[A-Za-z0-9-]{10,}/ },
  { kind: "a JSON web token", pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { kind: "an sk- prefixed API key", pattern: /\bsk-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_]{20,}/ },
  { kind: "a Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}/ },
  { kind: "a Stripe live key", pattern: /\b[rs]k_live_[0-9A-Za-z]{24,}/ },
];

/** What a sniff reads of one file or output; past it, the bytes are refused rather than skipped. */
export const SNIFF_MAX_BYTES = 16 * 1024 * 1024;

/** The first credential shape in `text` and where it starts, never the text it matched. */
export function credentialIn(text: string): CredentialFound | null {
  for (const { kind, pattern } of CREDENTIAL_SHAPES) {
    const match = pattern.exec(text);
    if (match !== null) {
      return { kind, at: match.index };
    }
  }
  return null;
}

/** The byte order a UTF-16 text is in, by its mark, or by NULs filling one byte of each pair as
 * ASCII text in UTF-16 does; `null` for anything else. */
function utf16Order(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return "utf-16le";
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return "utf-16be";
  }
  const pairs = Math.min(256, Math.floor(bytes.length / 2));
  let even = 0;
  let odd = 0;
  for (let at = 0; at < pairs; at++) {
    even += bytes[at * 2] === 0 ? 1 : 0;
    odd += bytes[at * 2 + 1] === 0 ? 1 : 0;
  }
  if (pairs === 0 || Math.max(even, odd) * 2 < pairs) {
    return null;
  }
  return odd > even ? "utf-16le" : "utf-16be";
}

/** The kind of credential `bytes` seem to hold, read as Latin-1, so a token inside a binary file
 * is still found, and as UTF-16 where they look like it; `null` for none. */
export function credentialInBytes(bytes: Uint8Array): string | null {
  const order = utf16Order(bytes);
  const texts = [
    new TextDecoder("latin1").decode(bytes),
    ...(order === null ? [] : [new TextDecoder(order).decode(bytes)]),
  ];
  for (const text of texts) {
    const found = credentialIn(text);
    if (found !== null) {
      return found.kind;
    }
  }
  return null;
}
