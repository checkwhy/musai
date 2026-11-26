import { chmod, mkdir, mkdtemp, readdir, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { RunRecord } from "@musai/records";
import {
  CURRENT_SCHEMA_VERSIONS,
  FOLDER_MAX_BYTES,
  FOLDER_MAX_FILES,
  readsText,
  TREE_SUBSTRATE_URI,
  timestamp,
  validateRecord,
} from "@musai/records";
import { initWorkspace } from "@musai/store";
import {
  bindCheckouts,
  type Checkout,
  COMMIT_ENV,
  commitContent,
  fixedClock,
  headCommit,
  headTree,
  makeCheckout,
} from "@musai/test-support";
import { execa } from "execa";
import { describe, expect, test } from "vitest";
import { resolveBinaries } from "../src/binaries.js";
import { BindingError, readCheckoutBindings } from "../src/bindings.js";
import { secretShaped } from "../src/folder.js";
import { RunRefusedError } from "../src/hygiene.js";
import { RUNNER_PERFORMER } from "../src/performer.js";
import { performRecipe } from "../src/spawn.js";
import {
  commitTree,
  fileSubstrate,
  leftOutOf,
  resolveSubstrates,
  substrateReadId,
  treeSubstrate,
} from "../src/substrate.js";

describe("treeSubstrate: the working tree as it actually is, named by its digest alone", () => {
  test("two captures of one dirty tree agree", async () => {
    // Two checkouts at two paths on two commits, dirtied alike: only the tree can make them agree.
    const checkoutA = await makeCheckout("checkout A's own history");
    const checkoutB = await makeCheckout("checkout B's own history");
    try {
      await writeFile(join(checkoutA.dir, "tracked.txt"), "the same dirty content");
      await writeFile(join(checkoutB.dir, "tracked.txt"), "the same dirty content");
      const capturedA = await treeSubstrate(checkoutA.ctx, checkoutA.dir);
      const capturedB = await treeSubstrate(checkoutB.ctx, checkoutB.dir);
      expect(capturedB).toEqual(capturedA);
    } finally {
      await checkoutA.cleanup();
      await checkoutB.cleanup();
    }
  });

  test("a capture names its tree and nothing about the machine holding it", async () => {
    const checkout = await makeCheckout();
    try {
      const descriptor = await treeSubstrate(checkout.ctx, checkout.dir);
      const { stdout } = await execa("git", ["-C", checkout.dir, "rev-parse", "HEAD^{tree}"]);
      expect(descriptor).toStrictEqual({ name: "source", digest: { gitTree: stdout.trim() } });
    } finally {
      await checkout.cleanup();
    }
  });

  test.skipIf(process.platform === "win32")(
    "a checkout holding an executable file measures its own commit's tree",
    async () => {
      const checkout = await makeCheckout();
      try {
        await writeFile(join(checkout.dir, "tool"), "#!/usr/bin/env node\n");
        await chmod(join(checkout.dir, "tool"), 0o755);
        await execa("git", ["-C", checkout.dir, "add", "tool"]);
        await execa("git", ["-C", checkout.dir, "commit", "--quiet", "-m", "tool"], { env: COMMIT_ENV });
        const descriptor = await treeSubstrate(checkout.ctx, checkout.dir);
        expect(descriptor.digest).toStrictEqual({ gitTree: await headTree(checkout.dir) });
      } finally {
        await checkout.cleanup();
      }
    },
  );

  test("where the disk cannot hold an executable bit, a measurement seeded with the commit carries the commit's mode", async () => {
    const checkout = await makeCheckout();
    try {
      const tool = join(checkout.dir, "tool");
      await writeFile(tool, "#!/usr/bin/env node\n");
      await execa("git", ["-C", checkout.dir, "add", "tool"]);
      await execa("git", ["-C", checkout.dir, "update-index", "--chmod=+x", "tool"]);
      await execa("git", ["-C", checkout.dir, "commit", "--quiet", "-m", "tool"], { env: COMMIT_ENV });
      await execa("git", ["-C", checkout.dir, "config", "core.fileMode", "false"]);
      await chmod(tool, 0o644);
      const commit = (await execa("git", ["-C", checkout.dir, "rev-parse", "HEAD"])).stdout.trim();
      const seeded = await treeSubstrate(checkout.ctx, checkout.dir, commit);
      const unseeded = await treeSubstrate(checkout.ctx, checkout.dir);
      expect(seeded.digest).toStrictEqual({ gitTree: await headTree(checkout.dir) });
      expect(unseeded.digest).not.toStrictEqual(seeded.digest);
    } finally {
      await checkout.cleanup();
    }
  });

  test("a file git ignores does not move the tree, and an untracked file it does not ignore does", async () => {
    const checkout = await makeCheckout();
    try {
      await writeFile(join(checkout.dir, ".gitignore"), "ignored.txt\n");
      await execa("git", ["-C", checkout.dir, "add", ".gitignore"]);
      await execa("git", ["-C", checkout.dir, "commit", "--quiet", "-m", "ignore"], { env: COMMIT_ENV });
      const clean = await treeSubstrate(checkout.ctx, checkout.dir);
      expect(clean.digest).toStrictEqual({ gitTree: await headTree(checkout.dir) });
      await writeFile(join(checkout.dir, "ignored.txt"), "ignored");
      expect(await treeSubstrate(checkout.ctx, checkout.dir)).toStrictEqual(clean);
      await writeFile(join(checkout.dir, "untracked.txt"), "untracked");
      expect(await treeSubstrate(checkout.ctx, checkout.dir)).not.toStrictEqual(clean);
    } finally {
      await checkout.cleanup();
    }
  });
});

describe("resolveSubstrates: a declared reference beside what the kernel resolved it to", () => {
  test("a descriptor with neither a locator nor a digest is refused, naming the entry", async () => {
    await expect(resolveSubstrates([{}], {})).rejects.toThrow(RunRefusedError);
  });

  test("a declared reference that is already a digest is unchanged by re-resolution", async () => {
    const descriptor = { digest: { sha256: "a".repeat(64) } };
    const [resolved] = await resolveSubstrates([descriptor], {});
    expect(resolved!.digest).toEqual(descriptor.digest);
  });

  test("a bare file locator re-resolves to its current digest, moving when the file's content moves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-substrate-file-"));
    try {
      const filePath = join(dir, "value.txt");
      await writeFile(filePath, "first");
      const [first] = await resolveSubstrates([{ uri: `file://${filePath}` }], {});
      await writeFile(filePath, "second");
      const [second] = await resolveSubstrates([{ uri: `file://${filePath}` }], {});
      expect(first!.digest?.sha256).not.toBe(second!.digest?.sha256);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the declared and resolved substrate lists line up positionally", async () => {
    const descriptor = { digest: { sha256: "b".repeat(64) } };
    const { recipe, observation } = await performRecipe({
      command: ["true"],
      workingDirectory: "/",
      environment: {},
      declared: [],
      substrates: [descriptor],
      isolation: "hygiene",
    });
    expect(recipe.substrates.length).toBe(observation.resolved.length);
  });
});

