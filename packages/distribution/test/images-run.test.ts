import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import type { PerformedRunRecord } from "@musai/records";
import { probeSubstrate } from "@musai/run";
import { fixedClock, straceRuns } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { filledScript, imageRuns, programsInScript, unfilledIn } from "../src/named-programs.js";
import { checkRun, imagesUnsettled } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { hookSessionStart } from "../src/ops/hook.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");
const scratch: string[] = [];
const traceable = await straceRuns();
const savedPath = process.env["PATH"];

beforeEach(() => {
  vi.stubEnv("MUSAI_OBSERVE", undefined);
});

afterEach(async () => {
  process.env["PATH"] = savedPath;
  vi.unstubAllEnvs();
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function scratchDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

/** A `docker` that answers `image inspect` and `image ls` from files a test rewrites, and whose
 * `run` exits 0, so a tag moves with no daemon. */
async function fakeEngine(): Promise<{ point(tag: string, id: string): Promise<void> }> {
  const bin = await scratchDir("musai-fake-engine-");
  const tags = join(bin, "tags");
  await mkdir(tags);
  await writeFile(
    join(bin, "docker"),
    [
      "#!/bin/sh",
      `if [ "$1 $2" = "image inspect" ]; then`,
      `  f="${tags}/$(printf %s "$6" | tr '/:' '__')"`,
      `  [ -f "$f" ] || exit 1`,
      `  printf '{"Id":"%s","RepoDigests":[]}' "$(cat "$f")"; exit 0`,
      "fi",
      `if [ "$1 $2" = "image ls" ]; then`,
      `  for f in ${tags}/*; do b=$(basename "$f"); printf '%s\\n' "\${b##*_}"; done; exit 0`,
      "fi",
      `[ "$1" = run ] && exit 0`,
      "exit 1",
      "",
    ].join("\n"),
  );
  await chmod(join(bin, "docker"), 0o755);
  process.env["PATH"] = `${bin}${delimiter}${savedPath}`;
  return {
    point: (tag, id) => writeFile(join(tags, `minidb_${tag}`), `sha256:${id.repeat(64)}`),
  };
}

/** A plain folder with a proof that runs `minidb` by the tag its first argument names. */
async function ledger(proof: string): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const root = await scratchDir("musai-images-");
  const dir = join(root, "ledger");
  const workspace = join(root, "workspace");
  await mkdir(join(dir, "bugs", "003"), { recursive: true });
  await mkdir(workspace);
  await writeFile(join(dir, "bugs", "003", "proof.sh"), proof);
  await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  return { dir, context: { core: MUSAI_CORE, workspace, checkout: dir, scope, now, via: "tty" } };
}

describe("what a shell script runs, read and never run", () => {
  test("declares no program from quoted text, a case pattern or the command after sudo", () => {
    const script = [
      "echo \"a; curl b\" 'c | wget d'",
      'case "$1" in',
      "  curl|wget) exit 2 ;;",
      "  *) jq . x ;;",
      "esac",
      "sudo make install",
      'out="$(git rev-parse HEAD)"',
    ].join("\n");

    expect(programsInScript(script).sort()).toEqual(["git", "jq", "sudo"]);
  });

  test("fills a tag from an argument and a variable assigned from it, and names what it cannot fill", () => {
    const script = `rel="$1"\ndocker run --rm -v /a:/b -p 8080:80 minidb:"$rel" q\npodman run x@sha256:${"a".repeat(64)}`;
    const filled = filledScript(script, ["proof.sh", "6.5.2"]);

    expect(imageRuns(filled)).toEqual([
      { engine: "docker", reference: "minidb:6.5.2" },
      { engine: "podman", reference: `x@sha256:${"a".repeat(64)}` },
    ]);
    const [unfilled] = imageRuns(filledScript(script, ["proof.sh"]));
    expect(unfilledIn(unfilled!.reference)).toEqual(["rel"]);
    expect(unfilledIn(imageRuns(filledScript("docker run minidb:$1", ["p"]))[0]!.reference)).toEqual(["1"]);
  });
});

describe.skipIf(process.platform === "win32")("an image a command runs by its tag is read without being named", () => {
  test("each target's claim reads the image its tag names, and a moved tag runs it again", async () => {
    const engine = await fakeEngine();
    await engine.point("6.5.1", "a");
    await engine.point("6.5.2", "b");
    const { context } = await ledger('#!/bin/sh\nrel="$1"\ndocker run --rm minidb:"$rel" q\n');

    const checked = await runHandler(
      checkRun,
      {
        statement: "bug 003 is present on {target}",
        command: ["sh", "bugs/003/proof.sh", "{target}"],
        targets: ["6.5.1", "6.5.2"],
      },
      context,
    );

    expect(checked.members?.map(({ label, images }) => [label, images])).toEqual([
      ["holds", [{ reference: "minidb:6.5.1", from: "bugs/003/proof.sh", input: "image:minidb:6.5.1" }]],
      ["holds", [{ reference: "minidb:6.5.2", from: "bugs/003/proof.sh", input: "image:minidb:6.5.2" }]],
    ]);
    expect(checked.members?.[1]?.readings?.[0]?.value).toContain("b".repeat(64));
    expect(checked.members?.[0]?.handed).toEqual(["MUSAI_IMAGE", "MUSAI_IMAGE_MINIDB"]);
    const text = checkRun.renderText!(checked);
    expect(text).toContain("bug 003 is present on each of 6.5.1, 6.5.2, over 2 targets:");
    expect(text).toContain("an input no one named: bugs/003/proof.sh runs it by its tag");
    expect(text).not.toContain("warning:");

    await engine.point("6.5.2", "c");
    const status = await runHandler(claimStatus, { claim: "bug 003 is present on {target}" }, context);

    expect(status.members?.map(({ reran }) => reran ?? false)).toEqual([false, true]);
  }, 120_000);

  test("a control that did not run again says when it last ran under a target's new verdict", async () => {
    const engine = await fakeEngine();
    await engine.point("6.5.1", "a");
    await engine.point("6.5.2", "b");
    const { context } = await ledger('#!/bin/sh\ndocker run --rm minidb:"$1" q\n');
    const input = {
      statement: "bug 003 runs on {target}",
      command: ["sh", "bugs/003/proof.sh", "{target}"],
      targets: ["6.5.2"],
      control: "6.5.1",
      controlExpects: "holds" as const,
    };
    const checked = await runHandler(checkRun, input, context);
    expect(checked.members?.[0]?.control?.sentence).not.toContain("did not run again");

    await engine.point("6.5.2", "c");
    const later = { ...context, now: fixedClock("2026-10-02T00:00:00.000Z") };
    const status = await runHandler(claimStatus, { claim: checked.members![0]!.short }, later);

    expect(status.reran).toBe(true);
    expect(status.control?.sentence).toContain("and the control did not run again with it");
  }, 120_000);

  test("a read of an image after its run that fails reads undecided, naming why", async () => {
    const run = {
      recipe: {
        command: ["true"],
        workingDirectory: ".",
        environment: {},
        declared: [],
        substrates: [probeSubstrate("image:minidb:6.5.1", "nowhere", MUSAI_CORE.module)],
        isolation: "hygiene" as const,
      },
      observation: { resolved: [] },
    } as unknown as PerformedRunRecord;

    expect(await imagesUnsettled(run, undefined, undefined)).toMatch(
      /^undecided: the run's image inputs could not be read again after it ran \(.+\)/,
    );
  });

  test("refuses an image run by a tag the text cannot fill, offering a call per tag the engine holds", async () => {
    const engine = await fakeEngine();
    await engine.point("6.5.1", "a");
    const { context } = await ledger("docker run minidb:$TAG q\n");
    const asked = { statement: "bug 003 is present", command: ["sh", "bugs/003/proof.sh"] };

    const refusal = await runHandler(checkRun, asked, context).catch((error: unknown) => error);
    const offered = { ...asked, input: ["image:minidb:6.5.1"] };
    const checked = await runHandler(checkRun, offered, context);

    expect(refusal).toMatchObject({
      reason: "invalid-input",
      detail: expect.stringContaining("by a tag its text does not fill (the variable TAG)"),
      next: [{ operation: "check.run", input: offered }],
    });
    expect(checked.images).toBeUndefined();
    expect(checked.readings?.map(({ subject }) => subject)).toEqual([
      'musai.core/image({"name":"library/minidb","registry":"registry-1.docker.io","tag":"6.5.1"})#identity',
    ]);
  }, 120_000);

  test("over targets, the refusal offers the image read by each target", async () => {
    await fakeEngine();
    const { context } = await ledger("docker run minidb:$TAG q\n");
    const asked = {
      statement: "bug 003 is present",
      command: ["sh", "bugs/003/proof.sh", "{target}"],
      targets: ["6.5.1"],
    };

    const refusal = await runHandler(checkRun, asked, context).catch((error: unknown) => error);

    expect(refusal).toMatchObject({
      next: [{ operation: "check.run", input: { ...asked, input: ["image:minidb:{target}"] } }],
    });
  }, 120_000);

  test("an image the text builds before it runs it needs no input", async () => {
    await fakeEngine();
    const { context } = await ledger("docker build -t minidb:$SHA . && docker run minidb:$SHA q\n");

    const checked = await runHandler(
      checkRun,
      { statement: "bug 003 is present", command: ["sh", "bugs/003/proof.sh"] },
      context,
    );

    expect(checked.images).toBeUndefined();
  }, 120_000);

  test("status names a newer local tag than any the claim covers", async () => {
    const engine = await fakeEngine();
    await engine.point("6.5.1", "a");
    const { context } = await ledger("docker run minidb:$1 q\n");
    const checked = await runHandler(
      checkRun,
      { statement: "bug 003 is present", command: ["sh", "bugs/003/proof.sh", "6.5.1"] },
      context,
    );
    await engine.point("6.5.4", "d");
    await engine.point("nightly", "e");

    const status = await runHandler(claimStatus, { claim: checked.short }, context);
    const why = await runHandler(claimWhy, { claim: checked.short }, context);

    expect(status.notes).toEqual([expect.stringContaining("also holds minidb:6.5.4, newer than any tag")]);
    expect(why.notes).toEqual(status.notes);
    expect(status.notes?.[0]).not.toContain("nightly");
  }, 120_000);
});

describe("a session arriving in the folder is told of an image tag that moved", () => {
  test("reads the tag from the engine again, running nothing, and names the image where it moved", async () => {
    const engine = await fakeEngine();
    await engine.point("6.5.1", "a");
    const { dir, context } = await ledger("docker run minidb:$1 q\n");
    await runHandler(workspaceInit, { workspace: dir }, { ...context, workspace: dir });
    const here = { ...context, workspace: dir };
    const checked = await runHandler(
      checkRun,
      { statement: "bug 003 is present", command: ["sh", "bugs/003/proof.sh", "6.5.1"] },
      here,
    );

    const unmoved = await runHandler(hookSessionStart, { hook: { cwd: dir } }, here);
    await engine.point("6.5.1", "b");
    const moved = await runHandler(hookSessionStart, { hook: { cwd: dir } }, here);

    expect(unmoved.hookSpecificOutput?.additionalContext).toContain("the 1 claim checked here holds");
    expect(moved.hookSpecificOutput?.additionalContext).toContain(
      `· moved: the image minidb:6.5.1 · bug 003 is present · musai status ${checked.short}`,
    );
  }, 120_000);
});

describe("a first check runs the command once in the folder", () => {
  const appends = ["sh", "-c", "echo ran >> runs.log; exit 0"];

  async function folder(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
    const root = await scratchDir("musai-once-");
    const dir = join(root, "folder");
    const workspace = join(root, "workspace");
    await mkdir(dir);
    await mkdir(workspace);
    await writeFile(join(dir, "data.txt"), "x\n");
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
    return { dir, context: { core: MUSAI_CORE, workspace, checkout: dir, scope, now, via: "tty" } };
  }

  const runsIn = async (dir: string) =>
    (await readFile(join(dir, "runs.log"), "utf8").catch(() => "")).split("\n").filter((line) => line !== "").length;

  test.skipIf(!traceable)(
    "watched, the folder sees exactly one run",
    async () => {
      const { dir, context } = await folder();

      await runHandler(checkRun, { statement: "it runs", command: appends }, context);

      expect(await runsIn(dir)).toBe(1);
    },
    120_000,
  );

  test("unwatched, the folder sees exactly one run", async () => {
    vi.stubEnv("MUSAI_OBSERVE", "off");
    const { dir, context } = await folder();

    await runHandler(checkRun, { statement: "it runs", command: appends }, context);

    expect(await runsIn(dir)).toBe(1);
  }, 120_000);

  test("with reads named, the folder sees no run", async () => {
    const { dir, context } = await folder();

    await runHandler(checkRun, { statement: "it runs", command: appends, reads: ["data.txt"] }, context);

    expect(await runsIn(dir)).toBe(0);
  }, 120_000);

  test("unwatched, a run that looked for an undeclared program is undecided and not repeated", async () => {
    vi.stubEnv("MUSAI_OBSERVE", "off");
    const { dir, context } = await folder();
    const command = ["sh", "-c", 'echo ran >> runs.log; for x in seq; do "$x" 1 || exit 1; done'];

    const checked = await runHandler(checkRun, { statement: "it decides", command }, context);

    expect(await runsIn(dir)).toBe(1);
    expect(checked).toMatchObject({ label: "open", reason: "undecided", found: { sought: ["seq"] } });
  }, 120_000);

  test.skipIf(!traceable)(
    "a repeat for a program the run looked for happens in a copy, never the folder",
    async () => {
      const { dir, context } = await folder();
      const log = join(dir, "..", "cwd.log");
      const script = `require("fs").appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n"); require("child_process").execFileSync("seq", ["1"]);`;
      await writeFile(join(dir, "check.js"), script);

      const checked = await runHandler(checkRun, { statement: "it finds seq", command: ["node", "check.js"] }, context);

      const cwds = (await readFile(log, "utf8")).split("\n").filter((line) => line !== "");
      expect(cwds.filter((cwd) => cwd === dir)).toHaveLength(1);
      expect(cwds.length).toBeGreaterThan(1);
      expect(checked).toMatchObject({ label: "holds", found: { again: { programs: ["seq"], runs: 1 } } });
      expect(checked.tools.map(({ name }) => name)).toContain("seq");
    },
    120_000,
  );
});
