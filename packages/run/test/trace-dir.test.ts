import { readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { describe, expect, test } from "vitest";
import { engineEnvironment } from "../src/image-engine.js";
import { withTraceDir } from "../src/trace-dir.js";

const unprivileged = process.platform !== "win32" && process.getuid?.() !== 0;

describe("the directory a traced run's trace is written to", () => {
  test.skipIf(!unprivileged)("cannot be listed by name from its parent while the run is traced", async () => {
    await withTraceDir(async (dir) => {
      await expect(readdir(dirname(dir))).rejects.toMatchObject({ code: "EACCES" });
      expect(await readdir(dir)).toEqual([]);
    });
  });

  test("is gone once the traced run is read", async () => {
    let held = "";
    await withTraceDir(async (dir) => {
      held = dir;
    });
    await expect(readdir(dirname(held))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("what a container engine's probe is handed of the caller's environment", () => {
  test("is the variables that find its socket and configuration, and nothing else", () => {
    const handed = engineEnvironment({
      PATH: "/usr/bin",
      HOME: "/home/a",
      DOCKER_HOST: "unix:///run/user/1/docker.sock",
      AWS_SECRET_ACCESS_KEY: "secret",
      LD_PRELOAD: "/tmp/x.so",
    });

    expect(handed).toEqual({ PATH: "/usr/bin", HOME: "/home/a", DOCKER_HOST: "unix:///run/user/1/docker.sock" });
  });
});
