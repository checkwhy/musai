import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@musai/mcp";
import { initWorkspace } from "@musai/store";
import { fixedClock, makeCheckout, operatorEnvironment } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { MUSAI_MCP } from "../../src/mcp/extension.js";
import { MUSAI } from "../../src/musai.js";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));
const SERVER_PATH = fileURLToPath(new URL("../../dist/bin/mcp.js", import.meta.url));

/** Exits 0 while `tracked.txt` holds what the checkout committed. */
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];

const EVERYDAY_VERBS = ["check", "status", "why", "scribe"];

const PUBLIC_VERBS = [
  ...EVERYDAY_VERBS,
  "docs",
  "doctor",
  "drop",
  "init",
  "map",
  "private",
  "read",
  "render",
  "timeline",
  "view",
];

const START_LINE = MUSAI.startHere ?? "";

/** A command line's arguments as a shell splits them, double quotes holding one together. */
function argumentsOf(line: string): string[] {
  return [...line.replace(/, then\s*$/, "").matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2]!);
}

/** The command names a help text lists under its command headings, from the first of them. */
function commandsListed(help: string, from = /^(Commands|Every day|More):$/m): string[] {
  const start = from.exec(help);
  const listed = start === null ? "" : help.slice(start.index);
  return listed
    .split("\n")
    .map((line) => /^ {2}(\S+)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined && name !== "help");
}

