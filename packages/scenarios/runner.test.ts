import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir, userInfo } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import {
  applyEdit,
  commitStep,
  deleteFolds,
  firstDifference,
  normalise,
  resolvePlaceholders,
  runScenario,
  runScenarioInto,
  SCENARIO_INSTANT,
  scenarioPath,
  stagedBy,
  stagingPrefix,
  stepInstant,
  withPlaceholderIds,
  writeRecording,
} from "@musai/test-support";
import { describe, expect, test, vi } from "vitest";

const context = { repo: "/r", scenarioDir: "/r/packages/scenarios/x", workspace: "/tmp/w" };

describe("scenario normalisation", () => {
  test("replaces the paths, commit shas and instants, and nothing else", () => {
    const sha = "a".repeat(40);
    const id = `sha256:${"b".repeat(64)}`;
    const text = `{"at":"${sha}","id":"${id}","when":"2026-01-01T00:00:00.000Z","where":"/tmp/w/.musai"}`;
    expect(normalise(text, context)).toBe(
      `{"at":"<commit>","id":"${id}","when":"<time>","where":"<workspace>/.musai"}`,
    );
  });

  test("a word spelled as the user running the suite is left as it is, since every step pins its principal", () => {
    const text = `{"performer":{"kind":"${userInfo().username}"}}`;
    expect(normalise(text, context)).toBe(text);
  });

  test("an instant git spells with a numeric offset is an instant too", () => {
    const text = '{"recency":"2026-01-01T00:00:00+00:00","later":"2026-01-01T02:00:00-01:30"}';
    expect(normalise(text, context)).toBe('{"recency":"<time>","later":"<time>"}');
  });

  test("a workspace spelled as the system resolves it is the workspace, as macOS spells a temporary one", async () => {
    const resolved = await mkdtemp(join(tmpdir(), "musai-normalise-"));
    const workspace = join(dirname(resolved), `link-${basename(resolved)}`);
    await symlink(resolved, workspace);
    try {
      expect(normalise(`"${realpathSync(workspace)}/.musai" "${workspace}/x"`, { ...context, workspace })).toBe(
        '"<workspace>/.musai" "<workspace>/x"',
      );
    } finally {
      await rm(workspace, { force: true });
      await rm(resolved, { recursive: true, force: true });
    }
  });

  test("a tool at a system directory reads alike on Linux and macOS, and a script's shebang is left alone", () => {
    const text = '[{"name":"sh","path":"/usr/bin/sh"},{"name":"sh","path":"/bin/sh"}] "#!/bin/sh\\n"';
    expect(normalise(text, context)).toBe(
      '[{"name":"sh","path":"<path>/sh"},{"name":"sh","path":"<path>/sh"}] "#!/bin/sh\\n"',
    );
  });

  test("a record id is never mistaken for a commit sha", () => {
    const id = `sha256:${"c".repeat(64)}`;
    expect(normalise(id, context)).toBe(id);
  });

  test("a pseudonym's key id, minted at random with the workspace key, is a placeholder, and its hash is left to the ids", () => {
    const hash = "d".repeat(64);
    const text = `{"principal":"pseudonym:8d0f4c62-5a1e-4b7a-9c3d-2e6f1a0b9c71:${hash}"}`;
    expect(normalise(text, context)).toBe(`{"principal":"pseudonym:<key>:${hash}"}`);
  });
});

