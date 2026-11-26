import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import { locateLines, parseSource, selectLines, sourceText } from "../src/cite.js";
import { labelledClaim } from "../src/claim.js";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimCite } from "../src/ops/cite.js";
import { claimStatus } from "../src/ops/claim.js";
import { privateDeclare } from "../src/ops/private.js";
import { renderMarkdown } from "../src/ops/render.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { findQuote, htmlText, nearestPassage, normalizedText, rewordedPassage } from "../src/rendered-text.js";

const now = fixedClock("2026-11-20T00:00:00.000Z");
const ADD = "function add(a, b) {\n  return a + b;\n}\n";
const SENTENCE = "add returns the sum of its two arguments";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function folderWith(files: Record<string, string>): Promise<{ dir: string; context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(checkout.dir, path, ".."), { recursive: true });
    await writeFile(join(checkout.dir, path), text);
  }
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  return { dir: checkout.dir, context };
}

describe("a source's spelling", () => {
  test("reads a fragment, a colon range, a single line, a bare path and a URL into one spelling", () => {
    expect(sourceText(parseSource("src/a.ts#L10-L20"))).toBe("src/a.ts#L10-L20");
    expect(sourceText(parseSource("./src/a.ts:10-20"))).toBe("src/a.ts#L10-L20");
    expect(sourceText(parseSource("src/a.ts#L7"))).toBe("src/a.ts#L7");
    expect(sourceText(parseSource("src/a.ts:7"))).toBe("src/a.ts#L7");
    expect(sourceText(parseSource("README.md"))).toBe("README.md");
    expect(sourceText(parseSource("https://example.org/notes#L2-L3"))).toBe("https://example.org/notes#L2-L3");
  });

  test("reads a text fragment and a JSON pointer into the spelling a browser and RFC 6901 read", () => {
    const fragment = "page.html#:~:text=as%20of-,Stability%3A%201.2,candidate,-%2E";
    expect(parseSource(fragment)).toMatchObject({
      kind: "file",
      path: "page.html",
      quote: { prefix: "as of", start: "Stability: 1.2", end: "candidate", suffix: "." },
    });
    expect(sourceText(parseSource(fragment))).toBe("page.html#:~:text=as%20of-,Stability%3A%201.2,candidate,-.");
    expect(sourceText(parseSource("https://example.org/a#:~:text=1.1%20-%20Active"))).toBe(
      "https://example.org/a#:~:text=1.1%20%2D%20Active",
    );
    expect(parseSource("https://registry.example/pkg#/dist-tags/latest")).toMatchObject({
      kind: "url",
      pointer: "/dist-tags/latest",
    });
    expect(sourceText(parseSource("data.json#/a~1b/0"))).toBe("data.json#/a~1b/0");
    expect(() => parseSource("page.html#:~:text=a,b,c")).toThrow(/text fragment/);
  });

  test("refuses a range ending before it starts, a path leaving the folder and another scheme", () => {
    expect(() => parseSource("a.ts#L5-L2")).toThrow(/lines count from 1/);
    expect(() => parseSource("../a.ts")).toThrow(/refusing to cite/);
    expect(() => parseSource("ftp://example.org/a")).toThrow(/http or https/);
    expect(() => parseSource("https://example.org/a#section")).toThrow(/fragment/);
  });

  test("selects whole lines and finds a passage that moved", () => {
    const text = "one\ntwo\nthree\n";
    expect(selectLines(text, { from: 2, to: 3 })).toBe("two\nthree");
    expect(selectLines(text, { from: 3, to: 4 })).toBeNull();
    expect(locateLines(`zero\n${text}`, "two\nthree")).toEqual({ from: 3, to: 4 });
    expect(locateLines(text, "tw")).toBeNull();
  });
});