describe("the surface a stranger meets first", () => {
  let workspace: string;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-cli-surface-"));
    await initWorkspace(workspace, { now: fixedClock("2026-10-01T00:00:00.000Z") });
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("the help lists the public verbs, lab, mcp and a start line", async () => {
    const { stdout, stderr } = await execa("node", [CLI_PATH, "--help"], { reject: false });
    const help = stdout + stderr;

    expect(commandsListed(help).sort()).toEqual([...PUBLIC_VERBS, "lab", "mcp"].sort());
    expect(help).toContain(START_LINE);
  });

  test("the help lists the four everyday verbs first, under their own heading", async () => {
    const { stdout, stderr } = await execa("node", [CLI_PATH, "--help"], { reject: false });
    const help = stdout + stderr;
    const everyday = help.slice(help.indexOf("Every day:"), help.indexOf("More:"));

    expect(commandsListed(everyday, /^Every day:$/m)).toEqual(EVERYDAY_VERBS);
  });

  test("a folded verb answers with the operation its flag selects and refuses another's flag", async () => {
    const project = await mkdtemp(join(tmpdir(), "musai-folded-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    await writeFile(join(project, "draft.md"), "The parser rejects a trailing comma.\n");
    const run = (args: string[]) =>
      execa("node", [CLI_PATH, ...args, "--workspace", workspace], { cwd: project, reject: false });

    const audited = await run(["status", "--file", "draft.md"]);
    const mixed = await run(["status", "--file", "draft.md", "--if-changed", "draft.md"]);
    const stray = await run(["why", "anything", "--script", "-", "--full"]);

    expect(audited.stdout).toContain("no claim · L1");
    expect(mixed.exitCode).toBe(2);
    expect(mixed.stderr).toContain("each asks status a different question");
    expect(stray.exitCode).toBe(2);
    expect(stray.stderr).toContain("why --script takes no --full");
  });

  test("the CLI names itself by the binary a stranger types, and its start line uses that name", async () => {
    const { stdout, stderr } = await execa("node", [CLI_PATH, "--help"], { reject: false });

    expect(stdout + stderr).toMatch(/^Usage: musai /m);
    expect(START_LINE).toMatch(/^Start here, in any repository: musai\n/);
  });

  test("the help opens by saying when to reach for it, before its verbs", async () => {
    const { stdout, stderr } = await execa("node", [CLI_PATH, "--help"], { reject: false });
    const help = (stdout + stderr).replace(/\s+/g, " ");

    expect(help.indexOf("Reach for musai before saying that something works")).toBeLessThan(help.indexOf("Every day:"));
    expect(help).toContain("musai status --file <draft>");
  });

  test("check's help says what a tool is", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "check", "--help"]);

    expect(stdout).toMatch(/--tool <value> +a program the command reaches for by name/);
  });

  test("the start line holds in a fresh project, the bare command making the operator's workspace in their home", async () => {
    const project = await mkdtemp(join(tmpdir(), "musai-start-line-"));
    const home = await mkdtemp(join(tmpdir(), "musai-start-line-home-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    await execa("git", ["init", "--quiet", project]);
    await writeFile(join(project, "passes.test.mjs"), 'import test from "node:test";\ntest("passes", () => {});\n');
    await execa("git", ["-C", project, "add", "-A"]);
    await execa("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "t"]);
    const env = operatorEnvironment(home);
    const musai = (args: string[]) =>
      execa("node", [CLI_PATH, ...args], { cwd: project, env, extendEnv: false, reject: false });

    const [first] = START_LINE.split("\n")[0]!.split(": musai").slice(1).map(argumentsOf);

    const checked = await musai(first!);

    expect(checked.exitCode, checked.stdout + checked.stderr).toBe(0);
    expect(checked.stdout).toMatch(/^No checked claims here yet/);
    expect(checked.stderr).toContain(`made the workspace ${join(home, ".musai")}`);
    expect(await readdir(project)).not.toContain(".musai");
  }, 120_000);

  test("a refusal naming a near claim prints the command that asks for it next", async () => {
    const project = await mkdtemp(join(tmpdir(), "musai-next-call-"));
    const home = await mkdtemp(join(tmpdir(), "musai-next-call-home-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    await writeFile(join(project, "ok.js"), "process.exit(0);\n");
    const env = operatorEnvironment(home);
    const musai = (args: string[]) =>
      execa("node", [CLI_PATH, ...args], { cwd: project, env, extendEnv: false, reject: false });
    const checked = await musai(["check", "ok.js exits cleanly", "--json", "--", "node", "ok.js"]);
    const { short } = JSON.parse(checked.stdout) as { short: string };

    const asked = await musai(["status", "Is it still true that ok.js exits cleanly?", "--plan"]);
    const json = await musai(["status", "Is it still true that ok.js exits cleanly?", "--plan", "--json"]);

    expect(asked.stderr.split("\n").at(-1)).toBe(`next: musai status ${short}`);
    expect(JSON.parse(json.stderr)).toMatchObject({ next: [{ operation: "claim.status", input: { claim: short } }] });
  }, 120_000);

  test("a second path after one --reads is refused, naming the word and how to repeat the flag, before anything runs", async () => {
    const project = await mkdtemp(join(tmpdir(), "musai-reads-twice-"));
    const home = await mkdtemp(join(tmpdir(), "musai-reads-twice-home-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    await writeFile(join(project, "check.js"), "process.exit(0);\n");
    await writeFile(join(project, "data.json"), "{}\n");

    const refused = await execa(
      "node",
      [CLI_PATH, "check", "it reads", "--reads", "check.js", "data.json", "--", "node", "check.js"],
      { cwd: project, env: operatorEnvironment(home), extendEnv: false, reject: false },
    );

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain(
      "refusing data.json: it stands before --, so it would run as the start of the command; a flag takes one value each time, so repeat it, as --reads a --reads b",
    );
    expect(await readdir(home)).toEqual([]);
  });

  test("a target written as a bracketed list is refused, naming how to repeat the flag, before anything runs", async () => {
    const project = await mkdtemp(join(tmpdir(), "musai-targets-list-"));
    const home = await mkdtemp(join(tmpdir(), "musai-targets-list-home-"));
    onTestFinished(() => rm(project, { recursive: true, force: true }));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    await writeFile(join(project, "check.js"), "process.exit(0);\n");

    const refused = await execa(
      "node",
      [CLI_PATH, "check", "it holds per version", "--targets", '["a","b"]', "--", "node", "check.js", "{target}"],
      { cwd: project, env: operatorEnvironment(home), extendEnv: false, reject: false },
    );

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain(
      'refusing --targets ["a","b"]: a flag takes one value each time, so repeat it, as --targets a --targets b',
    );
    expect(await readdir(home)).toEqual([]);
  });

  test("under --json, a first check that is refused leaves stderr its refusal's canonical JSON alone", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-first-check-home-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));

    const refused = await execa("node", [CLI_PATH, "check", "tests pass", "--json", "--", "node", "--test"], {
      cwd: home,
      env: operatorEnvironment(home),
      extendEnv: false,
      reject: false,
    });

    expect(refused.exitCode).toBe(2);
    expect(JSON.parse(refused.stderr)).toMatchObject({ reason: "invalid-input" });
    expect(JSON.parse(refused.stderr).detail).toContain("is the home directory");
  });

  test("a lab verb answers under lab, nested groups included", async () => {
    const listed = await execa("node", [CLI_PATH, "lab", "key", "list", "--workspace", workspace]);
    const help = await execa("node", [CLI_PATH, "lab", "--help"]);

    expect(listed.exitCode).toBe(0);
    expect(commandsListed(help.stdout)).toEqual(expect.arrayContaining(["module", "key", "rule", "keep"]));
  });

  test("--version prints the distribution's version", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "--version"]);

    expect(stdout.trim()).toBe(MUSAI.version);
  });

  test("help names each argument once", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "status", "--help"]);

    expect(stdout).not.toMatch(/claim\s+claim/);
  });

  test("MCP lists the public verbs by default, and every tool when started for lab", async () => {
    const context = { workspace, scope: "default", now: fixedClock("2026-10-01T00:00:00.000Z") };
    const listed = async (lab: boolean): Promise<string[]> => {
      const server = createMcpServer(MUSAI_MCP, context, { lab, json: true });
      const client = new Client({ name: "surface-client", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        return (await client.listTools()).tools.map((tool) => tool.name);
      } finally {
        await client.close();
      }
    };

    const publicTools = await listed(false);
    const labTools = await listed(true);

    expect(publicTools.sort()).toEqual(
      [
        "architecture_map",
        "check_run",
        "claim_cite",
        "claim_drop",
        "claim_impact",
        "claim_read",
        "claim_script",
        "claim_status",
        "claim_why",
        "docs_check",
        "doctor_run",
        "draft_audit",
        "private_declare",
        "render_markdown",
        "scribe_run",
        "timeline_check",
        "view",
        "workspace_init",
      ].sort(),
    );
    expect(labTools).toEqual(expect.arrayContaining([...publicTools, "ruling_make", "fork_keep"]));
  });

  test("a verb that runs a module prints no warning about the type stripping it compiles with", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    await execa("node", [CLI_PATH, "--workspace", checkout.dir, "init"]);
    const { stderr } = await execa(
      "node",
      [CLI_PATH, "check", "--workspace", checkout.dir, "node runs", "--", "node", "-e", ""],
      { cwd: checkout.dir },
    );

    expect(stderr).not.toContain("ExperimentalWarning");
  });

  test("check takes a rule in place of a command, and names the rules there are when none answers", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    await execa("node", [CLI_PATH, "--workspace", checkout.dir, "init"]);

    const { stderr, exitCode } = await execa(
      "node",
      [CLI_PATH, "check", "--workspace", checkout.dir, "x", "--rule", "nobody/ships-this"],
      { reject: false },
    );

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("no installed module contributes nobody/ships-this");
    expect(stderr).toContain("the rules installed here: none");
  });

  test("why --plan names the tree that moved and runs nothing", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    const cli = (args: readonly string[]) =>
      execa("node", [CLI_PATH, ...args, "--workspace", checkout.dir], { cwd: checkout.dir });
    await cli(["init", checkout.dir]);
    await execa("node", [CLI_PATH, "check", "--workspace", checkout.dir, "node runs", "--", "node", "-e", ""], {
      cwd: checkout.dir,
    });
    const runs = (
      await execa("git", ["--git-dir", join(checkout.dir, ".musai"), "rev-parse", "refs/heads/scope/default"])
    ).stdout;

    await writeFile(join(checkout.dir, "tracked.txt"), "moved");
    const { stdout } = await cli(["why", "node runs", "--plan"]);
    const after = (
      await execa("git", ["--git-dir", join(checkout.dir, ".musai"), "rev-parse", "refs/heads/scope/default"])
    ).stdout;

    expect(stdout).toContain("the working tree `tree` moved");
    expect(after).toBe(runs);
  });

  test("check run from inside a repository into a workspace outside it checks the repository it is run in", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    const elsewhere = await mkdtemp(join(tmpdir(), "musai-cli-workspace-elsewhere-"));
    onTestFinished(() => rm(elsewhere, { recursive: true, force: true }));
    await execa("node", [CLI_PATH, "--workspace", elsewhere, "init"]);

    const { stdout } = await execa(
      "node",
      [CLI_PATH, "--workspace", elsewhere, "check", "--json", "the tracked file says hello", "--", ...TRACKED_IS_HELLO],
      { cwd: checkout.dir },
    );

    expect(JSON.parse(stdout)).toMatchObject({ label: "holds" });
  });

  test("`musai mcp` serves the tools over stdio after the global options, and --help ends on how to register it", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    const workspace = await mkdtemp(join(tmpdir(), "musai-mcp-verb-workspace-"));
    onTestFinished(() => rm(workspace, { recursive: true, force: true }));
    await execa("node", [CLI_PATH, "--workspace", workspace, "init"]);
    const client = new Client({ name: "surface-client", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: "node",
        args: [CLI_PATH, "--workspace", workspace, "mcp"],
        cwd: checkout.dir,
        env: { ...getDefaultEnvironment(), MUSAI_PRINCIPAL: "surface-test" },
      }),
    );
    onTestFinished(() => client.close());

    const answered = await client.callTool({
      name: "check_run",
      arguments: { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    });

    expect(answered.structuredContent).toBeUndefined();
    expect(answered.content).toEqual([
      { type: "text", text: expect.stringMatching(/^✓ holds · [0-9a-f]{12} · exit 0\n/) },
    ]);
    const help = (await execa("node", [CLI_PATH, "--help"])).stdout;
    expect(help).toMatch(/^ {2}mcp {2,}serve these verbs as MCP tools over stdio$/m);
    expect(help).toMatch(/claude mcp add musai -- musai mcp\s*$/);
    expect((await execa("node", [CLI_PATH, "mcp", "--help"])).stdout).toContain("claude mcp add musai -- musai mcp");
  });

  test("an MCP server launched inside a repository checks the repository it was launched in", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    const elsewhere = await mkdtemp(join(tmpdir(), "musai-mcp-workspace-elsewhere-"));
    onTestFinished(() => rm(elsewhere, { recursive: true, force: true }));
    await execa("node", [CLI_PATH, "--workspace", elsewhere, "init"]);
    const client = new Client({ name: "surface-client", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: "node",
        args: [SERVER_PATH, "--workspace", elsewhere],
        cwd: checkout.dir,
        env: { ...getDefaultEnvironment(), MUSAI_PRINCIPAL: "surface-test" },
      }),
    );
    onTestFinished(() => client.close());

    const answered = await client.callTool({
      name: "check_run",
      arguments: { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    });

    expect(answered.isError, JSON.stringify(answered.content)).not.toBe(true);
    expect(answered.content).toEqual([{ type: "text", text: expect.stringMatching(/^✓ holds · /) }]);
  });
});
