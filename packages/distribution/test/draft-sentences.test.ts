import { describe, expect, test } from "vitest";
import { draftSentences } from "../src/draft.js";

describe("a draft's sentences", () => {
  test("splits prose into sentences and reads each line of a code fence as one, leaving out headings and the receipts section", () => {
    const draft = [
      "## Summary",
      "",
      "The parser rejects a trailing comma. Tests pass on",
      "Node 24, e.g. in CI.",
      "",
      "```",
      "not. prose. here.",
      "```",
      "- Version 0.1.4 ships the fix.",
      "- [x] Lint is clean[^0123456789ab].",
      "",
      "| tests pass | yes |",
      "|---|---|",
      "",
      "## Receipts",
      "",
      "[^0123456789ab]: sha256:" + "0".repeat(64),
    ].join("\n");

    expect(draftSentences(draft).map(({ text, line }) => [line, text])).toEqual([
      [3, "The parser rejects a trailing comma."],
      [3, "Tests pass on Node 24, e.g. in CI."],
      [7, "not. prose. here."],
      [9, "Version 0.1.4 ships the fix."],
      [10, "Lint is clean[^0123456789ab]."],
      [12, "tests pass | yes"],
    ]);
  });

  test("leaves out a memory file's front matter, keeping the line numbers of what follows", () => {
    const draft = [
      "---",
      "name: notes",
      "description: what the branch holds.",
      "---",
      "",
      "The branch is merged.",
    ].join("\n");

    expect(draftSentences(draft).map(({ text, line }) => [line, text])).toEqual([[6, "The branch is merged."]]);
  });

  test("ends each sentence where a footnote after it can be placed", () => {
    const draft = "First one. Second one[^0123456789ab][^ba9876543210]! Third\n";
    const ends = draftSentences(draft).map(({ end }) => draft.slice(0, end));
    expect(ends).toEqual([
      "First one.",
      "First one. Second one[^0123456789ab][^ba9876543210]!",
      "First one. Second one[^0123456789ab][^ba9876543210]! Third",
    ]);
  });
});