describe("a sentence read, not run", () => {
  test("holds on the lines it was read from, as a citation below any run", async () => {
    const { context } = await folderWith({ "lib.js": ADD });

    const cited = await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);

    expect(cited).toMatchObject({ label: "holds", sources: [{ source: "lib.js#L1-L3", lines: 3 }] });
    using opened = await openWorkspace(context);
    const labelled = await labelledClaim(opened, cited.short, "recorded");
    expect(labelled.argumentsById.get(labelled.status.comparison.winner)?.evidenceKind).toBe("citation");
    const status = await runHandler(claimStatus, { claim: SENTENCE }, context);
    expect(status).toMatchObject({ label: "holds", readFrom: ["lib.js#L1-L3"] });
  });

  test("reads stale once the passage changes, naming the source", async () => {
    const { dir, context } = await folderWith({ "lib.js": ADD });
    await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);

    await writeFile(join(dir, "lib.js"), ADD.replace("a + b", "a - b"));

    const status = await runHandler(claimStatus, { claim: SENTENCE }, context);
    expect(status).toMatchObject({
      label: "open",
      reason: "stale",
      moves: [{ subject: "lib.js#L1-L3", cause: "moved" }],
    });
    expect(status.detail).toContain("lib.js#L1-L3");
  });

  test("still holds where the passage stands whole at other lines", async () => {
    const { dir, context } = await folderWith({ "lib.js": ADD });
    await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);

    await writeFile(join(dir, "lib.js"), `// arithmetic\n\n${ADD}`);

    expect(await runHandler(claimStatus, { claim: SENTENCE }, context)).toMatchObject({ label: "holds" });
  });

  test("reads stale once its file is gone", async () => {
    const { dir, context } = await folderWith({ "lib.js": ADD });
    await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js"] }, context);

    await writeFile(join(dir, "lib.js"), "");

    expect(await runHandler(claimStatus, { claim: SENTENCE }, context)).toMatchObject({ reason: "stale" });
  });

  test("cited again after a change, its successor stands at the same slot and holds", async () => {
    const { dir, context } = await folderWith({ "lib.js": ADD });
    const first = await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);
    await writeFile(join(dir, "lib.js"), ADD.replace("a + b", "b + a"));

    const again = await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);

    expect(again.short).toBe(first.short);
    expect(again.claim).not.toBe(first.claim);
    expect(again.label).toBe("holds");
  });

  test("cited twice over unmoved lines, it is one claim", async () => {
    const { context } = await folderWith({ "lib.js": ADD });
    const first = await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js:1-3"] }, context);
    const again = await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L1-L3"] }, context);
    expect(again.claim).toBe(first.claim);
  });

  test("a sentence a command checks is not cited, and a cited one is not checked, unless replaced", async () => {
    const { context } = await folderWith({ "lib.js": ADD });
    await runHandler(checkRun, { statement: "lib.js exists", command: ["test", "-f", "lib.js"] }, context);
    await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js"] }, context);

    await expect(runHandler(claimCite, { statement: "lib.js exists", from: ["lib.js"] }, context)).rejects.toThrow(
      /a run outranks a read; pass --replace/,
    );
    await expect(
      runHandler(checkRun, { statement: SENTENCE, command: ["test", "-f", "lib.js"] }, context),
    ).rejects.toThrow(/it is checked by a read of lib.js/);
    const replaced = await runHandler(
      checkRun,
      { statement: SENTENCE, command: ["test", "-f", "lib.js"], reads: ["lib.js"], replace: true },
      context,
    );
    expect(replaced.label).toBe("holds");
  });

  test("refuses the workspace's own records, a private path and lines past the end", async () => {
    const { context } = await folderWith({ "lib.js": ADD, "notes/draft.md": "secret plans\n" });
    await runHandler(privateDeclare, { paths: ["notes"] }, { ...context, via: "model" });

    await expect(runHandler(claimCite, { statement: "x", from: [".musai/HEAD"] }, context)).rejects.toThrow(
      /the workspace's own records/,
    );
    await expect(runHandler(claimCite, { statement: "x", from: ["notes/draft.md"] }, context)).rejects.toThrow(
      /notes is private here/,
    );
    await expect(runHandler(claimCite, { statement: "x", from: ["lib.js#L2-L9"] }, context)).rejects.toThrow(
      /it has 3 lines/,
    );
    await expect(runHandler(claimCite, { statement: "x", from: [] }, context)).rejects.toThrow(/--from/);
  });

  test("render lists it as read, and why shows the passage as it was read", async () => {
    const { context } = await folderWith({ "lib.js": ADD });
    await runHandler(claimCite, { statement: SENTENCE, from: ["lib.js#L2"] }, context);

    const rendered = await runHandler(renderMarkdown, {}, context);
    expect(rendered.markdown).toContain("read from `lib.js#L2`, not run");
    const why = await runHandler(claimWhy, { claim: SENTENCE }, context);
    expect(JSON.stringify(why)).toContain("return a + b;");
  });
});

describe("a sentence read from a page", () => {
  test("holds while the page reads as it did, unmeasured where nothing fetches, stale once it changes", async () => {
    let body = "# Changelog\n\n## 2.0.0\n\nDrops Node 20.\n";
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/markdown" });
      response.end(body);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => new Promise<void>((done) => server.close(() => done())));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/CHANGELOG.md`;
    const { context } = await folderWith({});

    const cited = await runHandler(claimCite, { statement: "2.0.0 drops Node 20", from: [`${url}#L3-L5`] }, context);
    expect(cited).toMatchObject({ label: "holds", sources: [{ source: `${url}#L3-L5`, lines: 3 }] });
    expect(await runHandler(claimStatus, { claim: cited.short }, context)).toMatchObject({ label: "holds" });
    expect((await runHandler(renderMarkdown, {}, context)).markdown).toContain("(unmeasured)");

    body = body.replace("Drops Node 20.", "Drops Node 18.");

    expect(await runHandler(claimStatus, { claim: cited.short }, context)).toMatchObject({
      label: "open",
      reason: "stale",
    });
  });
});

