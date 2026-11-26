import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, runScenarioInto, stepEnvironment } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = join(REPO_ROOT, "packages", "distribution", "dist", "bin", "cli.js");
const SCENARIO_TIMEOUT = 360_000;

interface Checked {
  readonly label: string;
}

interface Doctor {
  readonly local: readonly { readonly name: string; readonly ok: boolean; readonly detail: string }[];
}

async function keyPrincipal(publicKeyPath: string): Promise<string> {
  const { stdout } = await execa("ssh-keygen", ["-l", "-E", "sha256", "-f", publicKeyPath]);
  return `key:${stdout.split(" ")[1]}`;
}

function writerRows(doctor: Doctor): Doctor["local"] {
  return doctor.local.filter((row) => row.name === "writers");
}

async function musai<T>(workspace: string, ...args: string[]): Promise<T> {
  const { stdout } = await execa("node", [CLI, ...args, "--workspace", workspace, "--json"], {
    cwd: workspace,
    env: stepEnvironment({ id: args[0]! }, REPO_ROOT),
    extendEnv: false,
  });
  return JSON.parse(stdout) as T;
}

async function git(gitDir: string, ...args: string[]): Promise<string> {
  return (await execa("git", ["--git-dir", gitDir, ...args])).stdout.trim();
}

async function writerRefs(gitDir: string): Promise<string[]> {
  return (await git(gitDir, "for-each-ref", "--format=%(refname)", "refs/musai/")).split("\n").filter(Boolean);
}

interface Exchanged {
  readonly refs: readonly { readonly ref: string; readonly status: string }[];
}

/** One machine's turn at the shared remote: every other machine's refs and the blobs in, then its
 * own out, since a push of blobs the remote moved past is refused. */
async function exchange(workspace: string, remote: string): Promise<Exchanged["refs"]> {
  const fetched = await musai<Exchanged>(workspace, "lab", "remote", "fetch", remote);
  const pushed = await musai<Exchanged>(workspace, "lab", "remote", "push", remote);
  return [...fetched.refs, ...pushed.refs];
}

describe("scopes: three keys write one workspace, each on its own ref, and the fold reads them all", () => {
  test(
    "each check lands on its writer's ref, doctor names the two keys allowed-signers lacks",
    async () => {
      const run = await runScenario(SCENARIO_DIR);
      const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

      for (const id of ["check-alice", "check-bob", "check-carol"]) {
        expect(parsed<Checked>(id).label).toBe("holds");
      }
      const rendered = parsed<{ readonly markdown: string }>("render").markdown;
      for (const statement of ["a holds", "b holds", "c holds"]) {
        expect(rendered).toContain(statement);
      }
      const bob = await keyPrincipal(join(SCENARIO_DIR, "keys", "bob.pub"));
      const carol = await keyPrincipal(join(SCENARIO_DIR, "keys", "carol.pub"));
      const named = writerRows(parsed<Doctor>("doctor"));
      expect(named.map((row) => row.ok)).toEqual([false, false]);
      expect(named.map((row) => row.detail.split(" ")[0]).sort()).toEqual([bob, carol].sort());
    },
    SCENARIO_TIMEOUT,
  );
});