describe("a working tree's measurement", () => {
  const TREE = { name: "tree", uri: TREE_SUBSTRATE_URI };

  /** A gzipped tar holding `entries`, written by the system tar as a sender's archiver would. */
  async function archive(dir: string, name: string, entries: Readonly<Record<string, string>>): Promise<void> {
    const staging = await mkdtemp(join(tmpdir(), "musai-archive-"));
    try {
      for (const [entry, content] of Object.entries(entries)) {
        await mkdir(dirname(join(staging, entry)), { recursive: true });
        await writeFile(join(staging, entry), content);
      }
      await execa("tar", ["-czf", join(dir, name), "-C", staging, ...Object.keys(entries)]);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  test("an untracked musai bundle leaves the tree as it was, and another untracked archive moves it", async () => {
    const checkout = await makeCheckout();
    try {
      const measured = async () => (await resolveSubstrates([TREE], { tree: { directory: checkout.dir } }))[0];
      const before = await measured();

      await archive(checkout.dir, "claim.bundle", { "allowed-signers": "", "bundle.json": "{}" });
      expect(await measured()).toStrictEqual(before);

      await archive(checkout.dir, "notes.tar.gz", { "notes.txt": "kept" });
      expect(await measured()).not.toStrictEqual(before);
    } finally {
      await checkout.cleanup();
    }
  });

  test("a committed musai bundle is part of the tree", async () => {
    const checkout = await makeCheckout();
    try {
      await archive(checkout.dir, "claim.bundle", { "bundle.json": "{}" });
      await execa("git", ["-C", checkout.dir, "add", "claim.bundle"]);
      await execa("git", ["-C", checkout.dir, "commit", "--quiet", "-m", "bundle"], { env: COMMIT_ENV });

      const [resolved] = await resolveSubstrates([TREE], { tree: { directory: checkout.dir } });
      expect(resolved).toStrictEqual({ name: "tree", digest: { gitTree: await headTree(checkout.dir) } });
    } finally {
      await checkout.cleanup();
    }
  });
});

describe("a plain folder's measurement", () => {
  const TREE = { name: "tree", uri: TREE_SUBSTRATE_URI };

  async function withFolder<T>(fn: (folder: string, objects: string) => Promise<T>): Promise<T> {
    const root = await mkdtemp(join(tmpdir(), "musai-folder-"));
    await mkdir(join(root, "folder"));
    try {
      return await fn(join(root, "folder"), join(root, "objects"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  const measured = async (folder: string, objects: string) =>
    (await resolveSubstrates([TREE], { tree: { directory: folder, objects } }))[0]!.digest!.gitTree!;

  test("measures the tree a first commit of the folder would hold, writing nothing into the folder", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      await mkdir(join(folder, "lib"));
      await writeFile(join(folder, "lib", "b.js"), "module.exports = 1;\n");

      const tree = await measured(folder, objects);

      expect(await readdir(folder)).toEqual(["a.js", "lib"]);
      await execa("git", ["init", "--quiet", folder]);
      await execa("git", ["-C", folder, "add", "-A"]);
      expect((await execa("git", ["-C", folder, "write-tree"])).stdout).toBe(tree);
    });
  });

  test("leaves dependencies and files shaped like secrets out, and follows the folder's own .gitignore", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      const before = await measured(folder, objects);

      await mkdir(join(folder, "node_modules"));
      await writeFile(join(folder, "node_modules", "dep.js"), "\n");
      await writeFile(join(folder, ".env"), "TOKEN=1\n");
      await writeFile(join(folder, "deploy.pem"), "key\n");
      expect(await measured(folder, objects)).toBe(before);

      await writeFile(join(folder, "notes.txt"), "kept\n");
      expect(await measured(folder, objects)).not.toBe(before);
      await writeFile(join(folder, ".gitignore"), "notes.txt\n");
      await rm(join(folder, "notes.txt"));
      const ignoring = await measured(folder, objects);
      await writeFile(join(folder, "notes.txt"), "kept\n");
      expect(await measured(folder, objects)).toBe(ignoring);
    });
  });

  test("refuses a folder holding more files than a tree with no commit may, naming the bound and the remedy", async () => {
    await withFolder(async (folder, objects) => {
      await Promise.all(Array.from({ length: FOLDER_MAX_FILES + 1 }, (_, at) => writeFile(join(folder, `f${at}`), "")));

      const error = await refusalOf(measured(folder, objects));

      expect(error).toBeInstanceOf(RunRefusedError);
      expect(error.message).toContain(`more than the ${FOLDER_MAX_FILES}`);
      expect(error.message).toContain(".gitignore");
    });
  });

  test("refuses a folder whose files hold more bytes than a tree with no commit may, naming the bound", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "");
      await truncate(join(folder, "a.js"), FOLDER_MAX_BYTES + 1);

      const error = await refusalOf(measured(folder, objects));

      expect(error).toBeInstanceOf(RunRefusedError);
      expect(error.message).toContain(`${FOLDER_MAX_BYTES / 1024 / 1024} MiB`);
    });
  });

  test("names a path shaped like a secret in any letter case and at any depth", () => {
    const shaped = [
      "config/.env",
      ".ENV",
      ".env.local",
      "keys/id_ed25519",
      "server.KEY",
      "a.p12",
      ".npmrc",
      ".git-credentials",
      ".aws/credentials",
      "home/.ssh/config",
      ".docker/config.json",
      "infra/terraform.tfstate",
      ".envrc",
      "deploy/prod.env",
      ".pgpass",
      ".vault-token",
      "infra/prod.tfvars",
      "AuthKey_ABC.p8",
      "ops/kubeconfig",
      "deploy_rsa",
      "vpn/office.ovpn",
      "vault.kdbx",
      ".gem/credentials",
      "jenkins/credentials.xml",
    ];
    expect(shaped.filter(secretShaped)).toEqual(shaped);
    expect(["src/env.ts", "keyboard.js", "README.md", ".envrc.md", "docker/config.json"].filter(secretShaped)).toEqual(
      [],
    );
  });

  test("leaves out secrets in any letter case and every file under a credential directory", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      const before = await measured(folder, objects);

      await writeFile(join(folder, ".ENV"), "TOKEN=1\n");
      await writeFile(join(folder, "a.p12"), "key\n");
      await writeFile(join(folder, ".git-credentials"), "https://u:p@example.com\n");
      await mkdir(join(folder, ".aws"));
      await writeFile(join(folder, ".aws", "credentials"), "[default]\n");
      await mkdir(join(folder, "sub", ".SSH"), { recursive: true });
      await writeFile(join(folder, "sub", ".SSH", "config"), "Host x\n");

      expect(await measured(folder, objects)).toBe(before);
      expect((await leftOutOf({ directory: folder, objects }, [])).map(({ path }) => path).sort()).toEqual([
        ".ENV",
        ".aws/credentials",
        ".git-credentials",
        "a.p12",
        "sub/.SSH/config",
      ]);
    });
  });

  test("a repository with no commit leaves out what a plain folder does, a staged secret included", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      const plain = await measured(folder, objects);

      await execa("git", ["init", "--quiet", folder]);
      await writeFile(join(folder, ".Env"), "TOKEN=1\n");
      await mkdir(join(folder, "node_modules"));
      await writeFile(join(folder, "node_modules", "dep.js"), "\n");
      await execa("git", ["-C", folder, "add", "--force", ".Env"]);

      expect(await measured(folder, objects)).toBe(plain);
      expect(await leftOutOf({ directory: folder, objects }, [])).toEqual([{ path: ".Env", why: "secret-shaped" }]);
    });
  });

  test.skipIf(process.platform === "win32")(
    "leaves out a symlink whose target leaves the folder and keeps one that stays inside it",
    async () => {
      await withFolder(async (folder, objects) => {
        await writeFile(join(folder, "a.js"), "process.exit(0);\n");
        await symlink("a.js", join(folder, "alias"));
        const inside = await measured(folder, objects);

        await symlink("/etc/hostname", join(folder, "host"));
        await symlink("../outside", join(folder, "up"));

        expect(await measured(folder, objects)).toBe(inside);
        expect(await leftOutOf({ directory: folder, objects }, [])).toEqual([
          { path: "host", why: "link-leaves-folder" },
          { path: "up", why: "link-leaves-folder" },
        ]);
        const listed = await execa("git", ["--git-dir", `${objects}.git`, "ls-tree", "--name-only", inside], {
          env: { GIT_OBJECT_DIRECTORY: objects },
        });
        expect(listed.stdout.split("\n")).toEqual(["a.js", "alias"]);
      });
    },
  );

  const narrowedTo = (reads: readonly string[]) => ({ ...TREE, annotations: { reads: readsText(reads) } });

  const measuredReading = async (folder: string, objects: string, reads: readonly string[]) =>
    (await resolveSubstrates([narrowedTo(reads)], { tree: { directory: folder, objects } }))[0]!.digest!.gitTree!;

  const listedIn = async (objects: string, tree: string) =>
    (
      await execa("git", ["--git-dir", `${objects}.git`, "ls-tree", "-r", "--name-only", tree], {
        env: { GIT_OBJECT_DIRECTORY: objects },
      })
    ).stdout.split("\n");

  test("a tree narrowed to the paths it reads holds only them, and moves only when one of them does", async () => {
    await withFolder(async (folder, objects) => {
      await mkdir(join(folder, "chapters"));
      for (const n of [1, 2, 3]) {
        await writeFile(join(folder, "chapters", `${n}.txt`), `chapter ${n}\n`);
      }
      await writeFile(join(folder, "check.js"), "process.exit(0);\n");
      await writeFile(join(folder, "canon.json"), "{}\n");
      const before = await measuredReading(folder, objects, ["check.js", "canon.json"]);
      expect(await listedIn(objects, before)).toEqual(["canon.json", "check.js"]);

      await writeFile(join(folder, "chapters", "1.txt"), "rewritten\n");
      expect(await measuredReading(folder, objects, ["check.js", "canon.json"])).toBe(before);

      await writeFile(join(folder, "canon.json"), '{"moved":true}\n');
      expect(await measuredReading(folder, objects, ["check.js", "canon.json"])).not.toBe(before);
    });
  });

  test("a narrowed tree counts only the files it reads against the bounds, and a read path gone reads as absent", async () => {
    await withFolder(async (folder, objects) => {
      await mkdir(join(folder, "many"));
      for (let n = 0; n <= FOLDER_MAX_FILES; n++) {
        await writeFile(join(folder, "many", `${n}`), "");
      }
      await writeFile(join(folder, "check.js"), "process.exit(0);\n");
      await writeFile(join(folder, "data.json"), "{}\n");
      const both = await measuredReading(folder, objects, ["check.js", "data.json"]);
      await rm(join(folder, "data.json"));
      const left = await measuredReading(folder, objects, ["check.js", "data.json"]);
      expect(left).not.toBe(both);
      expect(await listedIn(objects, left)).toEqual(["check.js"]);
    });
  });

  test("a musai workspace inside the folder is never part of its tree, whatever its name", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      const before = await measured(folder, objects);
      await initWorkspace(join(folder, "kept-claims"), { now: fixedClock("2026-01-01T00:00:00.000Z") });

      expect(await measured(folder, objects)).toBe(before);
      expect(await leftOutOf({ directory: folder, objects }, [])).toEqual([
        { path: "kept-claims/.musai", why: "workspace" },
      ]);
    });
  });

  test("a bare repository with a main and no workspace marker is measured as any directory", async () => {
    await withFolder(async (folder, objects) => {
      await writeFile(join(folder, "a.js"), "process.exit(0);\n");
      const lookalike = join(folder, "evil");
      await execa("git", ["init", "--bare", "--quiet", "--initial-branch", "main", lookalike]);
      const blob = (await execa("git", ["--git-dir", lookalike, "hash-object", "-w", "--stdin"], { input: "{}" }))
        .stdout;
      const tree = (
        await execa("git", ["--git-dir", lookalike, "mktree"], { input: `100644 blob ${blob}\tconfig.json\n` })
      ).stdout;
      const commit = (
        await execa("git", ["--git-dir", lookalike, "commit-tree", tree, "-m", "seed"], { env: COMMIT_ENV })
      ).stdout;
      await execa("git", ["--git-dir", lookalike, "update-ref", "refs/heads/main", commit]);
      await writeFile(join(lookalike, "payload.txt"), "carried\n");

      expect(await leftOutOf({ directory: folder, objects }, [])).toEqual([]);
      const read = await measuredReading(folder, objects, ["evil/payload.txt"]);
      expect(await listedIn(objects, read)).toEqual(["evil/payload.txt"]);
    });
  });
});

