import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { maskedPipe, programsInScript, scriptOf } from "../src/named-programs.js";
import { claimWords, normalisedSentence } from "../src/near-claims.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { renderMarkdown } from "../src/ops/render.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const PASSES = ["node", "-e", "process.exit(0)"];
const SENTENCE = "`SELECT 1/0` returns 1 instead of raising a division-by-zero error.";
const CLAIMED = "SELECT 1/0 returns 1 instead of raising a division-by-zero error on release 6.5.1";

async function workspaceWithClaim(statement: string, files: Readonly<Record<string, string>> = {}) {
  const checkout = await makeCheckout("hello");
  onTestFinished(() => checkout.cleanup());
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(checkout.dir, path), text);
  }
  const context = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    checkout: checkout.dir,
    scope: "default",
    now: fixedClock("2026-10-01T00:00:00.000Z"),
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  const checked = await runHandler(checkRun, { statement, command: ["node", "-e", "process.exit(0)"] }, context);
  return { checkout, context, checked };
}

describe("a sentence as a lookup compares it", () => {
  test("drops case, backticks, surrounding quotes, runs of space and trailing punctuation", () => {
    expect(normalisedSentence(" `SELECT  1/0`  Returns 1. ")).toBe("select 1/0 returns 1");
    expect(normalisedSentence('"tests pass!"')).toBe("tests pass");
  });
});

describe("the words a sentence claims with", () => {
  test("leave out the words a question frames it in, keeping names with dots and slashes whole", () => {
    expect([...claimWords("Is it still true that a.txt says hi?")]).toEqual(["a.txt", "says", "hi"]);
    expect([...claimWords("`SELECT 1/0` returns 1")]).toEqual(["select", "1/0", "returns", "1"]);
  });
});

describe("a claim asked for by a sentence that is not its own", () => {
  test("a sentence a claim was made from with ' on <target>' answers per target", async () => {
    const { context, checked } = await workspaceWithClaim(CLAIMED);

    const status = await runHandler(claimStatus, { claim: SENTENCE }, context);

    expect(status.members?.map(({ target, short }) => [target, short])).toEqual([["release 6.5.1", checked.short]]);
    expect(status.label).toBe("holds");
  }, 120_000);

  test("a near sentence is offered with its short id and state, never answered in its place", async () => {
    const { context, checked } = await workspaceWithClaim("node exits cleanly when asked to");

    const asked = runHandler(claimWhy, { claim: "Node exits cleanly" }, context);

    await expect(asked).rejects.toThrow(/did you mean/);
    await expect(asked).rejects.toThrow(new RegExp(`${checked.short} \\(holds\\)`));
  }, 120_000);

  test("a question about a claim's sentence, worded around it, is offered that claim", async () => {
    const { context, checked } = await workspaceWithClaim("node exits cleanly when asked to");

    const asked = runHandler(
      claimStatus,
      { claim: "Is it still true that Node exits cleanly when it is asked?" },
      context,
    );

    await expect(asked).rejects.toThrow(new RegExp(`${checked.short} \\(holds\\)`));
  }, 120_000);

  test("a sentence no claim is near says nothing is known and what makes the first", async () => {
    const { context } = await workspaceWithClaim("node exits cleanly");

    await expect(runHandler(claimStatus, { claim: "the moon is cheese" }, context)).rejects.toThrow(
      /no claim here answers to .*check_run makes the first claim/,
    );
  }, 120_000);
});

