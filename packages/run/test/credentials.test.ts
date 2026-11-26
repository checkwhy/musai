import { describe, expect, test } from "vitest";
import { credentialIn, credentialInBytes } from "../src/credentials.js";

const bytes = (text: string) => new TextEncoder().encode(text);

// Each shape is assembled from parts, so no file in the repository holds a token-shaped string.
const ALNUM_36 = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

function utf16(text: string, order: "le" | "be", mark: boolean): Uint8Array {
  const units = Buffer.from(text, "utf16le");
  if (order === "be") {
    units.swap16();
  }
  const bom = order === "le" ? [0xff, 0xfe] : [0xfe, 0xff];
  return new Uint8Array([...(mark ? bom : []), ...units]);
}

const SHAPES: readonly (readonly [string, string])[] = [
  ["a private key", `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----\nb3Blbn\n`],
  ["a private key", `-----BEGIN ${"PRIVATE"} KEY-----\n`],
  ["an AWS access key id", `aws_access_key_id = ${"AKIA"}ABCDEFGHIJKLMNOP\n`],
  ["an AWS access key id", `export KEY_${"AKIA"}ABCDEFGHIJKLMNOP\n`],
  ["an AWS secret access key", `aws_secret_access_key = ${ALNUM_36}ab/+\n`],
  ["an AWS secret access key", `"AWS_SECRET_ACCESS_KEY": "${ALNUM_36}abcd"\n`],
  ["a GitHub token", `token: ${"ghp"}_${ALNUM_36}\n`],
  ["a GitHub token", `GITHUB_TOKEN=x${"ghp"}_${ALNUM_36}\n`],
  ["a GitHub token", `${"github"}_pat_${ALNUM_36}_abc\n`],
  ["an npm token", `//registry.npmjs.org/:_authToken=${"npm"}_${ALNUM_36}\n`],
  ["a Slack token", `SLACK=${"xoxb"}-1234567890-abcdefghij\n`],
  ["a Slack token", `SLACK_${"xoxb"}-1234567890-abcdefghij\n`],
  ["an npm token", `_authToken_${"npm"}_${ALNUM_36}\n`],
  ["a JSON web token", `token_${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ\n`],
  ["a JSON web token", `Bearer ${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ\n`],
  ["an sk- prefixed API key", `OPENAI=${"sk"}-proj-${ALNUM_36}\n`],
  ["a Google API key", `key=${"AIza"}${ALNUM_36.slice(0, 35)}\n`],
  ["a Stripe live key", `${"sk"}_live_${ALNUM_36}\n`],
];

describe("the one list of credential shapes citations and exports refuse", () => {
  test.each(SHAPES)("names %s by its kind, never the text", (kind, content) => {
    expect(credentialInBytes(bytes(content))).toBe(kind);
    expect(credentialIn(content)?.kind).toBe(kind);
  });

  test.each(
    SHAPES.flatMap(
      ([kind, content]) =>
        [
          [kind, "little-endian with a mark", utf16(content, "le", true)],
          [kind, "big-endian with a mark", utf16(content, "be", true)],
          [kind, "little-endian with no mark", utf16(content, "le", false)],
          [kind, "big-endian with no mark", utf16(content, "be", false)],
        ] as const,
    ),
  )("finds %s in UTF-16 text, %s", (kind, _, encoded) => {
    expect(credentialInBytes(encoded)).toBe(kind);
  });

  test("finds nothing in ordinary source, a public key, binary bytes or AWS's documented example key", () => {
    expect(credentialInBytes(bytes("const key = process.env.KEY;\nprocess.exit(0);\n"))).toBeNull();
    expect(credentialInBytes(bytes(`-----BEGIN ${"PUBLIC"} KEY-----\n`))).toBeNull();
    expect(credentialInBytes(new Uint8Array([0, 255, 128, 7, 0]))).toBeNull();
    expect(credentialInBytes(bytes(`aws_access_key_id = ${"AKIA"}IOSFODNN7${"EXAMPLE"}\n`))).toBeNull();
    expect(
      credentialInBytes(bytes(`aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCY${"EXAMPLEKEY"}\n`)),
    ).toBeNull();
    expect(
      credentialInBytes(bytes(`a commit ${"a".repeat(40)} and the key name aws_secret_access_key alone\n`)),
    ).toBeNull();
  });
});
