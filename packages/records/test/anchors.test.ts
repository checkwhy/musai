import { describe, expect, test } from "vitest";
import { rawId, recordId } from "../src/canonical/canonicalize.js";
import {
  ANCHOR_LABEL_WIDTH,
  anchorSentences,
  parseReceiptsSection,
  parseSentenceBindings,
  sentenceBindingLine,
  sentenceChecks,
  sentenceDigest,
  splitReceiptsSection,
} from "../src/record/anchors.js";

const REAL = recordId({ example: "a receipt an artifact anchors to" });
const LABEL = REAL.slice("sha256:".length, "sha256:".length + ANCHOR_LABEL_WIDTH);

describe("an artifact's own receipts section", () => {
  test("resolves a label to the record id its definition names", () => {
    const resolved = parseReceiptsSection(`body\n\n## Receipts\n\n[^${LABEL}]: ${REAL}\n`);
    expect(resolved.get(LABEL)).toBe(REAL);
  });

  test("leaves out a definition naming something that is not a record id, rather than carrying it into the fold", () => {
    for (const named of [
      "not-a-real-sha256-id",
      "sha256:short",
      `sha256:${"g".repeat(64)}`,
      `SHA256:${"a".repeat(64)}`,
      REAL.toUpperCase(),
    ]) {
      const resolved = parseReceiptsSection(`## Receipts\n\n[^${LABEL}]: ${named}\n`);
      expect({ named, resolved: [...resolved] }).toEqual({ named, resolved: [] });
    }
  });

  test("reads only the section after the heading, so a footnote in the body anchors nothing", () => {
    const inBody = parseReceiptsSection(`[^${LABEL}]: ${REAL}\n\nbody with no heading\n`);
    expect([...inBody]).toEqual([]);
    expect(splitReceiptsSection("no heading here").receipts).toBe("");
  });
});

describe("a footnote's sentence binding", () => {
  const OTHER = recordId({ example: "another receipt" });
  const OTHER_LABEL = OTHER.slice("sha256:".length, "sha256:".length + ANCHOR_LABEL_WIDTH);
  const receipts = (lines: readonly string[]): string => `\n\n## Receipts\n\n${lines.join("\n")}\n`;

  test("its sentence is the paragraph holding the reference, references removed and whitespace collapsed", () => {
    const text = `Intro paragraph.\n\nThe  fault\treproduces[^${LABEL}]\non 6.4.1.[^${OTHER_LABEL}]  \n\nAfter.${receipts([])}`;
    const sentences = anchorSentences(text);
    expect([...sentences]).toEqual([
      [LABEL, "The fault reproduces on 6.4.1."],
      [OTHER_LABEL, "The fault reproduces on 6.4.1."],
    ]);
  });

  test("a label referenced from two paragraphs binds both, in body order, one per line", () => {
    const text = `First.[^${LABEL}]\n\nSecond, again.[^${LABEL}] And once more.[^${LABEL}]\n`;
    expect(anchorSentences(text).get(LABEL)).toBe("First.\nSecond, again. And once more.");
  });

  test("a line of spaces, tabs and carriage returns ends a paragraph, so CRLF text reads as LF text", () => {
    const crlf = `One line\r\nand its next.[^${LABEL}]\r\n \t\r\nAnother.\r\n`;
    const lf = `One line\nand its next.[^${LABEL}]\n\nAnother.\n`;
    expect(anchorSentences(crlf)).toEqual(anchorSentences(lf));
  });

  test("the digest is SHA-256 of the sentence's UTF-8 bytes, decomposed text kept as written", () => {
    expect(sentenceDigest("café")).toBe(rawId(new TextEncoder().encode("café")));
    expect(sentenceDigest("café")).not.toBe(sentenceDigest("café"));
  });

  test("a footnote whose sentence was rewritten reads as unchecked until its author rebinds it", () => {
    const bound = sentenceDigest("The fault reproduces on 6.4.1.");
    const line = sentenceBindingLine(LABEL, bound);
    const asBound = `The fault reproduces on 6.4.1.[^${LABEL}]${receipts([`[^${LABEL}]: ${REAL}`, line])}`;
    const rewritten = `The fault reproduces on 6.5.0.[^${LABEL}]${receipts([`[^${LABEL}]: ${REAL}`, line])}`;
    const rebound = rewritten.replace(
      line,
      sentenceBindingLine(LABEL, sentenceDigest("The fault reproduces on 6.5.0.")),
    );

    expect(sentenceChecks(asBound).get(LABEL)?.checked).toBe(true);
    expect(sentenceChecks(rewritten).get(LABEL)).toMatchObject({ bound, checked: false });
    expect(sentenceChecks(rebound).get(LABEL)?.checked).toBe(true);
  });

  test("an artifact with no binding line reads every footnote unchecked", () => {
    const text = `One.[^${LABEL}]\n\nTwo.[^${OTHER_LABEL}]${receipts([`[^${LABEL}]: ${REAL}`, `[^${OTHER_LABEL}]: ${OTHER}`])}`;
    expect([...sentenceChecks(text).values()].map((check) => [check.bound, check.checked])).toEqual([
      [null, false],
      [null, false],
    ]);
  });

  test("a label bound on two lines is unbound, even where both name its digest", () => {
    const line = sentenceBindingLine(LABEL, sentenceDigest("One."));
    expect(parseSentenceBindings(`One.[^${LABEL}]${receipts([line, line])}`).has(LABEL)).toBe(false);
  });

  test("a binding line in the body binds nothing, and one indented or spelled otherwise is not read", () => {
    const line = sentenceBindingLine(LABEL, sentenceDigest("One."));
    expect(parseSentenceBindings(`${line}\n\nOne.[^${LABEL}]\n`).size).toBe(0);
    expect(
      parseSentenceBindings(`One.[^${LABEL}]${receipts([` ${line}`, line.replace("sentence", "Sentence")])}`).size,
    ).toBe(0);
  });

  test("a binding line is no citation: the receipts section's ids are its definitions alone", () => {
    const text = `One.[^${LABEL}]${receipts([`[^${LABEL}]: ${REAL}`, sentenceBindingLine(LABEL, sentenceDigest("One."))])}`;
    expect([...parseReceiptsSection(text)]).toEqual([[LABEL, REAL]]);
  });
});