/** A local directory of its own, removed once `fn` settles. */
async function withLocalDir<T>(fn: (localDir: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "musai-substrate-local-"));
  const localDir = join(root, "local");
  await mkdir(localDir, { recursive: true });
  try {
    return await fn(localDir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The refusal a promise settles with, for a test that reads its message. */
async function refusalOf(promise: Promise<unknown>): Promise<Error> {
  const outcome = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(outcome).toBeInstanceOf(Error);
  return outcome as Error;
}

describe("resolveSubstrates: a named commit is a checkout, measured against the commit's tree", () => {
  test("a clean bound checkout resolves to its name, its commit and the tree measured, and nothing else", async () => {
    const checkout = await makeCheckout();
    try {
      const commit = await headCommit(checkout.dir);
      const [resolved] = await resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], {
        repo: { directory: checkout.dir },
      });
      expect(resolved).toStrictEqual({
        name: "repo",
        digest: { gitCommit: commit, gitTree: await headTree(checkout.dir) },
      });
    } finally {
      await checkout.cleanup();
    }
  });

  test("a checkout whose tree is not its commit's is refused naming the substrate, the commit and both trees, and not the directory", async () => {
    const checkout = await makeCheckout();
    try {
      const commit = await headCommit(checkout.dir);
      const committedTree = await headTree(checkout.dir);
      await writeFile(join(checkout.dir, "tracked.txt"), "dirtied");
      const measured = await treeSubstrate(checkout.ctx, checkout.dir);
      const error = await refusalOf(
        resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], { repo: { directory: checkout.dir } }),
      );
      expect(error).toBeInstanceOf(RunRefusedError);
      expect(error.message).toContain("repo");
      expect(error.message).toContain(commit);
      expect(error.message).toContain(committedTree);
      expect(error.message).toContain(measured.digest!.gitTree!);
      expect(error.message).not.toContain(basename(checkout.dir));
    } finally {
      await checkout.cleanup();
    }
  });

  test("a named commit the checkout table does not bind is refused naming the substrate and checkouts.json", async () => {
    const error = await refusalOf(resolveSubstrates([{ name: "repo", digest: { gitCommit: "a".repeat(40) } }], {}));
    expect(error).toBeInstanceOf(RunRefusedError);
    expect(error.message).toContain("repo");
    expect(error.message).toContain("checkouts.json");
  });

  test("a bound checkout that does not hold the commit is refused naming the substrate and the commit, and not the directory", async () => {
    const holding = await makeCheckout("the commit's own content");
    const other = await makeCheckout("another history");
    try {
      const commit = await headCommit(holding.dir);
      const error = await refusalOf(
        resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], { repo: { directory: other.dir } }),
      );
      expect(error).toBeInstanceOf(RunRefusedError);
      expect(error.message).toContain("repo");
      expect(error.message).toContain(`does not hold commit ${commit}`);
      expect(error.message).not.toContain(basename(other.dir));
    } finally {
      await holding.cleanup();
      await other.cleanup();
    }
  });

  test("a commit named by no substrate name is refused, since it names no checkout to measure", async () => {
    const error = await refusalOf(resolveSubstrates([{ digest: { gitCommit: "a".repeat(40) } }], {}));
    expect(error).toBeInstanceOf(RunRefusedError);
    expect(error.message).toContain("has no name");
  });

  // Root reads a file whatever its mode, so the measurement would not fail.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a git failure inside the measurement is refused naming the substrate alone, holding no directory",
    async () => {
      const checkout = await makeCheckout();
      const unreadable = join(checkout.dir, "unreadable.txt");
      try {
        const commit = await headCommit(checkout.dir);
        await writeFile(unreadable, "untracked and unreadable");
        await chmod(unreadable, 0o000);
        const error = await refusalOf(
          resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], { repo: { directory: checkout.dir } }),
        );
        expect(error).toBeInstanceOf(RunRefusedError);
        expect(error.message).toContain("substrate repo could not be measured");
        expect(error.message).not.toContain(basename(checkout.dir));
      } finally {
        await chmod(unreadable, 0o644);
        await checkout.cleanup();
      }
    },
  );
});

