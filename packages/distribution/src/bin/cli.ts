#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { exitCodeForClass } from "@musai/records";
import { oldNodeRefusal } from "../node-version.js";

const SERVER_ENTRY = fileURLToPath(new URL("./mcp.js", import.meta.url));

const MCP_USAGE =
  "Usage: musai mcp [--workspace <dir>] [--scope <name>] [--lab] [--json]\n" +
  "Serves the verbs as MCP tools over stdio; register it with: claude mcp add musai -- musai mcp\n" +
  "Each tool answers in the sentences the CLI prints; --json adds the JSON as structured content, for a program\n";

/** The server's arguments where the command is `mcp`, after the global options both share. */
function mcpArguments(argv: readonly string[]): string[] | undefined {
  const carried: string[] = [];
  for (let at = 2; at < argv.length; at++) {
    const word = argv[at]!;
    if (word === "--workspace" || word === "--scope") {
      carried.push(word, argv[++at] ?? "");
    } else if (!word.startsWith("-")) {
      return word === "mcp" ? [...carried, ...argv.slice(at + 1)] : undefined;
    } else {
      return undefined;
    }
  }
  return undefined;
}

// The server runs as the sibling entry, so no other verb loads the MCP SDK.
function serveMcp(args: readonly string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(MCP_USAGE);
    return Promise.resolve(0);
  }
  return new Promise((done) => {
    const server = spawn(process.execPath, [SERVER_ENTRY, ...args], { stdio: "inherit" });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => server.kill(signal));
    }
    server.on("exit", (code, signal) => done(code ?? (signal === null ? 1 : 128)));
  });
}

// A reader closing a pipe, as `head` does, has read all it wanted; an exit code set stands.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") {
      throw error;
    }
    process.exit();
  });
}

// Loaded only once the version is known, since an older Node fails linking them.
const refusal = oldNodeRefusal(process.versions.node);
const serving = mcpArguments(process.argv);
if (refusal !== null) {
  process.stderr.write(`${refusal}\n`);
  process.exitCode = exitCodeForClass("requirement");
} else if (serving !== undefined) {
  process.exitCode = await serveMcp(serving);
} else {
  const [{ runCli }, { MUSAI }] = await Promise.all([import("@musai/cli"), import("../musai.js")]);
  await runCli(MUSAI, process.argv);
}
