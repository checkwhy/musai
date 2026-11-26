import { Session } from "@musai/stave";
import { expect, it } from "vitest";
import { packs } from "../src/index.js";

const VOCABULARY = `vocabulary t@1
uses musai.kernel@1
kind item ; open
predicate colour(x: item) -> text
function spot(x: item) -> span ; by t/spot ; steps 1
finding red(x: item) -> ()
  where colour(x) = red
  says "{x} is red"
  located spot(x)
`;

it("lands a finding on the span its query names, over the statement its reason reads", () => {
  const session = new Session(
    [packs.kernel, { file: "t.stave", text: VOCABULARY }],
    [{ file: "a.stave", text: "uses t@1\nin workspace(w)\n  colour(box) = red\n" }],
    {
      functions: new Map([
        ["t/spot", () => ({ t: "span", file: "draft.md", line: 7, from: 3, endLine: 7, to: 9, text: "box" }) as const],
      ]),
    },
  );
  const [found] = session.findings().filter((f) => f.name === "red");
  expect(found).toMatchObject({ file: "draft.md", line: 7, rests: [{ file: "a.stave", line: 3 }] });
});