describe("the text a reader sees", () => {
  test("is an HTML page's shown words, with typography folded and whitespace one space", () => {
    const page =
      '<!doctype html><head><title>t</title><style>p{}</style></head><body><script>var x="Stability";</script>' +
      "<p>Stability:&nbsp;1.2 &ndash; Release&#32;candidate</p><!-- hidden --><td>a</td><td>b</td></body>";
    expect(normalizedText(htmlText(page))).toBe("Stability: 1.2 - Release candidate a b");
    expect(normalizedText("\u201cdone\u201d \u2014 it\u2019s\n\n  so")).toBe(`"done" - it's so`);
  });

  test("finds a quote between its prefix and suffix and through its end, and nothing else", () => {
    const text = "one two three. one two four.";
    expect(findQuote(text, { start: "one two" })).toEqual({ passage: "one two", occurrences: 2 });
    expect(findQuote(text, { start: "one", suffix: "two four" })).toEqual({ passage: "one", occurrences: 1 });
    expect(findQuote(text, { start: "two", end: "four", prefix: "three. one" })).toEqual({
      passage: "two four",
      occurrences: 1,
    });
    expect(findQuote(text, { start: "one two five" })).toBeNull();
  });

  test("names what stands where a passage stood, by the words around it or by its likeness", () => {
    const now = "the module is at Stability: 1.2 - Release candidate. It opens databases.";
    expect(
      rewordedPassage(now, { before: "the module is at", after: ". It opens" }, "Stability: 1.1 - Active development"),
    ).toBe("Stability: 1.2 - Release candidate");
    expect(
      nearestPassage("we say latency is the most obvious difference here", "latency is the most fundamental"),
    ).toBe("latency is the most");
    expect(nearestPassage("nothing alike at all in this text", "latency is the most fundamental")).toBeNull();
  });
});

describe("a sentence read from a document's words", () => {
  const PAGE = (status: string, around: string) =>
    `<!doctype html><html><body><nav>${around}</nav><h1>node:sqlite</h1><p>The module is at ${status}. It opens databases.</p></body></html>`;

  test("holds while the page reads the quoted words, wherever they move and whatever changes around them", async () => {
    const { dir, context } = await folderWith({
      "docs/sqlite.html": PAGE("Stability: 1.1 - Active development", "v24"),
    });
    const cited = await runHandler(
      claimCite,
      {
        statement: "node:sqlite is under active development",
        from: ["docs/sqlite.html#:~:text=Stability%3A%201.1%20%2D%20Active%20development"],
      },
      context,
    );
    expect(cited.label).toBe("holds");

    await writeFile(
      join(dir, "docs/sqlite.html"),
      `<p>New intro.</p>\n${PAGE("Stability: 1.1 \u2013 Active development", "v26")}`,
    );

    expect(await runHandler(claimStatus, { claim: cited.short }, context)).toMatchObject({ label: "holds" });
  });

  test("reads stale once the quoted words change, naming what the page reads there instead", async () => {
    const { dir, context } = await folderWith({
      "docs/sqlite.html": PAGE("Stability: 1.1 - Active development", "v24"),
    });
    const cited = await runHandler(
      claimCite,
      {
        statement: "node:sqlite is under active development",
        from: ["docs/sqlite.html#:~:text=Stability%3A%201.1%20%2D%20Active%20development"],
      },
      context,
    );

    await writeFile(join(dir, "docs/sqlite.html"), PAGE("Stability: 1.2 - Release candidate", "v24"));

    const status = await runHandler(claimStatus, { claim: cited.short }, context);
    expect(status).toMatchObject({ label: "open", reason: "stale" });
    expect(status.detail).toContain('it reads "Stability: 1.2 - Release candidate"');
  });

  test("refuses words the document does not read, naming the nearest it does", async () => {
    const { context } = await folderWith({ "docs/sqlite.html": PAGE("Stability: 1.1 - Active development", "v24") });
    await expect(
      runHandler(
        claimCite,
        { statement: "x", from: ["docs/sqlite.html#:~:text=It%20opens%20all%20the%20databases"] },
        context,
      ),
    ).rejects.toThrow(/does not read the quoted words; the nearest it reads is "opens databases."/);
  });

  test("by JSON pointer, refuses a sentence not stating the value and reads stale once the value moves", async () => {
    const { dir, context } = await folderWith({ "package.json": '{"name":"x","version":"1.30.0"}' });
    await expect(
      runHandler(claimCite, { statement: "x is at 1.29.0", from: ["package.json#/version"] }, context),
    ).rejects.toThrow(/it holds "1.30.0" there, which the sentence does not name/);
    const cited = await runHandler(
      claimCite,
      { statement: "x is at 1.30.0", from: ["package.json#/version"] },
      context,
    );
    expect(cited.label).toBe("holds");

    await writeFile(join(dir, "package.json"), '{"version":"1.32.2","name":"x"}');

    expect(await runHandler(claimStatus, { claim: cited.short }, context)).toMatchObject({ reason: "stale" });
  });
});
