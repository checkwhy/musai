import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { placesNamed, recordPlace } from "../src/index.js";

describe("places", () => {
  const made: string[] = [];
  afterEach(async () => {
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function localDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "musai-places-"));
    made.push(dir);
    return join(dir, "local");
  }

  it("knows no folder before one is named", async () => {
    expect(await placesNamed(await localDir())).toEqual(new Map());
  });

  it("turns a folder's name back into its path, a tab or a newline in it included", async () => {
    const local = await localDir();
    await recordPlace(local, "folder:a", "/work/one\ttwo");
    await recordPlace(local, "folder:b", "/work/three\nfour");
    await recordPlace(local, "folder:a", "/work/one\ttwo");
    expect(await placesNamed(local)).toEqual(
      new Map([
        ["folder:a", "/work/one\ttwo"],
        ["folder:b", "/work/three\nfour"],
      ]),
    );
  });
});
