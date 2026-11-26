import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { packs } from "../src/index.js";
import { exampleCases, parseCases, runCase } from "./cases.js";

const CASES = fileURLToPath(new URL("../../../language/conformance/", import.meta.url));

/** Cases whose machinery this evaluator does not hold: the solver, migrations, the canonical
 * printer and incremental reads. */
const UNBUILT = /^(canonical|incremental|migration)\.case\//;

describe("each pack's own examples", () => {
  for (const pack of [packs.kernel, packs.world, packs.story, ...packs.others]) {
    for (const example of exampleCases(pack, packs)) {
      it(example.name, () => {
        expect(example.run().failures).toEqual([]);
      });
    }
  }
});

describe("the conformance cases", () => {
  for (const file of readdirSync(CASES).filter((f) => f.endsWith(".case"))) {
    for (const c of parseCases(file, readFileSync(CASES + file, "utf8"))) {
      const name = file + "/" + c.name;
      if (UNBUILT.test(name)) {
        it.todo(name);
        continue;
      }
      it(name, () => {
        expect(runCase(c, packs).failures).toEqual([]);
      });
    }
  }
});
