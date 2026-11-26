import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunRecipe } from "@musai/records";
import { FIXTURE_CORE, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { describe, expect, test } from "vitest";
import { CONTAINER_IMAGE_MEDIA_TYPE, CONTAINER_MOUNT_ROOT, containerArgv } from "../src/container.js";
import { HERMETIC_USER, hermeticTree, MOUNT_TABLE_ANNOTATION, withMountTable } from "../src/hermetic.js";
import { probeSubstrate } from "../src/probe.js";

const IMAGE = { uri: "docker.io/library/node:24", mediaType: CONTAINER_IMAGE_MEDIA_TYPE } as const;

describe("a hermetic run stands on a skeleton of the tree with only its declared paths bound", () => {
  test("the skeleton holds every name and type of the tree and no byte of any file", async () => {
    const checkout = await makeCheckout();
    const scratch = await mkdtemp(join(tmpdir(), "musai-skeleton-"));
    try {
      await mkdir(join(checkout.dir, "src"));
      await mkdir(join(checkout.dir, "tests"));
      await writeFile(join(checkout.dir, "src", "app.py"), "x = 1\n");
      await writeFile(join(checkout.dir, "tests", "conftest.py"), "SECRET = 1\n");
      await execa("git", ["-C", checkout.dir, "add", "-A"]);
      const { stdout: tree } = await execa("git", ["-C", checkout.dir, "write-tree"]);
      const skeleton = join(scratch, "skeleton");
      const mounts = await hermeticTree({ directory: checkout.dir }, tree, skeleton, ["src"], CONTAINER_MOUNT_ROOT);
      expect((await readdir(skeleton)).sort()).toStrictEqual(expect.arrayContaining(["src", "tests"].sort()));
      const conftest = await stat(join(skeleton, "tests", "conftest.py"));
      expect(conftest.size).toBe(0);
      expect(conftest.mode & 0o777).toBe(0);
      expect(mounts).toStrictEqual([
        { source: skeleton, destination: CONTAINER_MOUNT_ROOT },
        { source: join(checkout.dir, "src"), destination: `${CONTAINER_MOUNT_ROOT}/src` },
      ]);
    } finally {
      await checkout.cleanup();
      await rm(scratch, { recursive: true, force: true });
    }
  });

  test("the engine line binds the skeleton and each declared path read-only and runs as a non-root user", () => {
    const recipe: RunRecipe = {
      command: ["python", "-m", "pytest"],
      workingDirectory: ".",
      environment: {},
      declared: [],
      substrates: [
        { name: "tree", uri: "musai:tree" },
        IMAGE,
        probeSubstrate("subtree:src", "tree", FIXTURE_CORE.module),
      ],
      isolation: "container",
    };
    const argv = containerArgv(recipe, "a".repeat(64), {
      tree: "/host/tree",
      scratch: "/host/scratch",
      hermetic: [
        { source: "/host/skeleton", destination: CONTAINER_MOUNT_ROOT },
        { source: "/host/tree/src", destination: `${CONTAINER_MOUNT_ROOT}/src` },
      ],
    });
    expect(argv.slice(argv.indexOf("--network"), argv.indexOf("--network") + 8)).toStrictEqual([
      "--network",
      "none",
      "--user",
      HERMETIC_USER,
      "-v",
      `/host/skeleton:${CONTAINER_MOUNT_ROOT}:ro`,
      "-v",
      `/host/tree/src:${CONTAINER_MOUNT_ROOT}/src:ro`,
    ]);
    expect(argv).not.toContain(`/host/tree:${CONTAINER_MOUNT_ROOT}:ro`);
  });

  test("the mount table on the image's entry names where each bind landed, never a host path", () => {
    const resolved = withMountTable([{ name: "tree", digest: { gitTree: "t" } }, { digest: { sha256: "i" } }], 1, [
      { source: "/host/skeleton", destination: CONTAINER_MOUNT_ROOT },
      { source: "/host/tree/src", destination: `${CONTAINER_MOUNT_ROOT}/src` },
    ]);
    expect(resolved[0]).toStrictEqual({ name: "tree", digest: { gitTree: "t" } });
    expect(resolved[1]!.annotations![MOUNT_TABLE_ANNOTATION]).toBe(
      JSON.stringify([CONTAINER_MOUNT_ROOT, `${CONTAINER_MOUNT_ROOT}/src`]),
    );
    expect(JSON.stringify(resolved)).not.toContain("/host");
  });
});
