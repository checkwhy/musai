import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { RunRecipe } from "@musai/records";
import { FIXTURE_CORE, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { probeSubstrate } from "../src/probe.js";
import { checkoutBindingsFor, imagesMovedSince, resolveSubstrates } from "../src/substrate.js";

const TREE = { name: "tree", uri: "musai:tree" } as const;

/** A `docker` that answers `image inspect` with the id its file holds, so a test moves the tag. */
async function fakeEngine(): Promise<{ readonly bin: string; move(to: string): Promise<void> }> {
  const bin = await mkdtemp(join(tmpdir(), "musai-fake-engine-"));
  const idFile = join(bin, "id");
  await writeFile(
    join(bin, "docker"),
    `#!/bin/sh\n[ "$1 $2" = "image inspect" ] || exit 1\nprintf '{"Id":"%s","RepoDigests":[]}' "$(cat ${idFile})"\n`,
  );
  await chmod(join(bin, "docker"), 0o755);
  const move = (to: string) => writeFile(idFile, `sha256:${to.repeat(64)}`);
  await move("a");
  return { bin, move };
}

const savedPath = process.env["PATH"];
afterEach(() => {
  process.env["PATH"] = savedPath;
});

describe.skipIf(process.platform === "win32")("an image input read again after its run", () => {
  test("names the tag that moved while the command ran, with what it read before and after", async () => {
    const checkout = await makeCheckout();
    const engine = await fakeEngine();
    try {
      process.env["PATH"] = `${engine.bin}${delimiter}${savedPath}`;
      const recipe: RunRecipe = {
        command: ["true"],
        workingDirectory: ".",
        environment: {},
        declared: [],
        substrates: [TREE, probeSubstrate("image:minidb:6.5.1", "tree", FIXTURE_CORE.module)],
        isolation: "hygiene",
      };
      const before = await resolveSubstrates(
        recipe.substrates,
        await checkoutBindingsFor(recipe.substrates, undefined, checkout.dir),
      );

      expect(await imagesMovedSince(recipe, before, undefined, checkout.dir)).toEqual([]);
      await engine.move("b");
      const moved = await imagesMovedSince(recipe, before, undefined, checkout.dir);

      expect(moved).toHaveLength(1);
      expect(moved[0]!.subject).toBe("the image minidb:6.5.1");
      expect(moved[0]!.before).toContain("a".repeat(64));
      expect(moved[0]!.after).toContain("b".repeat(64));
    } finally {
      await checkout.cleanup();
      await rm(engine.bin, { recursive: true, force: true });
    }
  });
});
