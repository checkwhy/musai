import { Session } from "@musai/stave";
import { expect, it } from "vitest";
import { packs, worldDomain } from "../src/index.js";

it("names the vocabulary and line of the declaration a document's predicate clashes with", () => {
  const canon = "world w\npredicate in fixed ; means where a thing stays\nmoment dawn\n@dawn\n  box.in = the hall\n";
  const session = new Session([packs.kernel, packs.world], [{ file: "w.canon", text: canon }], {
    ...worldDomain,
    home: () => ({ t: "ctx", kind: "canon", args: ["w"] }),
  });
  const clash = session.types.find((f) => f.code === "type/redeclared");
  expect(clash).toMatchObject({ file: "w.canon", line: 2 });
  expect(clash?.text).toMatch(/in musai\.world at world\.stave:\d+; rename one of them$/);
});

it("keeps a world's own predicate whose name the world pack gives another meaning", () => {
  const canon =
    "world w\npredicate pov(x: thing) -> text ; means how a thing is seen\nmoment dawn\n@dawn\n  box.pov = low\n";
  const session = new Session([packs.kernel, packs.world], [{ file: "w.canon", text: canon }], {
    ...worldDomain,
    home: () => ({ t: "ctx", kind: "canon", args: ["w"] }),
  });
  expect(session.types.filter((f) => f.severity === "error")).toEqual([]);
  expect(session.truth("box.pov = low at story-time: dawn")).toBe("holds");
});
