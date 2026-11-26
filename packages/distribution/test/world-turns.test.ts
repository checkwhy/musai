import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const TURNS = fileURLToPath(new URL("../../world-module/author/turns.mjs", import.meta.url));

const PRINTED = [
  "Lighthouse chat - printed 1/3",
  "You said: Write the opening of a story about a keeper called Brann.",
  "Gemini said: Brann climbed the last of the hundred steps.",
  "The lamp was cold.",
  "\fLighthouse chat - printed 2/3",
  "You said:",
  "Actually, Brann is a woman, and she has kept the light for forty years.",
  "Gemini said:",
  "Then she climbed the steps as she had every night since the war.",
  "\fLighthouse chat - printed 3/3",
  "User prompt: What does she keep in the oil store?",
  "Response: Letters she never sent.",
].join("\n");

const SAVED =
  "<html><body><div>You said: Name the island.</div><p>Gemini said: Skarr &amp; its reefs.</p>" +
  "<script>ignored()</script><div>You said: Who rows the supply boat?</div><p>Gemini said: Old Imre.</p></body></html>";

const folders: string[] = [];

function exported(name: string, text: string): string {
  const folder = mkdtempSync(join(tmpdir(), "turns-"));
  folders.push(folder);
  writeFileSync(join(folder, name), text);
  return folder;
}

const run = (...args: string[]) => spawnSync(process.execPath, [TURNS, ...args], { encoding: "utf8" });

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("splitting a chat export into turns", () => {
  test("numbers each prompt and its answer in order, with the page it opens on", () => {
    const folder = exported("chat.txt", PRINTED);
    const { stdout, status } = run(join(folder, "chat.txt"));
    expect(status).toBe(0);
    expect(stdout).toContain("3 turns");
    expect(stdout).toContain("| 1 | 1 |  | Write the opening of a story about a keeper called Brann. |");
    expect(stdout).toContain("| 2 | 2 |  | Actually, Brann is a woman, and she has kept the light for forty years. |");
    expect(stdout).toContain("| 3 | 3 |  | What does she keep in the oil store? |");
  });

  test("drops a line every printed page repeats, as a browser's header", () => {
    const folder = exported("chat.txt", PRINTED);
    run(join(folder, "chat.txt"), "--out", join(folder, "draft"));
    const second = readFileSync(join(folder, "draft", "turns", "02.md"), "utf8");
    expect(second).toContain("## Answer\n\nThen she climbed the steps as she had every night since the war.");
    expect(second).not.toContain("printed");
  });

  test("reads saved HTML as its text, without scripts or markup", () => {
    const folder = exported("chat.html", SAVED);
    const { stdout } = run(join(folder, "chat.html"), "--out", join(folder, "draft"));
    expect(stdout).toContain("2 turn file(s)");
    expect(readFileSync(join(folder, "draft", "turns", "01.md"), "utf8")).toContain("Skarr & its reefs.");
    expect(readFileSync(join(folder, "draft", "index.md"), "utf8")).not.toContain("ignored");
  });

  test("refuses to write over an index that exists unless forced", () => {
    const folder = exported("chat.txt", PRINTED);
    run(join(folder, "chat.txt"), "--out", join(folder, "draft"));
    expect(run(join(folder, "chat.txt"), "--out", join(folder, "draft")).status).toBe(2);
    expect(run(join(folder, "chat.txt"), "--out", join(folder, "draft"), "--force").status).toBe(0);
  });

  test("names the markers it looks for when it finds no turn", () => {
    const folder = exported("notes.txt", "just some notes\nno chat here\n");
    const { stderr, status } = run(join(folder, "notes.txt"));
    expect(status).toBe(1);
    expect(stderr).toContain("You said:");
  });
});
