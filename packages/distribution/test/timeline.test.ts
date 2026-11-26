import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../dist/bin/cli.js", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/timeline/", import.meta.url));

interface Break {
  readonly law: string | null;
  readonly at: string;
  readonly follows: string | null;
  readonly reason: string;
  readonly line: string;
  readonly because: readonly { readonly says: string }[];
}

interface Timeline {
  readonly text: string;
  readonly breaks: number;
  readonly unread: number;
  readonly data: {
    readonly files: readonly string[];
    readonly breaks: readonly Break[];
    readonly problems: readonly { readonly path: string; readonly line: number; readonly problem: string }[];
    readonly schedule: readonly { readonly moment: string; readonly falls: string }[];
  };
}

describe("a timeline typed by hand, checked with no workspace and no world", () => {
  let home: string;
  const runs = new Map<string, { readonly exitCode: number; readonly stdout: string; readonly stderr: string }>();
  const timeline = async (folder: string, ...sources: string[]) => {
    const result = await execa("node", [CLI_PATH, "timeline", ...sources, "--json"], {
      cwd: join(FIXTURES, folder),
      env: { PATH: process.env["PATH"] ?? "", HOME: home },
      extendEnv: false,
      reject: false,
    });
    return { exitCode: result.exitCode ?? -1, stdout: result.stdout, stderr: result.stderr };
  };
  const answer = (id: string): Timeline => JSON.parse(runs.get(id)?.stdout ?? "") as Timeline;
  const falls = (id: string, moment: string): string | undefined =>
    answer(id).data.schedule.find((each) => each.moment === moment)?.falls;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "musai-timeline-"));
    const asked: [string, string, ...string[]][] = [
      ["holds", "trip", "."],
      ["one-file", "trip", "route.canon"],
      ["breaks", "broken", "route.canon"],
      ["zoned", "flights", "tokyo.canon"],
      ["unzoned", "naive", "tokyo.canon"],
      ["unread", "unread", "bad.canon"],
      ["outside", "trip", "../broken/route.canon"],
      ["missing", "trip", "nowhere.canon"],
      ["fare", "fare", "ferry.canon"],
    ];
    for (const [id, folder, ...sources] of asked) {
      runs.set(id, await timeline(folder, ...sources));
    }
  }, 60_000);

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("exits 0 when it holds, 7 on a break and 2 on an unread line or a refused path", () => {
    expect(Object.fromEntries([...runs].map(([id, run]) => [id, run.exitCode]))).toEqual({
      holds: 0,
      "one-file": 0,
      breaks: 7,
      zoned: 0,
      unzoned: 7,
      unread: 2,
      outside: 2,
      missing: 2,
      fare: 7,
    });
  });

  test("makes no workspace", async () => {
    expect(await readdir(home)).toEqual([]);
  });

  test("a folder gives its canon files and the canon blocks of its notes", () => {
    expect(answer("holds").data.files).toEqual(["notes/fair.md", "route.canon"]);
    expect(answer("one-file").data.files).toEqual(["route.canon"]);
  });

  test("a timeline that holds says when each moment starts, to the minute where it is fixed", () => {
    expect(answer("holds").breaks).toBe(0);
    expect(falls("holds", "sets-out")).toBe("at 1721-03-02T06:00");
    expect(falls("holds", "brennock")).toBe("1721-03-02T15:00 to 1721-03-02T18:00");
    expect(falls("holds", "doveport")).toBe("on 1721-03-04");
  });

  test("a date the gaps cannot reach breaks story time, each step quoted at its line", () => {
    const [first] = answer("breaks").data.breaks;
    expect(first).toMatchObject({ law: null, at: "harbour", follows: null });
    expect(first?.reason).toContain("9h short");
    expect(first?.line.split("\n")[0]).toMatch(/^route\.canon:10: /);
    expect(first?.because.map((cited) => cited.says)).toEqual([
      "moment harbour falls on 1721-03-05",
      "moment harbour comes after doveport",
      "moment doveport comes 3d after cair-dun",
      "moment cair-dun falls on 1721-03-03T09:00",
    ]);
  });

  test("a journey given less time than its fastest route breaks the travel law", () => {
    const journey = answer("breaks").data.breaks.find((each) => each.law === "roads");
    expect(journey?.at).toBe("cair-dun");
    expect(journey?.reason).toContain("takes at least 1d");
    expect(journey?.reason).toContain("6h short");
  });

  test("dates in their own UTC offsets hold where the same local times read as one clock break", () => {
    expect(answer("zoned").breaks).toBe(0);
    expect(falls("zoned", "lands")).toBe("at 2026-03-01T16:00");
    expect(answer("zoned").text).toContain("in UTC");
    expect(answer("unzoned").data.breaks[0]?.reason).toContain("2h short");
  });

  test("a line that cannot be read is named at its line with the nearest moment, and checks nothing", () => {
    const { unread, data } = answer("unread");
    expect(unread).toBe(1);
    expect(data.problems[0]).toMatchObject({ path: "bad.canon", line: 2 });
    expect(data.problems[0]?.problem).toContain("did you mean sets-out?");
  });

  test("a path outside the folder the call stands in, or none there, is refused", () => {
    expect(runs.get("outside")?.stderr).toContain("outside the folder the call stands in");
    expect(runs.get("missing")?.stderr).toContain("no such file or folder");
  });

  test("a requirement to pay holds at each moment it is triggered, not once for good", () => {
    const [unpaid, ...rest] = answer("fare").data.breaks;
    expect(rest).toEqual([]);
    expect(unpaid).toMatchObject({ law: "fare", at: "again" });
    expect(unpaid?.reason).toContain("without a payment of purse -2 there");
  });
});
