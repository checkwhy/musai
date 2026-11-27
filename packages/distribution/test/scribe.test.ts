import { describe, expect, test } from "vitest";
import { emptyFinding, findingsOf, uncoveredFinding } from "../src/scribe/findings.js";
import { cutOff, fencedCanon, passageCitation, passageFile, passagesOf } from "../src/scribe/passages.js";

const TEXT = [
  "# One",
  "",
  "The first paragraph runs long enough to fill a passage on its own, and then some more words.",
  "",
  "A second paragraph.",
  "",
  "# Two",
  "",
  "The last paragraph.",
  "",
].join("\n");

describe("a source cut into passages", () => {
  test("ends each passage where a paragraph ends, and covers every line once", () => {
    const passages = passagesOf(TEXT, 60);
    expect(passages.map(({ from, to }) => [from, to])).toEqual([
      [1, 4],
      [5, 9],
    ]);
    expect(passages.map(({ text }) => text).join("")).toBe(TEXT);
  });

  test("cuts before a heading once half a passage is held", () => {
    expect(passagesOf(TEXT, 150).map(({ from, to }) => [from, to])).toEqual([
      [1, 6],
      [7, 9],
    ]);
  });

  test("cuts a text with no blank lines at a line that ends a sentence, once the size is held", () => {
    const scenes = Array.from({ length: 12 }, (_, at) => "Scene " + at + ". Ilse arrived in Couford, and then some.");
    const passages = passagesOf(scenes.join("\n") + "\n", 100);
    expect(passages.length).toBe(4);
    expect(passages.every(({ text }) => text.length < 2 * 100)).toBe(true);
    expect(passages.map(({ text }) => text).join("")).toBe(scenes.join("\n") + "\n");
  });

  test("cuts a paragraph past twice the size at a line", () => {
    const long = Array.from({ length: 10 }, (_, at) => "line " + at + " of one paragraph").join("\n");
    expect(passagesOf(long, 50).every(({ text }) => text.length <= 2 * 50 + 30)).toBe(true);
  });

  test("names each passage's file and the lines it cites", () => {
    const [first] = passagesOf(TEXT, 60);
    expect(passageFile("canon/scribed/", "tale", first!)).toBe("canon/scribed/tale-000.canon");
    expect(passageCitation("tale.md", first!)).toBe("tale.md#L1-L4");
  });

  test("reads the canon inside a reply's fence, or the whole reply where there is none", () => {
    expect(fencedCanon("Here.\n\n```canon\nworld tale\n```\nDone.")).toBe("world tale\n");
    expect(fencedCanon("world tale\n\n")).toBe("world tale\n");
  });

  test("knows a reply cut off inside its fence, keeping what it wrote", () => {
    expect(cutOff("```canon\nworld tale\nmoment s0")).toBe(true);
    expect(fencedCanon("```canon\nworld tale\nmoment s0")).toBe("world tale\nmoment s0\n");
    expect(cutOff("```canon\nworld tale\n```")).toBe(false);
    expect(cutOff("world tale\n")).toBe(false);
  });
});

describe("a build's answer as findings", () => {
  const data = {
    problems: [
      { path: "canon/a.canon", line: 4, words: "moment s1 after s9", problem: "no moment s9: did you mean s0?" },
      { path: "canon/a.canon", line: 8, words: "Mara.in Docks", problem: "a value follows =: write Mara.in = Docks" },
    ],
    findings: {
      "story order": {
        data: {
          rows: [
            {
              at: "canon/a.canon:4",
              code: "loose",
              says: "moment s1 opens a line of story time of its own",
              restsOn: [],
            },
            {
              at: "canon/a.canon:6",
              code: "unordered",
              says: "moment s3 has no order against s2, so story order sets them by name",
              restsOn: [],
            },
          ],
        },
      },
      laws: {
        data: {
          rows: [
            {
              at: "canon/a.canon:9",
              code: "law-travel",
              says: "Mara breaks law roads at s1: 16h of road in 2h",
              restsOn: ["canon/old.canon:3"],
            },
            { at: "canon/old.canon:2", code: "law-travel", says: "Tobin breaks law roads at s0", restsOn: [] },
          ],
        },
      },
      types: { data: {} },
    },
  };

  test("blocks on an unread line and a moment cut loose, naming the nearest known name", () => {
    const found = findingsOf(data, "canon/a.canon");
    expect(found.filter((each) => each.blocks).map(({ line, reason, nearest }) => [line, reason, nearest])).toEqual([
      [4, "unknown-name", "s0"],
      [8, "unread", null],
      [4, "unordered", null],
    ]);
  });

  test("lists two moments a text leaves unordered without blocking", () => {
    const open = findingsOf(data, "canon/a.canon").filter((each) => each.line === 6);
    expect(open).toEqual([expect.objectContaining({ reason: "unordered", blocks: false })]);
  });

  test("lists a broken law without blocking, with the lines it rests on, and only where it cites the file", () => {
    const laws = findingsOf(data, "canon/a.canon").filter((each) => each.reason === "law");
    expect(laws).toEqual([
      expect.objectContaining({ file: "canon/a.canon", line: 9, blocks: false, restsOn: ["canon/old.canon:3"] }),
    ]);
  });

  test("leaves out the type lints the build counts toward no finding", () => {
    expect(findingsOf(data, "canon/a.canon").some((each) => each.check === "types")).toBe(false);
  });
});

describe("a file that states nothing", () => {
  test("blocks an empty reply or a lone world line, and lets a file with one statement through", () => {
    expect(emptyFinding("", "canon/a.canon")).toMatchObject({ reason: "empty", blocks: true, line: 0 });
    expect(emptyFinding("world tale\n\n# nothing yet\n", "canon/a.canon")?.reason).toBe("empty");
    expect(emptyFinding("world tale\nmoment s0 on 1747-07-28T10:00\n", "canon/a.canon")).toBeNull();
  });
});

describe("a file that leaves out what its passage marks", () => {
  const passage = "Scene 7. Ilse arrived.\nScene 8. Nothing.\nScene 9. Tobin paid 70 coins.\n";
  const marks = /^Scene (\d+)\./gm;

  test("names each mark the file never names as a word, and passes a file naming them all", () => {
    const short = "world tale\nmoment s7 after s6\nmoment s8 after s7\n@s8\n  Tobin.purse - 4\n";
    expect(uncoveredFinding(passage, short, marks, "canon/a.canon")).toMatchObject({
      reason: "uncovered",
      blocks: true,
      says: expect.stringContaining("leaves out 1 of the passage's 3 marks: 9;"),
    });
    const whole = short + "moment s9 after s8\n";
    expect(uncoveredFinding(passage, whole, marks, "canon/a.canon")).toBeNull();
  });

  test("does not take a mark inside a longer number for the mark", () => {
    expect(uncoveredFinding("Scene 7. Done.\n", "moment s17 after s16\n", marks, "canon/a.canon")?.reason).toBe(
      "uncovered",
    );
  });
});