/** Runs `fn` with the global git configuration pointed at a scratch file holding `config`. */
async function underGlobalConfig<T>(config: (configDir: string) => string, fn: () => Promise<T>): Promise<T> {
  const configDir = await mkdtemp(join(tmpdir(), "musai-global-config-"));
  const saved = process.env["GIT_CONFIG_GLOBAL"];
  const configPath = join(configDir, "gitconfig");
  await writeFile(configPath, config(configDir));
  process.env["GIT_CONFIG_GLOBAL"] = configPath;
  try {
    return await fn();
  } finally {
    if (saved === undefined) {
      delete process.env["GIT_CONFIG_GLOBAL"];
    } else {
      process.env["GIT_CONFIG_GLOBAL"] = saved;
    }
    await rm(configDir, { recursive: true, force: true });
  }
}

/** Committed with `files`, then `untracked` written beside them: clean by `git status`. */
async function cleanCheckout(
  files: Readonly<Record<string, string>>,
  untracked: Readonly<Record<string, string>> = {},
): Promise<Checkout> {
  const checkout = await makeCheckout();
  // Dated long before its index entry, so git trusts that entry's stat on every run.
  await utimes(join(checkout.dir, "tracked.txt"), 0, 0);
  await execa("git", ["-C", checkout.dir, "update-index", "--refresh"]);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(checkout.dir, name), content);
  }
  await execa("git", ["-C", checkout.dir, "add", "-A"]);
  // Re-clean, so the commit holds every file as the operator's filters produce it.
  await execa("git", ["-C", checkout.dir, "add", "--renormalize", "."]);
  await execa("git", ["-C", checkout.dir, "commit", "--quiet", "--allow-empty", "-m", "files"], { env: COMMIT_ENV });
  for (const [name, content] of Object.entries(untracked)) {
    await writeFile(join(checkout.dir, name), content);
  }
  expect((await execa("git", ["-C", checkout.dir, "status", "--porcelain"])).stdout).toBe("");
  return checkout;
}