describe("one workspace serving a repository and a folder, asked from one", () => {
  const scratch: string[] = [];
  let home: string;
  let ours: Checkout;
  let context: OperationContext;
  let theirs: OperationContext;
  let theirsName: string;
  let theirsShort: string;
  let theirsPath: string;

  /** The repository or folder the claim at `slot` stands in, as it records it. */
  async function placeOf(slot: string): Promise<string> {
    using opened = await openWorkspace(context);
    const record = opened.index.claimAtSlot(slot)!.record;
    return String(record.kind === "claim" && record.conditions["repository"]);
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "musai-near-workspace-"));
    const folder = await mkdtemp(join(tmpdir(), "musai-near-folder-"));
    ours = await makeCheckout("our repository");
    scratch.push(home, folder);
    const base = { core: MUSAI_CORE, workspace: home, scope: "default", now: fixedClock("2026-11-12T00:00:00.000Z") };
    await runHandler(workspaceInit, {}, base);
    context = { ...base, checkout: ours.dir };
    theirs = { ...base, checkout: folder };
    const check = (statement: string, at: OperationContext) => runHandler(checkRun, { statement, command: PASSES }, at);
    const theirClaim = await check("node exits cleanly when asked to", theirs);
    await check("builds green on release 1", context);
    await check("builds green on release 2", theirs);
    await runHandler(
      checkRun,
      { statement: "lint is clean on {target}", command: [...PASSES, "{target}"], targets: ["7.1"] },
      theirs,
    );
    theirsShort = theirClaim.short;
    theirsName = await placeOf(theirClaim.slot);
    theirsPath = await realpath(folder);
  }, 240_000);

  afterAll(async () => {
    await ours.cleanup();
    for (const dir of scratch) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a near sentence only another folder holds is offered as that folder's, naming its path", async () => {
    const asked = runHandler(claimWhy, { claim: "Node exits cleanly" }, context);

    expect(theirsName).toMatch(/^folder:/);
    await expect(asked).rejects.toThrow(/did you mean/);
    await expect(asked).rejects.toThrow(
      `${theirsShort} (open, inapplicable), over ${theirsPath}, not the repository or folder this call stands in`,
    );
  }, 120_000);

  test("a claim another folder holds is refused naming that folder and the call that asks there", async () => {
    const status = await runHandler(claimStatus, { claim: "node exits cleanly when asked to" }, context);

    expect(status.detail).toBe(
      `it is a claim made in the folder ${theirsPath}, not ${await realpath(ours.dir)}; ask there: run \`musai status ${theirsShort}\` from ${theirsPath}, or call claim_status with directory ${theirsPath}`,
    );
  }, 120_000);

  test("a sentence checked on targets in both answers each caller with its own folder's target alone", async () => {
    const here = await runHandler(claimStatus, { claim: "builds green" }, context);
    const there = await runHandler(claimWhy, { claim: "builds green" }, theirs);

    expect(here.members?.map(({ target }) => target)).toEqual(["release 1"]);
    expect(here.elsewhere).toBeUndefined();
    expect(there.members?.map(({ target }) => target)).toEqual(["release 2"]);
    expect(there.elsewhere).toBeUndefined();
  }, 120_000);

  test("a family only another folder holds answers naming that folder", async () => {
    const status = await runHandler(claimStatus, { claim: "lint is clean on {target}" }, context);

    expect(status.members?.map(({ target }) => target)).toEqual(["7.1"]);
    expect(status.elsewhere).toBe(theirsName);
    expect(status.members?.every((member) => member.elsewhere === undefined)).toBe(true);
  }, 120_000);

  test("a sentence only another folder checks answers naming that folder, as status and why", async () => {
    const status = await runHandler(claimStatus, { claim: "node exits cleanly when asked to" }, context);
    const why = await runHandler(claimWhy, { claim: "node exits cleanly when asked to" }, context);
    const own = await runHandler(claimStatus, { claim: "node exits cleanly when asked to" }, theirs);

    expect(status.elsewhere).toBe(theirsName);
    expect(why.elsewhere).toBe(theirsName);
    expect(own.elsewhere).toBeUndefined();
  }, 120_000);

  test("a line of a file a claim of another folder holds is marked naming that folder", async () => {
    const notes = join(ours.dir, "NOTES.md");
    await writeFile(notes, "- node exits cleanly when asked to\n");

    const rendered = await runHandler(renderMarkdown, { file: notes }, context);

    expect(rendered.markdown.split("\n")[0]).toMatch(
      new RegExp(
        `^- \\(.+ · ${theirsShort}, over ${theirsName}, not the repository or folder this call stands in\\) node exits cleanly when asked to$`,
      ),
    );
    expect(rendered.claims?.map(({ elsewhere }) => elsewhere)).toEqual([theirsName]);
  }, 120_000);

  test("a near sentence the caller's repository holds is offered alone, leaving out another folder's", async () => {
    const own = await runHandler(
      checkRun,
      { statement: "node exits cleanly when asked twice", command: PASSES },
      context,
    );

    const refused = await runHandler(claimStatus, { claim: "node exits cleanly" }, context).catch((e: unknown) => e);

    expect(String(refused)).toContain(`${own.short} (holds): "node exits cleanly when asked twice"`);
    expect(String(refused)).not.toContain(theirsShort);
  }, 120_000);
});

