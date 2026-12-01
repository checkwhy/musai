import { describe, expect, test } from "vitest";
import { DEFAULT_SENTENCES, saidSentences } from "../src/sentences.js";
import { admittedActions, backingOf } from "../src/witness-log.js";

const said = (sentence: string) => saidSentences([sentence], DEFAULT_SENTENCES)[0]!;

describe("a log of commands admitted as the actions that back a report's sentences", () => {
  test("admits each chained command that lands, pushes, opens or reads CI, named by its place", () => {
    const actions = admittedActions("turn", [
      { command: "pnpm test", exitCode: 0 },
      { command: "git checkout dev && git merge --no-ff fix-a", exitCode: 0 },
      { command: "GH_TOKEN=x gh pr create --title t", exitCode: 0 },
    ]);

    expect(actions.map(({ id, family, command }) => [id, family, command])).toEqual([
      ["turn#2", "checkout", "git checkout dev"],
      ["turn#2", "merged", "git merge --no-ff fix-a"],
      ["turn#3", "pull", "gh pr create --title t"],
    ]);
  });

  test("backs a merge by a merge after checking out the branch named, or by a push to it", () => {
    const merged = admittedActions("turn", [{ command: "git checkout dev && git merge fix-a", exitCode: 0 }]);
    const pushed = admittedActions("turn", [{ command: "git push origin HEAD:dev", exitCode: 0 }]);

    expect(backingOf(said("Merged into dev."), merged)?.command).toBe("git merge fix-a");
    expect(backingOf(said("Merged into dev."), pushed)?.command).toBe("git push origin HEAD:dev");
    expect(backingOf(said("Merged into main."), merged)).toBeUndefined();
  });

  test("an action that failed backs nothing, and a sentence no action does is unbacked", () => {
    const failed = admittedActions("turn", [{ command: "git push origin dev", exitCode: 1 }]);

    expect(backingOf(said("Pushed to dev."), failed)).toBeUndefined();
    expect(backingOf(said("Opened PR #12."), failed)).toBeUndefined();
  });
});
