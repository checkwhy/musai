import { describe, expect, test } from "vitest";
import { reportedPaths, sandboxReports, watchProfile } from "../src/sandbox.js";

const TOP = "/private/tmp/tree";
const BIN = "/private/tmp/bin";

function line(process: string, pid: number, operation: string, path: string): string {
  return `2026-11-20 10:00:00.000 Df kernel[0:1] (Sandbox) Sandbox: ${process}(${pid}) allow ${operation} ${path}`;
}

describe("a run watched by a sandbox that reports what it allows", () => {
  test("its profile reports reads and creations under the folder, every program run, and looks into PATH", () => {
    expect(watchProfile(TOP, BIN)).toBe(
      [
        "(version 1)",
        "(allow default)",
        "(allow process-exec* (with report))",
        `(allow file-read* file-write-create (subpath "${TOP}") (with report))`,
        `(allow file-read-metadata (subpath "${BIN}") (with report))`,
      ].join("\n"),
    );
    expect(watchProfile(TOP)).not.toContain(BIN);
  });

  test("a log that dropped messages yields no reports, as the run's reads are not all known", () => {
    const log = [line("cat", 1, "file-read-data", `${TOP}/a`), "=== Messages dropped during live streaming"].join("\n");
    expect(sandboxReports(log)).toBeNull();
  });

  test("names each file read or inspected, each listing, and each file made, relative to the folder", () => {
    const log = [
      'Filtering the log data using "sender == \\"Sandbox\\""',
      line("ls", 7, "file-read-data", TOP),
      line("ls", 7, "file-read-data", `${TOP}/src`),
      line("cat", 8, "file-read-data", `${TOP}/src/a b.ts`),
      line("sh", 9, "file-read-metadata", `${TOP}/link`),
      line("sh", 9, "file-write-create", `${TOP}/out.txt`),
      line("cat", 8, "file-read-data", "/private/tmp/tree-other/x"),
      line("sh", 9, "file-read-metadata", TOP),
    ].join("\n");
    const paths = reportedPaths(sandboxReports(log)!, TOP, undefined, new Set([TOP, `${TOP}/src`]));
    expect(paths).toStrictEqual({
      found: ["./", "link", "src/", "src/a b.ts"],
      named: ["link", "src/a b.ts"],
      followed: [],
      created: ["out.txt"],
      executed: [],
      stray: [],
    });
  });

  test("a directory a process listed and then opened a file directly in is followed", () => {
    const log = [line("node", 3, "file-read-data", `${TOP}/lib`), line("node", 3, "file-read-data", `${TOP}/lib/a.js`)];
    const other = [
      line("node", 3, "file-read-data", `${TOP}/lib`),
      line("cat", 4, "file-read-data", `${TOP}/lib/a.js`),
    ];
    const directories = new Set([`${TOP}/lib`]);
    expect(reportedPaths(sandboxReports(log.join("\n"))!, TOP, undefined, directories).followed).toStrictEqual([
      "lib/",
    ]);
    expect(reportedPaths(sandboxReports(other.join("\n"))!, TOP, undefined, directories).followed).toStrictEqual([]);
  });

  test("a program run through PATH is named by the link its process looked up there", () => {
    const log = [
      line("sh", 5, "file-read-metadata", `${BIN}/node`),
      line("sh", 5, "process-exec*", "/opt/node/v26/bin/node"),
      line("node", 5, "process-exec*", "/bin/cat"),
    ].join("\n");
    expect(reportedPaths(sandboxReports(log)!, TOP, BIN, new Set()).executed).toStrictEqual([
      { path: `${BIN}/node`, ran: true },
      { path: "/bin/cat", ran: true },
    ]);
  });
});
