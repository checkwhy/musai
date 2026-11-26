import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { findingsOf, worldOf } = createRequire(import.meta.url)("./findings.cjs");

const BUILD = [
  "orrel: 172 statement(s) in 4 file(s); 1 line(s) unread, 2 finding(s)",
  "declare would land 1 new, 1 changed, 0 unsaid; 168 unchanged",
  "unread lines:",
  "canon/people/tamsin.md:23: a value follows =: write tamsin.in = Breakwater",
  "    tamsin.in Breakwater",
  "changed since the last declare:",
  "canon/orrel.canon:28: changes",
  "    moment lissom      on 1791-02-15T14:00  after ride-out",
  "laws:",
  "canon/orrel.canon:31: story time breaks at storm: these cannot all hold, 13h59min short",
  "    moment storm falls on 1791-02-13T20:00 (canon/orrel.canon:31)",
  "disputes, where a character says otherwise:",
  "canon/orrel.canon:106: tamsin in:",
  "    Orrel  (per tamsin, at storm, canon/orrel.canon:106)",
  "lint:",
  "canon/orrel.canon:40: [unfired] the pardon is set up and nothing pays it off",
  "holes:",
  "pike learns ansel in from hesk at arrest, where hesk does not know it; hesk never learns it",
].join("\n");

test("reads each located finding with its severity and the lines under it, passing changes by", () => {
  assert.deepEqual(findingsOf(BUILD), [
    {
      path: "canon/people/tamsin.md",
      line: 23,
      message: "a value follows =: write tamsin.in = Breakwater",
      severity: "error",
      detail: ["tamsin.in Breakwater"],
    },
    {
      path: "canon/orrel.canon",
      line: 31,
      message: "story time breaks at storm: these cannot all hold, 13h59min short",
      severity: "error",
      detail: ["moment storm falls on 1791-02-13T20:00 (canon/orrel.canon:31)"],
    },
    {
      path: "canon/orrel.canon",
      line: 106,
      message: "tamsin in:",
      severity: "information",
      detail: ["Orrel  (per tamsin, at storm, canon/orrel.canon:106)"],
    },
    {
      path: "canon/orrel.canon",
      line: 40,
      message: "[unfired] the pardon is set up and nothing pays it off",
      severity: "warning",
      detail: [],
    },
  ]);
});

test("finds the world a canon file names, past comments", () => {
  assert.equal(worldOf("# notes\nworld orrel  # the coast\n"), "orrel");
  assert.equal(worldOf("predicate in changes\n"), null);
});
