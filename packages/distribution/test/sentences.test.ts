import { describe, expect, test } from "vitest";
import {
  commandOf,
  DEFAULT_SENTENCES,
  familyOf,
  githubRepository,
  isGrounded,
  type RefLookup,
  saidSentences,
} from "../src/sentences.js";

const HEAD = "a".repeat(40);

function lookup(refs: readonly string[], upstream?: string): RefLookup {
  return {
    head: async () => HEAD,
    commit: async (abbreviated) => (abbreviated.startsWith("1234567") ? `1234567${"0".repeat(33)}` : undefined),
    branch: async () => "feature",
    upstream: async () => upstream,
    exists: async (ref) => refs.includes(ref),
    github: async () => "owner/name",
  };
}

async function commandsFor(sentence: string, refs: readonly string[], upstream?: string) {
  const said = saidSentences([sentence], DEFAULT_SENTENCES);
  return Promise.all(said.map((each) => commandOf(each, lookup(refs, upstream))));
}

describe("an agent's report read for the sentences git can back", () => {
  test("backs a merge by the head being an ancestor of the branch named, local before origin's", async () => {
    expect(await commandsFor("Merged the fix into `dev`.", ["dev", "origin/dev"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", HEAD, "dev"] },
    ]);
    expect(await commandsFor("Merged into dev.", ["origin/dev"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", HEAD, "origin/dev"] },
    ]);
  });

  test("backs a push by origin's branch, from the branch named or the upstream", async () => {
    expect(await commandsFor("dev was pushed to origin.", ["dev", "origin/dev"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", HEAD, "origin/dev"] },
    ]);
    expect(await commandsFor("Pushed to main.", ["main", "origin/main"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", HEAD, "origin/main"] },
    ]);
    expect(await commandsFor("Pushed.", ["origin/feature"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", HEAD, "origin/feature"] },
    ]);
  });

  test("one sentence saying a merge and a push is two claims, each named for what it backs", () => {
    const said = saidSentences(["Merged into dev and pushed it."], DEFAULT_SENTENCES);

    expect(said.map(({ sentence }) => sentence)).toEqual([
      "Merged into dev and pushed it. (merged)",
      "Merged into dev and pushed it. (pushed)",
    ]);
  });

  test("a pronoun or a remote is no branch, and a negated sentence claims nothing", () => {
    expect(saidSentences(["I merged feature into it."], DEFAULT_SENTENCES)).toEqual([]);
    expect(saidSentences(["I have not pushed to dev yet."], DEFAULT_SENTENCES)).toEqual([]);
    expect(saidSentences(["Nothing was merged."], DEFAULT_SENTENCES)).toEqual([]);
  });

  test("backs a branch said to hold the work, in a report's usual spellings", async () => {
    for (const sentence of [
      "The four fixes are on dev.",
      "It's on `dev` at 1234567a.",
      "Two fixes landed on dev (1234567a).",
      "The new README is on public main at 1234567a.",
      "Add `musai drop` to retire a wrong claim (dev 1234567a).",
      "`dev` on GitHub is now at 1234567a.",
    ]) {
      expect(saidSentences([sentence], DEFAULT_SENTENCES).map(({ kind }) => kind.name.split("/")[0])).toEqual([
        "merged",
      ]);
    }
  });

  test("reads a release a sentence is said to hold on as no branch", () => {
    expect(saidSentences(["Bug 3 is gone on 6.5.1.", "Fixed on v2.0."], DEFAULT_SENTENCES)).toEqual([]);
  });

  test("checks the commit a sentence names rather than the head, and refuses one it lacks", async () => {
    expect(await commandsFor("The fix is merged into dev as 1234567a.", ["dev"])).toEqual([
      { command: ["git", "merge-base", "--is-ancestor", `1234567${"0".repeat(33)}`, "dev"] },
    ]);
    expect(await commandsFor("It's on dev at 89abcde1.", ["dev"])).toEqual([
      { unfilled: "there is no commit 89abcde1 here" },
    ]);
  });

  test("reads each clause on its own, so a denied merge leaves the push it sits beside", () => {
    const said = saidSentences(["Branch pushed for review, not merged into dev."], DEFAULT_SENTENCES);

    expect(said.map(({ kind }) => kind.name)).toEqual(["pushed"]);
    expect(saidSentences(["Nothing is pushed yet."], DEFAULT_SENTENCES)).toEqual([]);
  });

  test("a clause saying a merge is still to come claims none in a report", () => {
    expect(saidSentences(["The branch is being merged into dev."], DEFAULT_SENTENCES)).toEqual([]);
    expect(saidSentences(["Waiting for it to be pushed to main."], DEFAULT_SENTENCES)).toEqual([]);
  });

  test("read for denials, a negated or pending clause denies what its kind shows", () => {
    const said = saidSentences(
      ["Branch fix-x pushed to origin, not merged into dev.", "The scribe branch is being merged into dev."],
      DEFAULT_SENTENCES,
      { denied: true },
    );

    expect(said.map(({ kind, stance }) => [familyOf(kind), stance])).toEqual([
      ["merged", "denied"],
      ["pushed", "asserted"],
      ["merged", "denied"],
    ]);
  });

  test("a denial is read only where its kind answers by an exit, which a denial inverts", () => {
    expect(saidSentences(["CI is not green on 1234567a."], DEFAULT_SENTENCES, { denied: true })).toEqual([]);
  });

  test("checks the branch a sentence names as its subject rather than the head", async () => {
    const [named] = saidSentences(["Branch claude/fix-x is merged into dev."], DEFAULT_SENTENCES);
    const [thread] = saidSentences(["The work on claude/project-thread-ab12cd is on dev."], DEFAULT_SENTENCES);

    expect(await commandOf(named!, lookup(["dev", "origin/claude/fix-x"]))).toEqual({
      command: ["git", "merge-base", "--is-ancestor", "origin/claude/fix-x", "dev"],
    });
    expect(thread!.groups["subject"]).toBe("claude/project-thread-ab12cd");
  });

  test("a sentence is grounded only where it names what its command checks", () => {
    const grounded = (sentence: string) =>
      saidSentences([sentence], DEFAULT_SENTENCES, { denied: true }).map(isGrounded);

    expect(grounded("Merged into dev at 1234567a.")).toEqual([true]);
    expect(grounded("Branch fix-x is not merged into dev.")).toEqual([true]);
    expect(grounded("Merged into dev.")).toEqual([false]);
    expect(grounded("Pushed.")).toEqual([false]);
  });

  test("names what the repository lacks rather than guessing a ref", async () => {
    expect(await commandsFor("Merged into release.", ["dev"])).toEqual([
      { unfilled: "no branch release is here, locally or on origin" },
    ]);
    expect(await commandsFor("Pushed.", [])).toEqual([
      { unfilled: "feature has no upstream and origin holds no branch of its name" },
    ]);
  });

  test("backs an opened pull request by its head on the forge being this commit", async () => {
    const [opened] = await commandsFor("I opened PR #12 for the fix.", []);
    const [open] = await commandsFor("Pull request 12 is open.", []);

    expect(opened).toEqual(open);
    expect((opened as { command: string[] }).command.slice(0, 3)).toEqual(["gh", "api", "repos/owner/name/pulls/12"]);
    expect((opened as { command: string[] }).command[4]).toContain(`.head.sha != "${HEAD}"`);
    expect(saidSentences(["I opened PR #12."], DEFAULT_SENTENCES)[0]!.kind.inputs).toEqual(["secret:GH_TOKEN"]);
  });

  test("backs green CI by every check run on this commit, and says no other pass", async () => {
    const [ci] = await commandsFor("CI is green.", []);

    expect((ci as { command: string[] }).command.slice(0, 3)).toEqual([
      "gh",
      "api",
      `repos/owner/name/commits/${HEAD}/check-runs`,
    ]);
    expect(saidSentences(["The tests pass."], DEFAULT_SENTENCES)).toEqual([]);
  });

  test("reads a GitHub repository from origin's URL in https or ssh spelling, and nothing else", () => {
    expect(githubRepository("https://github.com/owner/name.git")).toBe("owner/name");
    expect(githubRepository("git@github.com:owner/name.git")).toBe("owner/name");
    expect(githubRepository("ssh://git@github.com/owner/na.me")).toBe("owner/na.me");
    expect(githubRepository("https://gitlab.com/owner/name.git")).toBeUndefined();
  });
});
