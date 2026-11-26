import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { draftAudit } from "../src/ops/audit.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-22T00:00:00.000Z");
const STUDY =
  "Mice given the compound lived longer. Median survival rose by about 30% in males and 40% in females. " +
  "These findings raise the possibility that the compound extends lifespan in other species.\n";
const SURVEY = "The survey found that most respondents read the news daily.\n";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function essayFolder(draft: string): Promise<{ file: string; context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  await mkdir(join(checkout.dir, "essay", "sources"), { recursive: true });
  await writeFile(join(checkout.dir, "essay", "sources", "study.txt"), STUDY);
  await writeFile(join(checkout.dir, "essay", "sources", "survey.txt"), SURVEY);
  const file = join(checkout.dir, "essay", "draft.md");
  await writeFile(file, draft);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  return { file, context };
}

const NOTES =
  "[^study]: Doe et al., [the study](sources/study.txt).\n" +
  "[^survey]: Roe, [the survey](sources/survey.txt).\n" +
  "[^hope]: Follows from [^study].\n";

describe("a draft read against the sources it cites", () => {
  test("holds a verbatim quotation, fails a misquote with the nearest wording, and leaves a paraphrase open", async () => {
    const { file, context } = await essayFolder(
      `The authors write that survival rose "by about 30% in males and 40% in females".[^study] ` +
        `Females gained most, "by about 30% in males and 50% in females".[^study] ` +
        `The compound extends lifespan in people.[^study] Nobody had tried this before.\n\n${NOTES}`,
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences).toMatchObject([
      { state: "holds", via: "citation", sources: ["sources/study.txt"] },
      {
        state: "fails",
        via: "citation",
        reason: expect.stringContaining('nearest it reads is "about 30% in males and 40% in females."'),
      },
      { state: "open", via: "citation", next: [{ operation: "claim.cite" }] },
      { state: "no claim", sentence: "Nobody had tried this before." },
    ]);
    expect(audit.label).toBe("fails");
  });

  test("reads a quotation of several sentences as one, inside the sentence quoting it", async () => {
    const { file, context } = await essayFolder(
      `They write: "Mice given the compound lived longer. Median survival rose by about 30% in males."[^study] Next.\n\n${NOTES}`,
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences.map(({ state }) => state)).toEqual(["holds", "no claim"]);
  });

  test("names the other source a misattributed quotation stands in", async () => {
    const { file, context } = await essayFolder(
      `The study notes that "most respondents read the news daily".[^study]\n\n${NOTES}`,
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences[0]).toMatchObject({
      state: "fails",
      reason: expect.stringContaining("which sources/survey.txt reads and sources/study.txt, which it cites, does not"),
    });
  });

  test("fails a passage its citation pins by text fragment that the source does not read", async () => {
    const { file, context } = await essayFolder(
      "Survival rose by half.[^pin] Survival rose too.[^real]\n\n" +
        "[^pin]: [the study](sources/study.txt#:~:text=rose%20by%20half)\n" +
        "[^real]: [the study](sources/study.txt#:~:text=Median%20survival%20rose)\n",
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences).toMatchObject([
      { state: "fails", reason: expect.stringContaining("not in sources/study.txt") },
      { state: "open", reason: expect.stringContaining("paraphrases the passage its citation pins") },
    ]);
  });

  test("lists every sentence that falls with a source, through the footnotes resting on it", async () => {
    const { file, context } = await essayFolder(
      `Mice "lived longer".[^study] Most read the news "every single day".[^survey] ` +
        `A pill may one day do the same for us.[^hope]\n\n${NOTES}`,
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences[2]).toMatchObject({ state: "open", reason: expect.stringContaining("rests on [^hope]") });
    expect(audit.sources).toEqual([
      {
        source: "sources/study.txt",
        falls: [
          { sentence: 'Mice "lived longer".[^study]', line: 1 },
          { sentence: "A pill may one day do the same for us.[^hope]", line: 1 },
        ],
      },
      {
        source: "sources/survey.txt",
        falls: [{ sentence: 'Most read the news "every single day".[^survey]', line: 1 }],
      },
    ]);
  });

  test("leaves a sentence citing an unreadable source open, naming why", async () => {
    const { file, context } = await essayFolder(
      'It says "something we never wrote down".[^gone]\n\n[^gone]: [x](sources/gone.txt)\n',
    );

    const audit = await runHandler(draftAudit, { file }, context);

    expect(audit.sentences[0]).toMatchObject({ state: "open", reason: expect.stringContaining("no such file here") });
    expect(audit.sources[0]).toMatchObject({
      source: "sources/gone.txt",
      unread: expect.stringContaining("no such file"),
    });
  });
});
