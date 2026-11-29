#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROMPT = "$ ";
const ELIDED = "...";
const SHORT_ID = /\b[0-9a-f]{12}\b/g;

const HEREDOC = /<<-?\s*'?(\w+)'?\s*$/;

/** Each `$ ` line with the lines the page prints under it; a heredoc's lines are its command's. */
function commandsOf(code) {
  const commands = [];
  let heredoc;
  for (const line of code.split("\n")) {
    if (heredoc !== undefined) {
      commands.at(-1).command += `\n${line}`;
      heredoc = line === heredoc ? undefined : heredoc;
    } else if (line.startsWith(PROMPT)) {
      commands.push({ command: line.slice(PROMPT.length), shows: [] });
      heredoc = HEREDOC.exec(line)?.[1];
    } else if (commands.length > 0) {
      commands.at(-1).shows.push(line);
    }
  }
  return commands;
}

function normal(line, home) {
  return line.replaceAll(home, "~").replace(SHORT_ID, "<id>").trimEnd();
}

/** Whether `said` reads as `shown`, where a line of `...` stands for any run of lines. */
function matches(shown, said) {
  if (shown.length === 0) {
    return said.length === 0;
  }
  if (shown[0] === ELIDED) {
    return said.some((_, at) => matches(shown.slice(1), said.slice(at))) || matches(shown.slice(1), []);
  }
  return said.length > 0 && shown[0] === said[0] && matches(shown.slice(1), said.slice(1));
}

// Exit 0: every command printed what the page shows under it; 1: one did not; 2: cannot tell.
const example = JSON.parse(process.argv[2] ?? "null");
if (example === null || example.lang !== "console") {
  console.error("hand one console example, as musai docs does");
  process.exit(2);
}
const earlier = example.before.filter(({ lang }) => lang === "console").flatMap(({ code }) => commandsOf(code));
const checked = commandsOf(example.code);
const home = realpathSync(mkdtempSync(join(tmpdir(), "musai-console-")));
const marker = `--- ${process.pid} command`;
const script = [...earlier, ...checked]
  .map(({ command }, at) => `printf '%s\\n' '${marker} ${at}'\n{\n${command}\n} 2>&1`)
  .join("\n");
const ran = spawnSync("sh", ["-c", script], {
  cwd: home,
  env: {
    PATH: process.env.PATH,
    HOME: home,
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    GIT_AUTHOR_NAME: "you",
    GIT_AUTHOR_EMAIL: "you@example.com",
    GIT_COMMITTER_NAME: "you",
    GIT_COMMITTER_EMAIL: "you@example.com",
  },
  encoding: "utf8",
  timeout: 300_000,
});
rmSync(home, { recursive: true, force: true });
if (ran.error !== undefined) {
  console.error(`the transcript could not run: ${ran.error.message}`);
  process.exit(2);
}
const said = ran.stdout.split(`${marker} `).slice(1);
let wrong = 0;
checked.forEach(({ command, shows }, at) => {
  const output = (said[earlier.length + at] ?? "").split("\n").slice(1);
  const lines = output.map((line) => normal(line, home));
  while (lines.at(-1) === "") {
    lines.pop();
  }
  const shown = shows.map((line) => normal(line, home));
  while (shown.at(-1) === "") {
    shown.pop();
  }
  if (!matches(shown, lines)) {
    wrong += 1;
    console.log(`$ ${command}\n  the page shows:\n${shown.map((l) => `    ${l}`).join("\n")}`);
    console.log(`  it printed:\n${lines.map((l) => `    ${l}`).join("\n")}`);
  }
});
process.exit(wrong === 0 ? 0 : 1);