describe("a family's sentence as status and why show it", () => {
  test("fills {target} in with its target", async () => {
    const { context } = await workspaceWithClaim("unrelated");
    await runHandler(
      checkRun,
      {
        statement: "node exits cleanly on release {target}",
        command: ["node", "-e", "process.exit(0)", "{target}"],
        targets: ["6.5.4"],
      },
      context,
    );

    const status = await runHandler(claimStatus, { claim: "node exits cleanly on release {target}" }, context);
    const why = await runHandler(claimWhy, { claim: "node exits cleanly on release {target}" }, context);

    expect(status.statement).toBe("node exits cleanly on release 6.5.4");
    expect(why.statement).toBe("node exits cleanly on release 6.5.4");
  }, 120_000);
});

describe("a markdown file rendered against the claims", () => {
  test("marks each line holding a claimed sentence, or the sentence a claim per target was made from", async () => {
    const table = `| sentence | proof |\n|---|---|\n| ${SENTENCE} | bugs/001 |\n| another bug | bugs/002 |\n`;
    const { checkout, context, checked } = await workspaceWithClaim(CLAIMED, { "NOTES.md": table });
    const notes = join(checkout.dir, "NOTES.md");

    const rendered = await runHandler(renderMarkdown, { file: notes }, context);

    const lines = rendered.markdown.split("\n");
    expect(lines[2]).toBe(`| (✓ holds on release 6.5.1 · ${checked.short}) ${SENTENCE} | bugs/001 |`);
    expect(lines[3]).toBe("| another bug | bugs/002 |");
    expect(rendered.claims?.map(({ short }) => short)).toEqual([checked.short]);
  }, 120_000);
});

describe("what a shell script runs, read and never run", () => {
  test("finds the first word of each command, through timeout and env, past comments and here-documents", () => {
    const script = [
      "#!/bin/sh",
      "# docker is named in this comment only as prose: grep",
      'rel="$1"',
      'if timeout 30 docker run --rm minidb:"$rel" q; then exit 1; fi',
      "cat <<EOF",
      "make this text",
      "EOF",
      "out=$(jq -r .x file) && env FOO=1 node x.js | sort",
    ].join("\n");

    expect(programsInScript(script).sort()).toEqual(["cat", "docker", "env", "jq", "node", "sort", "timeout"]);
  });

  test("takes a script handed to a shell by path, or its -c text, and nothing from another program", () => {
    expect(scriptOf(["sh", "bugs/003/proof.sh", "6.5.1"])).toEqual({
      path: "bugs/003/proof.sh",
      positional: ["bugs/003/proof.sh", "6.5.1"],
    });
    expect(scriptOf(["bash", "-e", "-c", "docker ps"])).toEqual({ text: "docker ps", positional: [] });
    expect(scriptOf(["node", "x.js"])).toBeUndefined();
  });

  test("names the commands either side of a pipe that masks the first one's exit, unless pipefail is set", () => {
    expect(maskedPipe("cd x && pytest -q 2>&1 | tail -n 4")).toEqual({ first: "pytest -q 2>&1", last: "tail -n 4" });
    expect(maskedPipe("a | b | grep ok; echo")).toEqual({ first: "a", last: "grep ok" });
    expect(maskedPipe("a |& tee log")).toEqual({ first: "a", last: "tee log" });
    expect(maskedPipe("test -f x || exit 1")).toBeUndefined();
    expect(maskedPipe("echo 'a | b' \"c|d\"")).toBeUndefined();
    expect(maskedPipe("set -o pipefail; a | tail")).toBeUndefined();
  });
});