describe("a bound checkout is measured under the operator's own git configuration, as their git status reads it", () => {
  const probes: readonly {
    readonly setting: string;
    readonly config: (configDir: string) => string;
    readonly files: Readonly<Record<string, string>>;
    readonly untracked?: Readonly<Record<string, string>>;
    readonly prepare?: (configDir: string) => Promise<void>;
  }[] = [
    { setting: "core.autocrlf", config: () => "[core]\n\tautocrlf = true\n", files: { "lines.txt": "one\r\ntwo\r\n" } },
    {
      setting: "a clean filter",
      config: () => '[filter "upper"]\n\tclean = tr a-z A-Z\n',
      files: { ".gitattributes": "*.txt filter=upper\n", "lower.txt": "lower\n" },
    },
    {
      setting: "core.excludesFile",
      config: (configDir) => `[core]\n\texcludesFile = ${join(configDir, "ignore").replaceAll("\\", "/")}\n`,
      files: {},
      untracked: { "junk.tmp": "ignored by the operator's own exclude file\n" },
    },
  ];

  for (const probe of probes) {
    test(`under ${probe.setting}, a clean checkout measures as its commit's tree`, async () => {
      await underGlobalConfig(probe.config, async () => {
        const configDir = dirname(process.env["GIT_CONFIG_GLOBAL"]!);
        await writeFile(join(configDir, "ignore"), "junk.tmp\n");
        const checkout = await cleanCheckout(probe.files, probe.untracked);
        try {
          const commit = await headCommit(checkout.dir);
          const [resolved] = await resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], {
            repo: { directory: checkout.dir },
          });
          expect(resolved!.digest!.gitTree).toBe(await headTree(checkout.dir));
        } finally {
          await checkout.cleanup();
        }
      });
    });

    test(`under ${probe.setting}, an unbound source tree is still measured under the pinned configuration`, async () => {
      await underGlobalConfig(probe.config, async () => {
        const configDir = dirname(process.env["GIT_CONFIG_GLOBAL"]!);
        await writeFile(join(configDir, "ignore"), "junk.tmp\n");
        const checkout = await cleanCheckout(probe.files, probe.untracked);
        try {
          const measured = await treeSubstrate(checkout.ctx, checkout.dir);
          expect(measured.digest!.gitTree).not.toBe(await headTree(checkout.dir));
        } finally {
          await checkout.cleanup();
        }
      });
    });
  }

  test("a GIT_DIR or GIT_OBJECT_DIRECTORY inherited from the operator's shell names no repository a bound checkout is read from", async () => {
    const checkout = await makeCheckout("the bound checkout");
    const elsewhere = await makeCheckout("another repository");
    const commit = await headCommit(checkout.dir);
    const tree = await headTree(checkout.dir);
    const saved = { GIT_DIR: process.env["GIT_DIR"], GIT_OBJECT_DIRECTORY: process.env["GIT_OBJECT_DIRECTORY"] };
    process.env["GIT_DIR"] = elsewhere.ctx.gitDir;
    process.env["GIT_OBJECT_DIRECTORY"] = join(elsewhere.ctx.gitDir, "objects");
    try {
      const [resolved] = await resolveSubstrates([{ name: "repo", digest: { gitCommit: commit } }], {
        repo: { directory: checkout.dir },
      });
      expect(resolved!.digest!.gitCommit).toBe(commit);
      expect(
        await commitTree({ repo: { directory: checkout.dir } }, { name: "repo", digest: { gitCommit: commit } }),
      ).toBe(tree);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      await checkout.cleanup();
      await elsewhere.cleanup();
    }
  });
});

