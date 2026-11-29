import { describe, expect, test } from "vitest";
import { emptyFinding, findingsOf, uncoveredFinding, worldFinding } from "../src/scribe/findings.js";
import { cutOff, fencedCanon, passageCitation, passageFile, passageMark, passagesOf } from "../src/scribe/passages.js";
import { sumLines } from "../src/scribe/sums.js";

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
    expect(passagesOf(TEXT, 240).map(({ from, to }) => [from, to])).toEqual([
      [1, 6],
      [7, 9],
    ]);
  });

  test("cuts a text with no blank lines at a line that ends a sentence, once the size is held", () => {
    const scenes = Array.from({ length: 12 }, (_, at) => "Scene " + at + ". Ilse arrived in Couford, and then some.");
    const passages = passagesOf(scenes.join("\n") + "\n", 100);
    expect(passages.length).toBeGreaterThan(2);
    expect(passages.every(({ text }) => text.length < 2 * 100 + 60)).toBe(true);
    expect(passages.map(({ text }) => text).join("")).toBe(scenes.join("\n") + "\n");
  });

  test("keeps every passage but the one a line is inserted into, wherever it goes", () => {
    const scenes = Array.from({ length: 400 }, (_, at) => "Scene " + at + ". Ilse reached Couford by " + at + ".");
    const before = new Set(passagesOf(scenes.join("\n") + "\n", 600).map(({ text }) => text));
    for (const at of [3, 150, 390]) {
      const inserted = [...scenes.slice(0, at), "A note between two scenes.", ...scenes.slice(at)];
      const after = passagesOf(inserted.join("\n") + "\n", 600);
      expect(after.filter(({ text }) => !before.has(text)).length).toBe(1);
    }
  });

  test("keeps a held passage's lines wherever its words still stand, however the rest is cut", () => {
    const scenes = Array.from({ length: 200 }, (_, at) => "Scene " + at + ". Ilse reached Couford by " + at + ".");
    const text = scenes.join("\n") + "\n";
    const landed = passagesOf(text, 300).filter(({ to }) => to <= 150);
    const held = landed.map((passage) => passageMark("tale.md", passage));
    const at = landed.find(({ to }) => to >= 100)?.to;
    const note = "A note long enough to be read as a passage of its own, which runs on and on. ".repeat(8);
    const moved = [note, ...scenes.slice(0, at), note, ...scenes.slice(at)];
    const kept = new Set(passagesOf(moved.join("\n") + "\n", 700, held).map((passage) => passageMark("x", passage)));
    const words = (mark: string): string => mark.split(" ").at(-1) as string;
    const keptWords = new Set([...kept].map(words));
    expect(held.filter((mark) => !keptWords.has(words(mark)))).toEqual([]);
  });

  test("reads a short line inserted beside a held passage with that passage, never alone", () => {
    const scenes = Array.from({ length: 40 }, (_, at) => "Scene " + at + ". Ilse reached Couford by " + at + ".");
    const held = passagesOf(scenes.join("\n") + "\n", 300).map((passage) => passageMark("tale.md", passage));
    const moved = [...scenes.slice(0, 20), "A short note.", ...scenes.slice(20)];
    const after = passagesOf(moved.join("\n") + "\n", 300, held);
    const words = new Set(held.map((mark) => mark.split(" ").at(-1)));
    const fresh = after.filter((passage) => !words.has(passageMark("x", passage).split(" ").at(-1)));
    expect(fresh.length).toBe(1);
    expect(fresh[0]?.text).toContain("A short note.");
    expect(fresh[0]?.text).toContain("Scene ");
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

  test("reads the canon inside a reply's fence, or inside markup wrapping it, or the whole reply where there is none", () => {
    expect(fencedCanon("Here.\n\n```canon\nworld tale\n```\nDone.")).toBe("world tale\n");
    expect(fencedCanon("world tale\n\n")).toBe("world tale\n");
    expect(
      fencedCanon(
        '<invoke name="Write">\n<parameter name="content">world tale\n@s1\n  a.in = b\n</parameter>\n</invoke>\nDone.',
      ),
    ).toBe("world tale\n@s1\n  a.in = b\n");
  });

  test("takes a canon fence nested inside a longer fence of another language", () => {
    const reply = "Save this.\n\n````markdown\n```canon\nworld tale\nmoment s0\n```\n````\n";
    expect(fencedCanon(reply)).toBe("world tale\nmoment s0\n");
    expect(cutOff(reply)).toBe(false);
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

describe("a file that names another world", () => {
  test("blocks a world line naming another world than the one scribed into, naming the right one", () => {
    expect(worldFinding("world story\n@s1\n  a.in = b\n", "canon/a.canon", "exam")).toMatchObject({
      reason: "other-world",
      blocks: true,
      says: expect.stringContaining("write world exam"),
    });
    expect(worldFinding("world exam\n@s1\n  a.in = b\n", "canon/a.canon", "exam")).toBeNull();
  });
});

describe("a file that leaves out what its passage marks", () => {
  const passage = "Scene 7. Ilse arrived.\nScene 8. Nothing.\nScene 9. Tobin paid 70 coins.\n";
  const marks = /^Scene (\d+)\./gm;

  test("names each mark no stating line names as a word, and passes a file stating at them all", () => {
    const short = "world tale\nmoment s7 after s6\nmoment s8 after s7\n@s8\n  Tobin.purse - 4\n";
    expect(uncoveredFinding(passage, short, marks, "canon/a.canon")).toMatchObject({
      reason: "uncovered",
      blocks: true,
      says: expect.stringContaining("leaves out 2 of the passage's 3 marks: 7, 9;"),
    });
    const whole = short + "@s7\n  Ilse.in = Fen\n@s9 Tobin.purse + 70\n";
    expect(uncoveredFinding(passage, whole, marks, "canon/a.canon")).toBeNull();
  });

  test("takes neither a moment's declaration nor a comment for reading at its mark", () => {
    const declared = "world tale\nmoment s7 after s6\nmoment s8 after s7\nmoment s9 after s8 # s9\n";
    expect(uncoveredFinding(passage, declared, marks, "canon/a.canon")?.says).toContain("3 of the passage's 3");
    expect(uncoveredFinding(passage, declared + "@s7\n@s8\n@s9\n", marks, "canon/a.canon")).toBeNull();
  });

  test("does not take a mark inside a longer number for the mark", () => {
    expect(uncoveredFinding("Scene 7. Done.\n", "moment s17 after s16\n", marks, "canon/a.canon")?.reason).toBe(
      "uncovered",
    );
  });
});

describe("a canon file's lines on a sum", () => {
  const sums = new Set(["purse"]);

  test("keys each line by its moment and statement, notes and spacing aside, others left out", () => {
    const text = "world tale\n\nmoment s1\n@s1\n  Ann.purse - 3 ; note pay\n  Ann.in = Fen\n@s2 Bo.purse +3\n";
    const keys = [...sumLines(text, sums).keys()].map((key) => key.split("\u0000").join(" "));
    expect(keys).toEqual(["s1 Ann.purse - 3", "s2 Bo.purse + 3"]);
  });

  test("reads a line written unindented below a moment at that moment, as the build does", () => {
    const flat = [...sumLines("world tale\n@s1\nAnn.purse - 3\n\nAnn.purse - 3\n", sums).values()];
    expect(flat.map((lines) => lines.map((line) => [line.at, line.words]))).toEqual([
      [
        ["s1", "Ann.purse - 3"],
        ["s1", "Ann.purse - 3"],
      ],
    ]);
  });
});