describe("comparing a scenario's outputs with its recording", () => {
  const thisMachinesIds = { first: "3d".repeat(32), second: "4c".repeat(32) };
  const anotherMachinesIds = { first: "1f".repeat(32), second: "2e".repeat(32) };

  function steps(entries: ReadonlyArray<readonly [string, string]>): ReadonlyMap<string, string> {
    return new Map(entries);
  }

  test("an output holds against a recording of placeholders whichever ids the machine derived", () => {
    const outputs = (ids: typeof thisMachinesIds) =>
      steps([
        ["mint", `{"minted":["sha256:${ids.first}","sha256:${ids.second}"]}`],
        ["why", `{"claim":"sha256:${ids.second}","cites":["sha256:${ids.first}"]}`],
      ]);
    const recorded = steps([
      ["mint", '{"minted":["sha256:<id-1>","sha256:<id-2>"]}'],
      ["why", '{"claim":"sha256:<id-2>","cites":["sha256:<id-1>"]}'],
    ]);

    expect(firstDifference(outputs(thisMachinesIds), recorded)).toBeUndefined();
    expect(firstDifference(outputs(anotherMachinesIds), recorded)).toBeUndefined();
  });

  test("an output differing from its recording in one character outside an id fails", () => {
    const recorded = steps([["status", '{"id":"sha256:<id-1>","state":"holds"}']]);
    const actual = steps([["status", `{"id":"sha256:${thisMachinesIds.first}","state":"holdz"}`]]);

    expect(firstDifference(actual, recorded)?.id).toBe("status");
  });

  test("a recording that holds a derived id fails, since a recording holds placeholders only", () => {
    const text = `{"id":"sha256:${thisMachinesIds.first}"}`;

    expect(firstDifference(steps([["mint", text]]), steps([["mint", text]]))?.id).toBe("mint");
  });

  test("two recorded ids collapsing into one id in the run fail", () => {
    const recorded = steps([["mint", "sha256:<id-1> sha256:<id-2>"]]);
    const actual = steps([["mint", `sha256:${thisMachinesIds.first} sha256:${thisMachinesIds.first}`]]);

    expect(firstDifference(actual, recorded)?.id).toBe("mint");
  });

  test("two ids swapped between two steps fail, since first appearance fixes each placeholder", () => {
    const recorded = steps([
      ["mint", "sha256:<id-1> sha256:<id-2>"],
      ["list", "sha256:<id-1> sha256:<id-2>"],
    ]);
    const actual = steps([
      ["mint", `sha256:${thisMachinesIds.first} sha256:${thisMachinesIds.second}`],
      ["list", `sha256:${thisMachinesIds.second} sha256:${thisMachinesIds.first}`],
    ]);

    expect(firstDifference(actual, recorded)?.id).toBe("list");
  });

  test("an anchor label that prefixes an id is recorded with that id's placeholder", () => {
    const outputs = (labelled: string) =>
      steps([
        ["mint", `sha256:${thisMachinesIds.first} sha256:${thisMachinesIds.second}`],
        ["render", `{"path":"artifacts/${labelled.slice(0, 12)}.md"}`],
      ]);
    const recorded = steps([
      ["mint", "sha256:<id-1> sha256:<id-2>"],
      ["render", '{"path":"artifacts/<id-1:12>.md"}'],
    ]);

    expect(firstDifference(outputs(thisMachinesIds.first), recorded)).toBeUndefined();
    expect(firstDifference(outputs(thisMachinesIds.second), recorded)?.id).toBe("render");
  });

  test("a hex word shorter than any label is recorded as itself, whatever id it happens to begin", () => {
    const recorded = steps([["mint", "sha256:<id-1> a 1"]]);
    const actual = steps([["mint", `sha256:${"b".repeat(64)} a 1`]]);

    expect(firstDifference(actual, recorded)).toBeUndefined();
  });

  test("a list in id order holds against one recording whichever order this machine's ids give it", () => {
    const outputs = (x: string, y: string) => {
      const claims = [
        { claim: `sha256:${x}`, n: 1 },
        { claim: `sha256:${y}`, n: 2 },
      ].sort((a, b) => (a.claim < b.claim ? -1 : 1));
      return steps([
        ["mint", `{"minted":["sha256:${x}","sha256:${y}"]}`],
        ["adopt", JSON.stringify({ claims })],
      ]);
    };
    const recorded = steps([
      ["mint", '{"minted":["sha256:<id-1>","sha256:<id-2>"]}'],
      ["adopt", '{"claims":[{"claim":"sha256:<id-1>","n":1},{"claim":"sha256:<id-2>","n":2}]}'],
    ]);
    const ordered = new Map([["adopt", ["$.claims[*].claim"]]]);

    expect(firstDifference(outputs(thisMachinesIds.first, thisMachinesIds.second), recorded, ordered)).toBeUndefined();
    expect(firstDifference(outputs(thisMachinesIds.second, thisMachinesIds.first), recorded, ordered)).toBeUndefined();
    expect(firstDifference(outputs(thisMachinesIds.second, thisMachinesIds.first), recorded)?.id).toBe("adopt");
  });

  test("a run of ids printed in id order holds against one recording whichever order this machine's ids give it", () => {
    const outputs = (x: string, y: string) => {
      const [low, high] = [x, y].sort();
      return steps([
        ["mint", `{"minted":["sha256:${x}","sha256:${y}"]}`],
        [
          "fork",
          `{"about":["slug","sha256:${low}","sha256:${high}"],"detail":"forked: sha256:${low}, sha256:${high}"}`,
        ],
      ]);
    };
    const recorded = steps([
      ["mint", '{"minted":["sha256:<id-1>","sha256:<id-2>"]}'],
      ["fork", '{"about":["slug","sha256:<id-1>","sha256:<id-2>"],"detail":"forked: sha256:<id-1>, sha256:<id-2>"}'],
    ]);

    expect(firstDifference(outputs(thisMachinesIds.first, thisMachinesIds.second), recorded)).toBeUndefined();
    expect(firstDifference(outputs(thisMachinesIds.second, thisMachinesIds.first), recorded)).toBeUndefined();
  });

  test("a run of ids printed out of id order keeps its order, so a meaningful list is not sorted", () => {
    const outputs = (first: string, second: string) =>
      steps([
        ["mint", `{"minted":["sha256:${thisMachinesIds.first}","sha256:${thisMachinesIds.second}"]}`],
        ["chain", `{"chain":["sha256:${first}","sha256:${second}"]}`],
      ]);
    const recorded = steps([
      ["mint", '{"minted":["sha256:<id-1>","sha256:<id-2>"]}'],
      ["chain", '{"chain":["sha256:<id-2>","sha256:<id-1>"]}'],
    ]);

    expect(firstDifference(outputs(thisMachinesIds.second, thisMachinesIds.first), recorded)).toBeUndefined();
    expect(firstDifference(outputs(thisMachinesIds.first, thisMachinesIds.second), recorded)?.id).toBe("chain");
  });

  test("a list declared in id order and printed out of it is refused", () => {
    const actual = steps([
      ["mint", `sha256:${thisMachinesIds.second} sha256:${thisMachinesIds.first}`],
      ["list", `{"supersedes":["sha256:${thisMachinesIds.second}","sha256:${thisMachinesIds.first}"]}`],
    ]);

    expect(() => withPlaceholderIds(actual, new Map([["list", ["$.supersedes[*]"]]]))).toThrow(/out of the ids' order/);
  });

  test("a list in id order naming an id no earlier step printed is refused, since its place would follow the id", () => {
    const actual = steps([["list", `{"supersedes":["sha256:${thisMachinesIds.first}"]}`]]);

    expect(() => withPlaceholderIds(actual, new Map([["list", ["$.supersedes[*]"]]]))).toThrow(/no earlier step/);
  });

  test("a path in id order that names no list in the output is refused", () => {
    const actual = steps([["list", '{"supersedes":[]}']]);

    expect(() => withPlaceholderIds(actual, new Map([["list", ["$.superseded[*]"]]]))).toThrow(/names no list/);
  });

  test("one id is one placeholder in every step of a scenario, and two ids are two", () => {
    const placeheld = withPlaceholderIds(
      new Map([
        ["mint", `sha256:${thisMachinesIds.first} sha256:${thisMachinesIds.second}`],
        ["list", `sha256:${thisMachinesIds.second}`],
        ["show", `sha256:${thisMachinesIds.first} sha256:${thisMachinesIds.first}`],
      ]),
    );

    expect([...placeheld]).toEqual([
      ["mint", "sha256:<id-1> sha256:<id-2>"],
      ["list", "sha256:<id-2>"],
      ["show", "sha256:<id-1> sha256:<id-1>"],
    ]);
  });
});

describe("placeholders", () => {
  test("reads a field of an earlier step's parsed output by dotted path", () => {
    const parsed = new Map<string, unknown>([["book", { minted: [{ id: "sha256:x", record: { slot: "s1" } }] }]]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder the scenario runner resolves, not a template
    const resolved = resolvePlaceholders(["status", "${book.minted.0.record.slot}", "$WORKSPACE"], {
      ...context,
      cli: "",
      parsed,
    });
    expect(resolved).toEqual(["status", "s1", "/tmp/w"]);
  });
});

describe("the environment the binary runs under", () => {
  test.skipIf(process.platform === "win32")(
    "declares its PATH: the running node, the repository's bin, the system directories, and nothing from the invoking shell",
    () => {
      expect(scenarioPath("/r").split(delimiter)).toEqual([
        dirname(process.execPath),
        "/r/node_modules/.bin",
        "/usr/bin",
        "/bin",
      ]);
    },
  );
});

describe("the steps that prepare what the binary reads", () => {
  test("a commit step answers the same commit and tree over two fresh repositories", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-commit-"));
    try {
      await mkdir(join(root, "from"));
      await writeFile(join(root, "from", "README"), "one tree\n");
      await writeFile(join(root, "from", "tool"), "#!/usr/bin/env node\n", { mode: 0o755 });
      const answers = [];
      for (const name of ["first", "second"]) {
        const workspace = join(root, name);
        await mkdir(workspace);
        answers.push(
          await commitStep(
            { repo: "$WORKSPACE/checkout", from: join(root, "from"), message: "one tree" },
            { ...context, workspace, cli: "", parsed: new Map() },
          ),
        );
      }
      expect(answers[0]!.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(answers[1]).toEqual(answers[0]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a json edit resolves $WORKSPACE in a string leaf and writes JSON that parses back when the path holds a backslash", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-edit-"));
    try {
      const workspace = join(root, "back\\slash");
      await mkdir(workspace);
      await applyEdit(
        { path: "$WORKSPACE/checkouts.json", json: { checkout: { directory: "$WORKSPACE/checkout" }, depth: 1 } },
        { ...context, workspace, cli: "", parsed: new Map() },
      );
      expect(JSON.parse(await readFile(join(workspace, "checkouts.json"), "utf8"))).toEqual({
        checkout: { directory: `${workspace}/checkout` },
        depth: 1,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("the replay's fold deletion", () => {
  test("removes each scope's fold, and nothing else", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-folds-"));
    try {
      const scope = join(root, "scopes", "default");
      await mkdir(scope, { recursive: true });
      for (const file of ["index.sqlite", "verification.sqlite"]) {
        await writeFile(join(scope, file), "");
      }
      await deleteFolds(root);
      expect(await readdir(scope)).toEqual(["verification.sqlite"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("a step's own instant", () => {
  test("a step declaring no `now` runs at SCENARIO_INSTANT, and one declaring one runs at it", () => {
    expect(stepInstant({ id: "s" })).toBe(SCENARIO_INSTANT);
    expect(stepInstant({ id: "s", now: "2020-06-15T00:00:00.000Z" })).toBe("2020-06-15T00:00:00.000Z");
  });
});

describe("where a scenario runs", () => {
  test("two runs of one scenario at once each hold in a workspace of their own, gone afterwards", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-concurrent-"));
    try {
      await writeFile(
        join(root, "scenario.json"),
        JSON.stringify({
          steps: [
            { id: "init", args: ["init", "$WORKSPACE"] },
            { id: "note", edit: { path: "$WORKSPACE/note.txt", append: "hello" } },
            { id: "status", args: ["status", "no-such-claim"], exit: 2 },
          ],
          replay: ["status"],
          holds: [],
        }),
      );
      vi.stubEnv("MUSAI_SCENARIO_RECORD", "1");
      await runScenario(root);
      vi.unstubAllEnvs();
      const [one, two] = await Promise.all([runScenario(root), runScenario(root)]);

      expect(one.workspace).not.toBe(two.workspace);
      expect(dirname(dirname(one.workspace))).toBe(tmpdir());
      expect(one.outputs).toEqual(two.outputs);
      await expect(stat(one.workspace)).rejects.toThrow("ENOENT");
      await expect(stat(dirname(two.workspace))).rejects.toThrow("ENOENT");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("recording a scenario", () => {
  test("a staging name gives back the host and pid that staged it, whatever characters the host holds", () => {
    for (const host of ["plain", "under_scored", "dotted.host_name", "ünïcode"]) {
      expect(stagedBy(`${stagingPrefix(host, 4242)}AbC123`)).toEqual({ host, pid: 4242 });
    }
    expect(stagedBy(".recording-under_scored_4242_AbC123")).toBeNull();
    expect(stagedBy(".recording-no-pid-here")).toBeNull();
  });

  test("recordings of one scenario at once all land, removing a stale output and a killed recording's staging on this host, and keeping another host's", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "scenario-recording-")), "expected");
    try {
      await mkdir(dir);
      await writeFile(join(dir, "gone.stdout"), "a step no longer in the scenario");
      const killed = spawnSync(process.execPath, ["-e", ""]).pid!;
      const left = `${stagingPrefix(hostname(), killed)}left`;
      await mkdir(join(dir, left));
      await writeFile(join(dir, left, "step-0.stdout"), "half written");
      const kept = [`${stagingPrefix("another_host.example", killed)}writing`, ".recording-named-by-nothing-it-reads"];
      for (const elsewhere of kept) {
        await mkdir(join(dir, elsewhere));
      }
      const outputs = new Map(Array.from({ length: 50 }, (_, at) => [`step-${at}`, `output ${at}\n`]));
      for (let round = 0; round < 10; round++) {
        await Promise.all(Array.from({ length: 4 }, () => writeRecording(dir, outputs)));
      }

      expect((await readdir(dir)).sort()).toEqual([...[...outputs.keys()].map((id) => `${id}.stdout`), ...kept].sort());
      expect(await readFile(join(dir, "step-7.stdout"), "utf8")).toBe("output 7\n");
    } finally {
      await rm(dirname(dir), { recursive: true, force: true });
    }
  });
});

describe("what the binary printed", () => {
  test("both streams of every CLI step reach the run", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-streams-"));
    vi.stubEnv("MUSAI_SCENARIO_RECORD", "1");
    try {
      await writeFile(
        join(root, "scenario.json"),
        JSON.stringify({
          steps: [
            { id: "init", args: ["init", "$WORKSPACE"] },
            { id: "author", args: ["status", "no-such-claim"], exit: 2 },
          ],
          replay: [],
          holds: [],
        }),
      );
      const run = await runScenario(root);
      const refusal = (id: string) => JSON.parse(run.printed.get(id)!.stderr) as { reason: string; about: string[] };

      expect(run.printed.get("init")).toEqual({ stdout: run.raw.get("init"), stderr: "" });
      expect(run.printed.get("author")).toEqual({ stdout: "", stderr: run.raw.get("author") });
      expect(refusal("author").reason).toBe("no-such-record");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("running a scenario into a directory the caller owns", () => {
  test("leaves the directory in place, with the steps' effects in it", async () => {
    const root = await mkdtemp(join(tmpdir(), "scenario-into-"));
    try {
      const scenarioDir = join(root, "scenario");
      const workspace = join(root, "workspace");
      await mkdir(scenarioDir);
      await mkdir(workspace);
      await writeFile(
        join(scenarioDir, "scenario.json"),
        JSON.stringify({
          steps: [{ id: "note", edit: { path: "$WORKSPACE/note.txt", append: "hello" } }],
          replay: [],
          holds: [],
        }),
      );
      await runScenarioInto(scenarioDir, workspace);
      expect(await readFile(join(workspace, "note.txt"), "utf8")).toBe("hello");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("a step acts only inside the run's own directory", () => {
  const outsideSteps: Readonly<Record<string, (outside: string) => object>> = {
    "an edit removing a file": (outside) => ({ id: "s", edit: { path: join(outside, "kept.txt"), remove: true } }),
    "an edit writing a file": (outside) => ({ id: "s", edit: { path: join(outside, "kept.txt"), append: "x" } }),
    "a copy over a directory": (outside) => ({ id: "s", copy: { from: "$SCENARIO", to: outside } }),
    "a commit emptying a repository": (outside) => ({ id: "s", commit: { repo: outside, from: "$SCENARIO" } }),
    "a CLI step making its directory": (outside) => ({ id: "s", args: ["doctor"], in: join(outside, "made") }),
  };

  for (const [kind, step] of Object.entries(outsideSteps)) {
    test(`refuses ${kind} outside it before acting`, async () => {
      const root = await mkdtemp(join(tmpdir(), "scenario-guard-"));
      const outside = await mkdtemp(join(tmpdir(), "scenario-outside-"));
      try {
        const scenarioDir = join(root, "scenario");
        await mkdir(scenarioDir);
        await writeFile(join(outside, "kept.txt"), "kept");
        await writeFile(
          join(scenarioDir, "scenario.json"),
          JSON.stringify({ steps: [step(outside)], replay: [], holds: [] }),
        );

        await expect(runScenarioInto(scenarioDir, join(root, "workspace"))).rejects.toThrow(
          "outside the run's own directory",
        );

        expect(await readdir(outside)).toEqual(["kept.txt"]);
        expect(await readFile(join(outside, "kept.txt"), "utf8")).toBe("kept");
      } finally {
        await rm(root, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
      }
    });
  }
});