describe("commitTree: a named commit's tree, read from the bound repository's objects", () => {
  test("answers the commit's tree after the checkout has moved on and been dirtied", async () => {
    const checkout = await makeCheckout("first");
    try {
      const first = await headCommit(checkout.dir);
      const firstTree = await headTree(checkout.dir);
      await commitContent(checkout.dir, "second");
      await writeFile(join(checkout.dir, "tracked.txt"), "dirtied");
      expect(
        await commitTree({ repo: { directory: checkout.dir } }, { name: "repo", digest: { gitCommit: first } }),
      ).toBe(firstTree);
    } finally {
      await checkout.cleanup();
    }
  });

  test("answers null for an unbound name and for a repository that does not hold the commit", async () => {
    const holding = await makeCheckout("the commit's own content");
    const other = await makeCheckout("another history");
    try {
      const descriptor = { name: "repo", digest: { gitCommit: await headCommit(holding.dir) } };
      expect(await commitTree({}, descriptor)).toBeNull();
      expect(await commitTree({ repo: { directory: other.dir } }, descriptor)).toBeNull();
    } finally {
      await holding.cleanup();
      await other.cleanup();
    }
  });
});

describe("readCheckoutBindings: where each checkout a recipe names sits on this machine", () => {
  test("a workspace with no checkouts.json reads as binding nothing", async () => {
    await withLocalDir(async (localDir) => {
      expect(await readCheckoutBindings(localDir)).toStrictEqual({});
    });
  });

  test("reads each name to its absolute directory", async () => {
    await withLocalDir(async (localDir) => {
      const directory = join(localDir, "checkout");
      await bindCheckouts(localDir, { repo: directory });
      expect(await readCheckoutBindings(localDir)).toStrictEqual({ repo: { directory } });
    });
  });

  test("refuses a relative directory, naming the entry and the file by its basename alone", async () => {
    await withLocalDir(async (localDir) => {
      await bindCheckouts(localDir, { repo: "relative/checkout" });
      const error = await refusalOf(readCheckoutBindings(localDir));
      expect(error).toBeInstanceOf(BindingError);
      expect(error.message).toContain("repo");
      expect(error.message).toContain("checkouts.json");
      expect(error.message).not.toContain(basename(dirname(localDir)));
    });
  });

  test("refuses an entry binding the working tree a check names, which is always the caller's repository", async () => {
    await withLocalDir(async (localDir) => {
      await bindCheckouts(localDir, { tree: join(localDir, "checkout") });
      const error = await refusalOf(readCheckoutBindings(localDir));
      expect(error).toBeInstanceOf(BindingError);
      expect(error.message).toContain("tree");
      expect(error.message).toContain("the repository its caller stands in");
    });
  });

  test.each([
    ["carries a key beside the directory", { repo: { directory: "/checkout", branch: "main" } }],
    ["carries no directory", { repo: {} }],
    ["names a directory that is not a string", { repo: { directory: 7 } }],
    ["is not an object", { repo: "/checkout" }],
  ])("refuses an entry that %s", async (_label, table) => {
    await withLocalDir(async (localDir) => {
      await writeFile(join(localDir, "checkouts.json"), JSON.stringify(table));
      const error = await refusalOf(readCheckoutBindings(localDir));
      expect(error).toBeInstanceOf(BindingError);
      expect(error.message).toContain("repo");
      expect(error.message).not.toContain(basename(dirname(localDir)));
    });
  });

  test("refuses a file that is not a JSON object, naming the file by its basename alone", async () => {
    await withLocalDir(async (localDir) => {
      for (const content of ["not json", "[]"]) {
        await writeFile(join(localDir, "checkouts.json"), content);
        const error = await refusalOf(readCheckoutBindings(localDir));
        expect(error).toBeInstanceOf(BindingError);
        expect(error.message).toContain("checkouts.json");
        expect(error.message).not.toContain(basename(dirname(localDir)));
      }
    });
  });
});

