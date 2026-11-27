import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { versionString } from "@musai/records";
import { makeCheckout, straceRuns } from "@musai/test-support";
import { describe, expect, test } from "vitest";
import { requirementsFromModules } from "../src/binaries.js";
import { RunRefusedError, UndeclaredBinaryError } from "../src/hygiene.js";
import { inputCoversPath } from "../src/probe.js";
import { performRecipe } from "../src/spawn.js";
import { beneathIsolation, crossedSymlinks, openedUnder } from "../src/trace.js";

const ROOT = "/work/tree";

describe("the traces beneath the isolating process", () => {
  test("are the command's, read from its process with its namespace's pids taken as strace's", () => {
    const traces = new Map([
      [
        10,
        [
          'execve("/usr/bin/unshare", ["unshare", "--pid", "--fork"], 0x7ffc /* 3 vars */) = 0',
          'openat(AT_FDCWD</work/tree>, "isolator.txt", O_RDONLY) = 3</work/tree/isolator.txt>',
          "clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|SIGCHLD, child_tidptr=0x7f53) = 11",
        ].join("\n"),
      ],
      [
        11,
        [
          'openat(AT_FDCWD</work/tree>, "a.txt", O_RDONLY) = 3</work/tree/a.txt>',
          "clone3({flags=CLONE_VM, exit_signal=SIGCHLD}, 88) = 2 /* 12 in strace's PID NS */",
        ].join("\n"),
      ],
      [12, 'openat(AT_FDCWD</work/tree>, "b.txt", O_RDONLY) = 3</work/tree/b.txt>'],
    ]);
    const paths = openedUnder(beneathIsolation(traces), ROOT, ROOT);
    expect(paths.found).toStrictEqual(["a.txt", "b.txt"]);
    expect(paths.stray).toStrictEqual([]);
  });
});