describe("scopes, carried on: a person lists a key, and a second machine writes the same scope", () => {
  let root: string;
  let laptop: string;
  let shared: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "musai-scopes-"));
    laptop = join(root, "scopes");
    await runScenarioInto(SCENARIO_DIR, laptop);
    shared = join(root, "shared.git");
    await execa("git", ["init", "--quiet", "--bare", shared]);
  }, SCENARIO_TIMEOUT);

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test(
    "a key a person commits to allowed-signers on main is no longer named, and the unlisted one still is",
    async () => {
      const trust = join(root, "trust");
      await execa("git", ["clone", "--quiet", "--branch", "main", join(laptop, ".musai"), trust]);
      const listed = await readFile(join(trust, "allowed-signers"), "utf8");
      const namespaces = /namespaces="[^"]*"/.exec(listed)![0];
      const bob = (await readFile(join(laptop, "..", "scopes-keys", "bob.pub"), "utf8")).trim();
      await execa("sh", ["-c", `printf '%s\\n' "$1" >> allowed-signers`, "sh", `bob ${namespaces} ${bob}`], {
        cwd: trust,
      });
      const person = ["-c", "user.name=A Person", "-c", "user.email=person@example.invalid"];
      await execa("git", [...person, "commit", "--quiet", "-am", "list bob's key"], { cwd: trust });
      await execa("git", ["push", "--quiet", "origin", "main"], { cwd: trust });

      const carol = await keyPrincipal(join(SCENARIO_DIR, "keys", "carol.pub"));
      const named = writerRows(await musai<Doctor>(laptop, "doctor"));
      expect(named.map((row) => [row.ok, row.detail.split(" ")[0]])).toEqual([[false, carol]]);
    },
    SCENARIO_TIMEOUT,
  );

  test(
    "a clone with no key writes under its own writer, and a machine fetching it merges both histories in its union",
    async () => {
      const ci = join(root, "ci");
      await execa("git", ["clone", "--quiet", laptop, ci]);
      await musai(ci, "init", ci);
      expect((await exchange(laptop, shared)).filter(({ status }) => status === "refused")).toEqual([]);
      expect((await exchange(ci, shared)).filter(({ status }) => status === "refused")).toEqual([]);

      expect((await musai<{ readonly markdown: string }>(ci, "render")).markdown).toContain("c holds");
      expect((await musai<Checked>(ci, "check", "d holds", "node", "a.js")).label).toBe("holds");
      expect((await musai<Checked>(laptop, "check", "e holds", "node", "b.js")).label).toBe("holds");

      const before = await git(join(laptop, ".musai"), "for-each-ref", "--format=%(refname) %(objectname)");
      const turns = [
        ...(await exchange(ci, shared)),
        ...(await exchange(laptop, shared)),
        ...(await exchange(ci, shared)),
      ];
      const after = await git(join(laptop, ".musai"), "for-each-ref", "--format=%(refname) %(objectname)");
      const rendered = (await musai<{ readonly markdown: string }>(laptop, "render")).markdown;

      expect(turns.filter(({ status }) => status === "refused")).toEqual([]);
      for (const statement of ["a holds", "b holds", "c holds", "d holds", "e holds"]) {
        expect(rendered).toContain(statement);
      }
      expect((await musai<{ readonly markdown: string }>(ci, "render")).markdown).toContain("e holds");
      const writers = (listing: string) => listing.split("\n").filter((line) => line.startsWith("refs/musai/"));
      const ciWriter = writers(after).filter((line) => !writers(before).includes(line));
      expect(ciWriter).toHaveLength(1);
      expect(ciWriter[0]).toMatch(/^refs\/musai\/workspace-[0-9a-f-]{36}\/default /);
      const union = await git(join(laptop, ".musai"), "rev-list", "--parents", "-n", "1", "refs/heads/scope/default");
      expect(union.split(" ")).toHaveLength(3);
      const laptopsOwn = (listing: string) =>
        writers(listing).filter((line) => !line.startsWith("refs/musai/workspace-"));
      expect(laptopsOwn(after)).toEqual(laptopsOwn(before));
    },
    SCENARIO_TIMEOUT,
  );

  test(
    "one key on two machines writes two refs, so each machine's records reach the other",
    async () => {
      const desk = join(root, "desk");
      await execa("git", ["clone", "--quiet", laptop, desk]);
      await musai(desk, "init", desk, "--key", join(root, "scopes-keys", "alice"));
      await exchange(desk, shared);
      expect((await musai<Checked>(desk, "check", "f holds", "node", "c.js")).label).toBe("holds");
      expect((await musai<Checked>(laptop, "check", "g holds", "node", "c.js")).label).toBe("holds");

      const turns = [...(await exchange(desk, shared)), ...(await exchange(laptop, shared))];
      const fetched = turns.filter(({ status }) => status === "new").map(({ ref }) => ref);
      const rendered = (await musai<{ readonly markdown: string }>(laptop, "render")).markdown;

      expect(turns.filter(({ status }) => status === "refused")).toEqual([]);
      const alice = (await writerRefs(join(laptop, ".musai"))).filter((ref) =>
        fetched.some(
          (desks) => ref.slice(0, "refs/musai/key-".length + 64) === desks.slice(0, "refs/musai/key-".length + 64),
        ),
      );
      expect(alice).toHaveLength(2);
      expect(rendered).toContain("f holds");
      expect(rendered).toContain("g holds");
    },
    SCENARIO_TIMEOUT,
  );

  test(
    "a module one machine builds reaches a peer with its bundle, which runs the module's own verb",
    async () => {
      const ledger = join(SCENARIO_DIR, "..", "module-verbs", "modules", "ledger");
      await musai(laptop, "lab", "module", "build", ledger, "--source-git-dir", join(REPO_ROOT, ".git"));
      const peer = join(root, "peer");
      await execa("git", ["clone", "--quiet", laptop, peer]);
      await musai(peer, "init", peer);

      const turns = [...(await exchange(laptop, shared)), ...(await exchange(peer, shared))];
      const planned = await musai<{ readonly minted: readonly unknown[] }>(
        peer,
        "fixture-ledger",
        "note",
        "--about",
        "https://example.test/ledger/1",
        "--line",
        "a holds",
        "--plan",
      );

      expect(turns.filter(({ status }) => status === "refused")).toEqual([]);
      expect(turns.map(({ ref }) => ref)).toContain("refs/heads/blobs");
      expect(planned.minted).toHaveLength(1);
    },
    SCENARIO_TIMEOUT,
  );
});