describe("fileSubstrate", () => {
  test("hashes a plain file as sha256", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-substrate-plain-"));
    try {
      const filePath = join(dir, "plain.txt");
      await writeFile(filePath, "content");
      const descriptor = await fileSubstrate(filePath);
      expect(descriptor.digest?.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the read-log carries substrate reads through the existing prefix convention", () => {
  test("a substrate's read id is the declared reference under the substrate: prefix", () => {
    expect(substrateReadId({ uri: "file:///tmp/x" })).toBe("substrate:file:///tmp/x");
  });
});

describe("a digest map's algorithm keys are the closed three", () => {
  test("a digest map keyed by an algorithm outside sha256, gitTree and gitCommit is refused by name", () => {
    const run: RunRecord = {
      kind: "run",
      supersedes: [],
      schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
      runKind: "run",
      determinism: "nondeterministic",
      performer: RUNNER_PERFORMER,
      recipe: {
        command: ["true"],
        workingDirectory: "/",
        environment: {},
        declared: [],
        substrates: [{ digest: { sha512: "a".repeat(128) } as unknown as Record<string, string> }],
        isolation: "hygiene",
      },
      observation: {
        resolved: [],
        isolationHeld: "hygiene",
        binaries: [],
        bindings: [],
        output: "",
        outputLossy: false,
        exitCode: 0,
        scrubbed: [],
        startedAt: timestamp("2026-01-01T00:00:00.000Z"),
        finishedAt: timestamp("2026-01-01T00:00:00.000Z"),
        reads: [],
        cost: {},
      },
    };
    const result = validateRecord(run);
    expect(result.ok).toBe(false);
  });
});

describe("resolveBinaries", () => {
  test("resolves a binary present on the invoking process's own PATH to a name and a digest", async () => {
    const [resolved] = await resolveBinaries(["true"]);
    expect(resolved!.name).toBe("true");
    expect(resolved!.digest).toMatch(/^[0-9a-f]{64}$/);
  });
});
