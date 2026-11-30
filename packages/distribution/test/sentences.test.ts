import { describe, expect, test } from "vitest";
import { commandOf, DEFAULT_SENTENCES, githubRepository, type RefLookup, saidSentences } from "../src/sentences.js";

const HEAD = "a".repeat(40);

function lookup(refs: readonly string[], upstream?: string): RefLookup {
  return {
    head: async () => HEAD,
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