describe("a trace names every file of the tree its processes read", () => {
  test("a successful read names the path its descriptor resolved to, relative to the tree", () => {
    const trace = [
      'openat(AT_FDCWD</work/tree>, "src/a.txt", O_RDONLY|O_CLOEXEC) = 3</work/tree/src/a.txt>',
      'openat(3</work/tree/src>, "b.txt", O_RDONLY) = 4</work/tree/src/b.txt>',
      'openat2(AT_FDCWD</work/tree>, "c.txt", {flags=O_RDWR|O_CLOEXEC, resolve=0}, 24) = 5</work/tree/c.txt>',
      'openat(AT_FDCWD</work/tree>, "/usr/lib/libc.so.6", O_RDONLY|O_CLOEXEC) = 3</usr/lib/libc.so.6>',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual(["c.txt", "src/a.txt", "src/b.txt"]);
  });

  test("a write-only open, a failed call and an interrupted one read nothing", () => {
    const trace = [
      'openat(AT_FDCWD</work/tree>, "out.txt", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3</work/tree/out.txt>',
      'openat(AT_FDCWD</work/tree>, "package.json", O_RDONLY|O_CLOEXEC) = -1 ENOENT (No such file or directory)',
      'access("missing", F_OK)                 = -1 ENOENT (No such file or directory)',
      'openat(AT_FDCWD</work/tree>, "gone.txt", O_RDONLY) = ? <unavailable>',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual([]);
  });

  test("a file whose presence a call found is read, as an existence check decides on it", () => {
    const trace = [
      'access("flag", F_OK)      = 0',
      'newfstatat(AT_FDCWD</work/tree/src>, "a.txt", {st_mode=S_IFREG|0644, st_size=1, ...}, 0) = 0',
      'statx(3</work/tree/lib>, "b.js", AT_STATX_SYNC_AS_STAT, STATX_ALL, {stx_mask=STATX_ALL}) = 0',
      'open("c.txt", O_RDONLY)        = 4</work/tree/src/c.txt>',
      'openat(AT_FDCWD</work/tree>, "d", O_PATH) = 5</work/tree/d>',
      'readlink("e", "target", 4095)    = 6',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual([
      "d",
      "e",
      "flag",
      "lib/b.js",
      "src/a.txt",
      "src/c.txt",
    ]);
  });

  test("a relative path resolves from the directory the process moved into", () => {
    const trace = ['chdir("sub")                = 0', 'stat("x", {st_mode=S_IFREG|0644, ...}) = 0'].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual(["sub/x"]);
  });

  test("a directory opened to list it reads as its path ending in a slash, the tree's root as ./", () => {
    const trace = [
      'openat(AT_FDCWD</work/tree>, "docs", O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_DIRECTORY) = 3</work/tree/docs>',
      'openat(AT_FDCWD</work/tree>, ".", O_RDONLY|O_CLOEXEC|O_DIRECTORY) = 4</work/tree>',
      'openat(AT_FDCWD</work/tree>, "src", O_PATH|O_DIRECTORY) = 5</work/tree/src>',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual(["./", "docs/", "src"]);
  });

  test("an executed program is read, a relative one from the directory its process last opened in", () => {
    const first = [
      'execve("/usr/bin/sh", ["sh", "-c", "cd sub && ./run"], 0x7ffd /* 3 vars */) = 0',
      'openat(AT_FDCWD</work/tree/sub>, "x", O_RDONLY) = 3</work/tree/sub/x>',
      'execve("./run", ["./run", "a \\"quoted\\") = 0 argument"], 0x7ffd /* 3 vars */) = 0',
    ].join("\n");
    const second = 'execve("scripts/go", ["scripts/go"], 0x7ffd /* 3 vars */) = 0';
    expect(
      openedUnder(
        new Map([
          [1, `vfork() = 2\n${first}`],
          [2, second],
        ]),
        ROOT,
        ROOT,
      ).found,
    ).toStrictEqual(["scripts/go", "sub/run", "sub/x"]);
  });

  test("a path strace escaped reads as the bytes it names", () => {
    const trace = 'openat(AT_FDCWD</work/tree>, "caf\\303\\251 \\"x\\"", O_RDONLY) = 3</work/tree/caf\\303\\251 "x">';
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual(['café "x"']);
  });
});

describe("a trace is read from the one process the tracer started", () => {
  test("a child resolves a relative path from the directory its parent stood in when it started it", () => {
    const parent = [
      'chdir("sub") = 0',
      "clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|SIGCHLD, child_tidptr=0x7f) = 7",
      'chdir("/work/tree") = 0',
    ].join("\n");
    const child = 'openat(AT_FDCWD</work/tree/sub>, "x", O_RDONLY) = 3</work/tree/sub/x>';
    const stat = 'access("y", F_OK) = 0';
    expect(
      openedUnder(
        new Map([
          [6, parent],
          [7, `${child}\n${stat}`],
        ]),
        ROOT,
        ROOT,
      ).found,
    ).toStrictEqual(["sub/x", "sub/y"]);
  });

  test("an fchdir moves a process into the directory its descriptor names", () => {
    const trace = ["fchdir(3</work/tree/docs>) = 0", 'stat("a.md", {st_mode=S_IFREG|0644, st_size=1, ...}) = 0'].join(
      "\n",
    );
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).found).toStrictEqual(["docs/a.md"]);
  });

  test("a trace no started process accounts for is stray, and with two roots nothing is read", () => {
    const forged = 'openat(AT_FDCWD</work/tree>, "chosen.txt", O_RDONLY) = 3</work/tree/chosen.txt>';
    const real = 'openat(AT_FDCWD</work/tree>, "a.txt", O_RDONLY) = 3</work/tree/a.txt>';
    expect(
      openedUnder(
        new Map([
          [1, real],
          [99, forged],
        ]),
        ROOT,
        ROOT,
      ),
    ).toMatchObject({ found: [], stray: [1, 99] });
  });

  test("a listing a process then opens an entry of is followed, and a file it made is created", () => {
    const trace = [
      'openat(AT_FDCWD</work/tree>, "tests", O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_DIRECTORY) = 3</work/tree/tests>',
      'openat(AT_FDCWD</work/tree>, "tests/a.test.js", O_RDONLY) = 4</work/tree/tests/a.test.js>',
      'openat(AT_FDCWD</work/tree>, "out.log", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 5</work/tree/out.log>',
      'openat(AT_FDCWD</work/tree>, "out.log", O_RDONLY) = 6</work/tree/out.log>',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT)).toMatchObject({
      found: ["out.log", "tests/", "tests/a.test.js"],
      followed: ["tests/"],
      created: ["out.log"],
    });
  });

  test("every execve a process made is read with whether the kernel ran it", () => {
    const trace = [
      'execve("/usr/local/sbin/git", ["git", "--version"], 0x7ffd /* 9 vars */) = -1 ENOENT (No such file or directory)',
      'execve("/usr/bin/git", ["git", "--version"], 0x7ffd /* 9 vars */) = 0',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT).executed).toStrictEqual([
      { path: "/usr/local/sbin/git", ran: false },
      { path: "/usr/bin/git", ran: true },
    ]);
  });
});

