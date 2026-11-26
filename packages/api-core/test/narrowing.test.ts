import type { ResourceDescriptor } from "@musai/records";
import { probeSubstrate } from "@musai/run";
import { expect, test } from "vitest";
import { dropsTree } from "../src/claims/narrowing.js";

const TREE: ResourceDescriptor = { name: "tree", uri: "musai:tree" };
const SRC = probeSubstrate("subtree:src", "tree", "musai.core");
const LOCK = probeSubstrate("lockfile:uv.lock", "tree", "musai.core");
const SRC_SUBJECT = SRC.annotations!["subject"]!;

test("drops the tree only where every input the recipe reads was adopted", () => {
  const adopted = new Set([SRC_SUBJECT]);

  expect(dropsTree([TREE, SRC], adopted)).toBe(true);
  expect(dropsTree([TREE, SRC, LOCK], adopted)).toBe(false);
  expect(dropsTree([TREE], adopted)).toBe(false);
  expect(dropsTree([TREE, SRC], undefined)).toBe(false);
});
