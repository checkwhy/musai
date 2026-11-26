import { delimiter } from "node:path";
import { describe, expect, test } from "vitest";
import { programsSearched } from "../src/trace.js";

const SEARCH = ["/opt/node/bin", "/usr/bin", "/bin"].join(delimiter);

describe("a watched run names the programs it ran", () => {
  test("a program run out of a directory on the search path is found by name, once, sorted", () => {
    const found = programsSearched(
      [
        { path: "/usr/bin/sh", ran: true },
        { path: "/opt/node/bin/node", ran: true },
        { path: "/usr/bin/sh", ran: true },
        { path: "/bin/sh", ran: true },
      ],
      SEARCH,
    );
    expect(found).toStrictEqual({
      found: [
        { name: "node", path: "/opt/node/bin/node" },
        { name: "sh", path: "/usr/bin/sh" },
      ],
      absent: [],
    });
  });

  test("a program sought on the search path and never run is absent; one run by a path elsewhere needs no name", () => {
    const found = programsSearched(
      [
        { path: "/opt/node/bin/python3", ran: false },
        { path: "/usr/bin/python3", ran: false },
        { path: "/usr/lib/git-core/git-remote-http", ran: true },
        { path: "/work/tree/bin/canon", ran: true },
      ],
      SEARCH,
    );
    expect(found).toStrictEqual({ found: [], absent: ["python3"] });
  });
});