describe("a trace names the symlinks of the tree a path crossed", () => {
  test("each call's path is kept as the call spelled it on its base, beside the path it resolved to", () => {
    const trace = [
      'openat(AT_FDCWD</work/tree>, "link", O_RDONLY) = 3</work/tree/real.txt>',
      'openat(3</work/tree/sub>, "../dlink/f", O_RDONLY) = 4</work/tree/sub/f>',
      'chdir("dlink")                = 0',
    ].join("\n");
    expect(openedUnder(new Map([[1, trace]]), ROOT, ROOT)).toMatchObject({
      found: ["real.txt", "sub/f"],
      named: ["dlink", "link", "sub/../dlink/f"],
    });
  });

  test("a tracked symlink a path passes through reads as read, followed as the kernel follows it", () => {
    const links = new Map([
      ["link", "real.txt"],
      ["dlink", "sub"],
      ["sub/inner", "../real.txt"],
      ["out", "/etc"],
    ]);
    expect(crossedSymlinks("link", links)).toStrictEqual(["link"]);
    expect(crossedSymlinks("sub/../dlink/f", links)).toStrictEqual(["dlink"]);
    expect(crossedSymlinks("dlink/inner", links)).toStrictEqual(["dlink", "sub/inner"]);
    expect(crossedSymlinks("out/passwd", links)).toStrictEqual(["out"]);
    expect(crossedSymlinks("real.txt", links)).toStrictEqual([]);
  });
});

describe("an input covers the files its reading moves with", () => {
  test("a subtree covers what lies under it, a lockfile its own file, a file locator its file", () => {
    const subtree = 'fixture.core/subtree({"path":"src"})#git-tree';
    expect(inputCoversPath(subtree, "src/a.txt")).toBe(true);
    expect(inputCoversPath(subtree, "srcs/a.txt")).toBe(false);
    expect(inputCoversPath('fixture.core/lockfile({"path":"uv.lock"})#sha256', "uv.lock")).toBe(true);
    expect(inputCoversPath('fixture.core/http({"url":"file:index/a"})#etag', "index/a")).toBe(true);
    expect(inputCoversPath('fixture.core/http({"url":"https://example.org/a"})#etag', "a")).toBe(false);
    expect(inputCoversPath(subtree, "src/lib/")).toBe(true);
    expect(inputCoversPath(subtree, "docs/")).toBe(false);
    expect(inputCoversPath(subtree, "./")).toBe(false);
    expect(inputCoversPath('fixture.core/lockfile({"path":"uv.lock"})#sha256', "uv.lock/")).toBe(false);
  });
});

const traceable = await straceRuns();

const RECIPE = {
  command: ["node", "-e", "require('fs').readFileSync('src/a.txt'); require('fs').writeFileSync('out.txt', '')"],
  workingDirectory: ".",
  environment: {},
  declared: [],
  substrates: [{ name: "tree", uri: "musai:tree" }],
  isolation: "hygiene" as const,
};

