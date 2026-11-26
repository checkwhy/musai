import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exitCodeForClass } from "@musai/records";
import { describe, expect, onTestFinished, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));

describe("a reader closing the CLI's output pipe — against the built binary", () => {
  test("ends the CLI quietly with status 0, as `musai --help | head` does once head has its lines", async () => {
    const child = spawn(process.execPath, [CLI_PATH, "--help"], { stdio: ["ignore", "pipe", "pipe"] });
    // Closed before the child can start, so its one write meets a pipe with no reader.
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });

    const [code, signal] = (await once(child, "close")) as [number | null, NodeJS.Signals | null];

    expect({ code, signal, stderr }).toEqual({ code: 0, signal: null, stderr: "" });
  });

  test("a refusal written to a closed stderr ends quietly with the refusal's own exit code", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-closed-pipe-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const child = spawn(process.execPath, [CLI_PATH, "--workspace", home, "status", "absent"], {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.destroy();
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });

    const [code, signal] = (await once(child, "close")) as [number | null, NodeJS.Signals | null];

    expect({ code, signal, stdout }).toEqual({ code: exitCodeForClass("workspace"), signal: null, stdout: "" });
  });
});
