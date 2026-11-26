import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

interface Reading {
  readonly subject: string;
  readonly value: string;
}

interface Checked {
  readonly label: string;
  readonly claim: string;
  readonly readings?: readonly Reading[];
}

test("probes: a check reads a subtree, a lockfile and an index beside its tree, and a moved lockfile reads anew", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  const checked = parsed<Checked>("check");
  expect(checked.label).toBe("holds");
  const subjects = checked.readings!.map(({ subject }) => subject);
  expect(subjects).toStrictEqual([
    'musai.core/subtree({"path":"src"})#git-tree',
    'musai.core/lockfile({"path":"uv.lock"})#sha256',
    'musai.core/pypi({"index":"file:index","name":"tinyproject"})#release',
  ]);
  const [src, lock, index] = checked.readings!;
  expect(JSON.parse(src!.value)).toMatch(/^[0-9a-f]{40}$/);
  expect(JSON.parse(lock!.value)).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(index!.value).toBe(
    '{"files":["sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9",' +
      '"sha256:5f1c2b0a3e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b"],"version":"1.4.0"}',
  );

  const relocked = parsed<Checked>("check-relocked");
  expect(relocked.claim).toBe(checked.claim);
  const [srcAfter, lockAfter, indexAfter] = relocked.readings!;
  expect(srcAfter).toStrictEqual(src);
  expect(lockAfter!.value).not.toBe(lock!.value);
  expect(indexAfter).toStrictEqual(index);

  expect(run.raw.get("unknown-kind")).toContain("docker is no input kind");
  expect(run.raw.get("outside-tree")).toContain("stays inside the tree");
  expect(run.raw.get("index-outside-tree")).toContain("names a file by an absolute path");
});
