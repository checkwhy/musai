import { describe, expect, test } from "vitest";
import { examplesIn, includedCode, misfencedIn } from "../src/examples.js";

describe("a page's code examples are read in page order with the output shown for each", () => {
  test("reads fenced blocks of either fence, pairing each with the untagged output right after it", () => {
    const page = [
      "# Guide",
      "",
      "```sql",
      "SELECT 1;",
      "```",
      "",
      "It prints:",
      "",
      "```text",
      "1",
      "```",
      "",
      "~~~python",
      "print(2)",
      "~~~",
    ].join("\n");
    expect(examplesIn(page, false)).toEqual([
      { line: 3, lang: "sql", code: "SELECT 1;", shows: "1" },
      { line: 13, lang: "python", code: "print(2)" },
    ]);
  });

  test("reads the blocks nested in a MyST directive and a code-block's language past its options", () => {
    const page = [
      "::::{tab-set}",
      "````{tab-item} SQL",
      "```sql",
      "SELECT 2;",
      "```",
      "````",
      "::::",
      "",
      "```{code-block} psql",
      ":caption: a caption",
      "SELECT 3;",
      "```",
    ].join("\n");
    expect(examplesIn(page, false)).toEqual([
      { line: 3, lang: "sql", code: "SELECT 2;" },
      { line: 9, lang: "psql", code: "SELECT 3;" },
    ]);
  });

  test("does not take output shown after several paragraphs of prose as the example's", () => {
    const page = ["```sql", "SELECT 1;", "```", "one", "two", "three", "four", "```", "1", "```"].join("\n");
    expect(examplesIn(page, false)).toEqual([{ line: 1, lang: "sql", code: "SELECT 1;" }]);
  });

  test("reads a reStructuredText code-block's indented body, its options and its blank lines left out", () => {
    const page = [
      "Title",
      "=====",
      "",
      ".. code-block:: sql",
      "   :caption: one",
      "",
      "   SELECT 1;",
      "",
      "   SELECT 2;",
      "",
      "After the block.",
    ].join("\n");
    expect(examplesIn(page, true)).toEqual([{ line: 4, lang: "sql", code: "SELECT 1;\n\nSELECT 2;" }]);
  });

  test("reads a reStructuredText literal block in the language the page's highlight directive set", () => {
    const page = [
      ".. highlight:: psql",
      "",
      "Here's an example statement::",
      "",
      "    cr> SELECT 1;",
      "    SELECT 1 row in set (... sec)",
      "",
      ".. note::",
      "",
      "    Not code.",
    ].join("\n");
    expect(examplesIn(page, true)).toEqual([
      { line: 5, lang: "psql", code: "cr> SELECT 1;\nSELECT 1 row in set (... sec)" },
    ]);
  });

  test("reads a literalinclude in MyST or reStructuredText as an example whose code its file holds", () => {
    const myst = ["```{literalinclude} ../code/frame.py", ":lines: 2-3", "```"].join("\n");
    const rst = ["Run:", "", ".. literalinclude:: query.txt", "   :language: SQL", "   :start-after: -- begin"].join(
      "\n",
    );
    expect(examplesIn(myst, false)).toEqual([
      { line: 1, lang: "python", code: "", include: { path: "../code/frame.py", options: { lines: "2-3" } } },
    ]);
    expect(examplesIn(rst, true)).toEqual([
      {
        line: 3,
        lang: "sql",
        code: "",
        include: { path: "query.txt", options: { language: "SQL", "start-after": "-- begin" } },
      },
    ]);
  });

  test("cuts an included file by its lines, then by the markers it starts after and ends before", () => {
    const file = "import x\n-- begin\nSELECT 1;\nSELECT 2;\n-- end\ntail\n";
    expect(includedCode(file, { path: "f", options: { lines: "2-5" } })).toBe("-- begin\nSELECT 1;\nSELECT 2;\n-- end");
    expect(includedCode(file, { path: "f", options: { "start-after": "-- begin", "end-before": "-- end" } })).toBe(
      "SELECT 1;\nSELECT 2;",
    );
    expect(includedCode(file, { path: "f", options: { lines: "1,6" } })).toBe("import x\ntail");
  });

  test("lints a printed table fenced as code and a statement fenced as output, and nothing else", () => {
    const page = [
      "```sql",
      "+----+",
      "| id |",
      "+----+",
      "```",
      "",
      "```text",
      "INSERT INTO t VALUES (1);",
      "```",
      "",
      "```text",
      "cr> SELECT 1;",
      "```",
      "",
      "```sql",
      "SELECT 1;",
      "```",
    ].join("\n");
    expect(misfencedIn(page, false).map(({ line, lang }) => [line, lang])).toEqual([
      [1, "sql"],
      [7, "text"],
    ]);
  });
});
