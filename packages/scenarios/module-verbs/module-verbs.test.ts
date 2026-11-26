import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  runScenario,
  runScenarioInto,
  SCENARIO_PRINCIPAL,
  type Scenario,
  type ScenarioRun,
  scenarioPath,
  stepEnvironment,
  stepInstant,
} from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI_PATH = join(REPO_ROOT, "packages", "distribution", "dist", "bin", "cli.js");
const SERVER_PATH = join(REPO_ROOT, "packages", "distribution", "dist", "bin", "mcp.js");

const SCENARIO = JSON.parse(await readFile(join(SCENARIO_DIR, "scenario.json"), "utf8")) as Scenario;
const LAST_STEP = SCENARIO.steps.at(-1)!;

interface Applied {
  readonly minted: readonly { readonly id: string; readonly kind: string; readonly record: Record<string, unknown> }[];
  readonly receipts: readonly string[];
}

interface Tested {
  readonly ok: boolean;
  readonly results: readonly { readonly host: string; readonly status: string }[];
}

describe("module-verbs: a module's operation is a verb under the module's name, run through the gates a pack's plan passes", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.outputs.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  });

  test("the note answers the same in-process and from the golden's replay", () => {
    const tested = parsed<Tested>("test-ledger");
    expect(tested.ok).toBe(true);
    const passed = tested.results.filter((result) => result.status === "pass").map((result) => result.host);
    expect(passed).toEqual(["in-process", "replay"]);
  });

  test("the verb drafts one claim holding the lines it was given, and its plan names the id its perform mints", () => {
    const planned = parsed<Applied>("note-plan");
    const performed = parsed<Applied>("note");
    expect(planned.minted.map((item) => item.kind)).toEqual(["claim"]);
    expect(planned.minted[0]!.record["rendering"]).toBe(
      "https://example.test/ledger/1 notes owl-3 reproduces; bat-2 holds",
    );
    expect(performed.minted.map((item) => item.id)).toEqual(planned.minted.map((item) => item.id));
  });

  test("a module's own refusal of its input reaches the caller as the input's fault, naming the operation", () => {
    expect(parsed<{ reason: string; about: readonly string[]; detail: string }>("note-on-a-name")).toMatchObject({
      reason: "invalid-input",
      about: ["fixture-ledger/note"],
      detail: expect.stringContaining("a note names what it is about by URL"),
    });
  });

  test("a module named for a kernel command leaves the command the kernel's", () => {
    expect(parsed<{ reason: string; about: readonly string[] }>("status-of-module-check")).toMatchObject({
      reason: "invalid-input",
      about: ["status"],
    });
  });
});

describe("over the built CLI and MCP server, the module's verb renders, lists and answers on the workspace the scenario left", () => {
  let workspace: string;
  let steps: ReadonlyMap<string, unknown>;
  let client: Client;

  const cli = async (args: readonly string[]) =>
    execa("node", [CLI_PATH, ...args, "--workspace", workspace], {
      cwd: workspace,
      env: stepEnvironment(LAST_STEP, REPO_ROOT),
      extendEnv: false,
      reject: false,
    });

  const noteArgs = (): string[] => [
    "fixture-ledger",
    "note",
    "--about",
    "https://example.test/ledger/1",
    "--line",
    "owl-3 reproduces",
    "--line",
    "bat-2 holds",
  ];

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-module-verbs-"));
    steps = await runScenarioInto(SCENARIO_DIR, workspace);
    const transport = new StdioClientTransport({
      command: "node",
      args: [SERVER_PATH, "--workspace", workspace, "--scope", "default", "--lab", "--json"],
      cwd: workspace,
      env: {
        ...getDefaultEnvironment(),
        PATH: scenarioPath(REPO_ROOT),
        MUSAI_NOW: stepInstant(LAST_STEP),
        MUSAI_PRINCIPAL: SCENARIO_PRINCIPAL,
      },
      stderr: "pipe",
    });
    client = new Client({ name: "musai-module-verbs-test", version: "0.0.0" });
    await client.connect(transport);
  });

  afterAll(async () => {
    try {
      await client?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("the text form is a table of what the verb would mint, one row per draft", async () => {
    const answered = await cli([...noteArgs(), "--plan"]);
    const [planned] = (steps.get("note-plan") as Applied).minted;

    expect(answered.exitCode).toBe(0);
    expect(answered.stdout.split("\n")).toEqual(["kind   id", `claim  ${planned!.id}`]);
  });

  test("the help lists the module's verbs under the module, and names the module whose name a kernel command holds", async () => {
    const top = await cli(["--help"]);
    const grouped = await cli(["fixture-ledger", "--help"]);

    expect(top.stdout).toMatch(/^ {2}fixture-ledger +module fixture-ledger's own verbs$/m);
    expect(top.stdout).toContain(
      "Module verbs withheld:\n  check: claimed by the kernel's own command check and module check's check/status@1",
    );
    expect(grouped.stdout).toMatch(/^ {2}note \[options\] +notes lines about a URL/m);
  });

  test("outside any workspace, an unknown command answers as the kernel always has, then says no module verb was read", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "musai-module-verbs-elsewhere-"));
    try {
      const run = (args: readonly string[]) =>
        execa("node", [CLI_PATH, ...args, "--workspace", elsewhere], {
          cwd: elsewhere,
          env: stepEnvironment(LAST_STEP, REPO_ROOT),
          extendEnv: false,
          reject: false,
        });
      const verb = await run(["fixture-ledger", "note", "--about", "x", "--line", "y"]);
      const typo = await run(["chek"]);
      const help = await run(["--help"]);

      expect(verb.exitCode).toBe(2);
      expect(verb.stderr.split("\n")).toEqual([
        "error: unknown command 'fixture-ledger'",
        expect.stringMatching(/^no module verb was read either: there is no workspace at /),
      ]);
      expect(typo.exitCode).toBe(2);
      expect(typo.stderr).toMatch(/^error: unknown command 'chek'\n\(Did you mean check\?\)\n/);
      expect(help.exitCode).toBe(0);
      expect(help.stderr).toBe("");
      expect(help.stdout).not.toContain("Module verbs withheld");
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  test("the operation's tool answers with the applied plan the verb's JSON form prints", async () => {
    const answered = await client.callTool({
      name: "fixture-ledger_note",
      arguments: {
        about: "https://example.test/ledger/1",
        line: ["owl-3 reproduces", "bat-2 holds"],
        plan: true,
      },
    });
    const viaCli = await cli([...noteArgs(), "--plan", "--json"]);

    expect(answered.structuredContent).toEqual(JSON.parse(viaCli.stdout));
    expect(answered.structuredContent).toEqual(steps.get("note-plan"));
  });
});
