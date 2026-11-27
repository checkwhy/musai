import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const build = async (canon: string): Promise<string> =>
  (await readWorld("days", "build", { sources: ["canon"] }, { "canon/days.canon": canon })).text;

describe("a dated moment no after joins", () => {
  test("stands where its date orders it against a dated moment written before it", async () => {
    const text = await build(`world days
predicate in moves
moment talk on 2022-05-08T13:00
moment walk on 2022-04-05T09:00
@walk
  ana.in = Park
@talk
  ana.in = Cafe
`);
    expect(text).not.toContain("opens a line of story time");
  });

  test("opens a line of its own where nothing orders it against the moment written before it", async () => {
    const text = await build(`world days
predicate in moves
moment talk on 2022-05-08T13:00
moment chat after talk gap 2h
moment walk on 2022-05-08T14:00
`);
    expect(text).toContain(
      'moment walk opens a line of story time of its own, so nothing stated before it holds there; if it follows moment chat, write "moment walk after chat"',
    );
  });
});
