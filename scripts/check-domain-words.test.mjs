import assert from "node:assert/strict";
import { test } from "node:test";
import { domainWordsIn } from "./check-domain-words.mjs";

test("finds a domain word inside an identifier", () => {
  assert.deepEqual(domainWordsIn("const storyFindings = lowered(declared);"), [{ domain: "fiction", word: "story" }]);
});

test("finds a two-word term across a line", () => {
  assert.deepEqual(domainWordsIn("// opens a pull request"), [{ domain: "forge", word: "pull request" }]);
});

test("leaves a word that only contains a domain word", () => {
  assert.deepEqual(domainWordsIn("canonicalBytes(record); historyOf(scenery)"), []);
});