describe.skipIf(!traceable)("a traced run, where strace runs", () => {
  test("hands back the files of the tree the command read, never what it wrote", async () => {
    const checkout = await makeCheckout();
    try {
      await mkdir(join(checkout.dir, "src"));
      await writeFile(join(checkout.dir, "src", "a.txt"), "a");
      const { traced, observation } = await performRecipe(RECIPE, { workingRoot: checkout.dir, trace: "isolated" });
      expect(observation.exitCode).toBe(0);
      expect(traced!.found).toStrictEqual(["src/a.txt"]);
    } finally {
      await checkout.cleanup();
    }
  });

  test("hands back a file whose existence alone decides the result", async () => {
    const checkout = await makeCheckout();
    try {
      await writeFile(join(checkout.dir, "flag"), "");
      const decided = { ...RECIPE, command: ["node", "-e", "process.exit(require('fs').existsSync('flag') ? 0 : 1)"] };
      const { traced, observation } = await performRecipe(decided, { workingRoot: checkout.dir, trace: "isolated" });
      expect(observation.exitCode).toBe(0);
      expect(traced!.found).toContain("flag");
    } finally {
      await checkout.cleanup();
    }
  });

  test("hands back the same reads where the command is given no namespace of its own", async () => {
    const checkout = await makeCheckout();
    try {
      await mkdir(join(checkout.dir, "src"));
      await writeFile(join(checkout.dir, "src", "a.txt"), "a");
      const { traced, observation } = await performRecipe(RECIPE, { workingRoot: checkout.dir, trace: "unguarded" });
      expect(observation.exitCode).toBe(0);
      expect(traced!.found).toStrictEqual(["src/a.txt"]);
    } finally {
      await checkout.cleanup();
    }
  });

  test("keeps the command from finding its tracer's output to forge or truncate it", async () => {
    const checkout = await makeCheckout();
    try {
      await mkdir(join(checkout.dir, "src"));
      await writeFile(join(checkout.dir, "src", "a.txt"), "a");
      const forge = [
        "const fs = require('fs');",
        "let forged = 0;",
        "for (const pid of fs.readdirSync('/proc').filter((name) => /^\\d+$/.test(name))) {",
        "  try {",
        "    const argv = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\\0');",
        "    const output = argv[argv.indexOf('-o') + 1];",
        "    if (argv.includes('-o') && output.endsWith('/process')) {",
        "      fs.writeFileSync(output + '.' + process.pid, '');",
        "      fs.writeFileSync(output + '.1', '');",
        "      forged++;",
        "    }",
        "  } catch {}",
        "}",
        "fs.readFileSync('src/a.txt');",
        "process.exit(forged);",
      ].join("\n");
      const { traced, observation } = await performRecipe(
        { ...RECIPE, command: ["node", "-e", forge] },
        { workingRoot: checkout.dir, trace: "isolated" },
      );
      expect(observation.exitCode).toBe(0);
      expect(traced!.found).toStrictEqual(["src/a.txt"]);
    } finally {
      await checkout.cleanup();
    }
  });

  test("refuses where no module declares strace and the workspace admits no such tool", async () => {
    const checkout = await makeCheckout();
    try {
      const registry = requirementsFromModules([], ["node"]);
      await expect(
        performRecipe(RECIPE, { workingRoot: checkout.dir, trace: "isolated", requirementRegistry: registry }),
      ).rejects.toBeInstanceOf(UndeclaredBinaryError);
    } finally {
      await checkout.cleanup();
    }
  });

  test("refuses a recipe that stands on no working tree", async () => {
    await expect(
      performRecipe({ ...RECIPE, substrates: [] }, { workingRoot: ROOT, trace: "isolated" }),
    ).rejects.toBeInstanceOf(RunRefusedError);
  });
});

describe.skipIf(!traceable)("a traced run whose isolator starts no command", () => {
  test("is refused as no trace, though the isolator forked a child before it failed", async () => {
    const checkout = await makeCheckout();
    const bin = join(checkout.dir, "..", `${basename(checkout.dir)}-bin`);
    const path = process.env["PATH"];
    try {
      await mkdir(bin);
      await writeFile(join(bin, "unshare"), "#!/bin/sh\n( : ; exit 1 )\nexit 1\n", { mode: 0o755 });
      process.env["PATH"] = `${bin}${delimiter}${path}`;
      await mkdir(join(checkout.dir, "src"));
      await writeFile(join(checkout.dir, "src", "a.txt"), "a");
      await expect(performRecipe(RECIPE, { workingRoot: checkout.dir, trace: "isolated" })).rejects.toMatchObject({
        reason: "tool-unavailable",
      });
    } finally {
      process.env["PATH"] = path;
      await rm(bin, { recursive: true, force: true });
      await checkout.cleanup();
    }
  });
});

describe.skipIf(process.platform !== "linux")("a traced run where strace is missing", () => {
  test("is refused with the line its requirement gives for installing it", async () => {
    const checkout = await makeCheckout();
    const path = process.env["PATH"];
    process.env["PATH"] = dirname(process.execPath);
    try {
      const install = "install strace from your distribution";
      const registry = requirementsFromModules(
        [
          {
            moduleName: "fixture.core",
            entry: {
              kind: "requirement",
              id: "fixture.core/strace",
              version: versionString("1"),
              input: { binary: "strace", versionPredicate: null, neededBy: "a trace", install },
              output: true,
              documentation: "strace, needed by a trace",
            },
          },
          {
            moduleName: "fixture.core",
            entry: {
              kind: "requirement",
              id: "fixture.core/unshare",
              version: versionString("1"),
              input: { binary: "unshare", versionPredicate: null, neededBy: "a trace", install: "install util-linux" },
              output: true,
              documentation: "unshare, needed by a trace",
            },
          },
        ],
        ["node"],
      );
      await expect(
        performRecipe(RECIPE, { workingRoot: checkout.dir, trace: "isolated", requirementRegistry: registry }),
      ).rejects.toMatchObject({ reason: "tool-unavailable", detail: expect.stringContaining(install) });
    } finally {
      process.env["PATH"] = path;
      await checkout.cleanup();
    }
  });
});
