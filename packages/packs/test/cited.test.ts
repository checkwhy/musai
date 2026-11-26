import { Session } from "@musai/stave";
import { expect, it } from "vitest";
import { packs, worldDomain } from "../src/index.js";

const CANON = `world reed
predicate in moves
moment dawn
moment dusk after dawn
moment night after dusk
@dawn
  cass.in = Mill
@dusk
  cass.in = Quay
@night
  cass.in = Quay
  cass.in = Fen
`;

const session = (text: string) => new Session([packs.kernel, packs.world], [{ file: "reed.canon", text }], worldDomain);

const found = (name: string) =>
  session(CANON)
    .findings()
    .filter((f) => f.name === name)
    .map((f) => ({ text: f.text, rests: f.rests }));

it("cites the lines that contest a slot at the first moment it is contested, and no earlier line", () => {
  expect(found("contradiction")).toEqual([
    {
      text: "[contradiction] cass.in holds two values at night",
      rests: [
        { file: "reed.canon", line: 11 },
        { file: "reed.canon", line: 12 },
      ],
    },
  ]);
});

it("cites a value persisting from an earlier moment among the lines a dispute rests on", () => {
  const disputed = `world reed
predicate in moves
moment dawn
moment dusk after dawn
@dawn
  cass.in = Mill
@dusk
  cass.in = Quay ; voice nell
`;
  expect(
    session(disputed)
      .view("dispute", [])
      .map((f) => f.rests),
  ).toEqual([
    [
      { file: "reed.canon", line: 8 },
      { file: "reed.canon", line: 6 },
    ],
  ]);
});
