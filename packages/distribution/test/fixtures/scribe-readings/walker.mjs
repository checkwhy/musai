import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const brief = readFileSync(0, "utf8");
const passage = /<passage>\n([\s\S]*?)<\/passage>/.exec(brief)?.[1] ?? "";
const scenes = [...passage.matchAll(/^Scene (\d+)\. (\w+) is in (\w+)\./gm)];
const log = join(process.cwd(), "calls.log");
const first = scenes[0]?.[1] ?? "";
const earlier = /^The end of (\S+),/m.exec(brief)?.[1] ?? "-";
const reader = process.argv[2];
appendFileSync(log, first + " " + earlier + (reader === undefined ? "" : " " + reader) + "\n");
// A script reader that cannot parse a passage replies with nothing, as a regular-text parser does.
if (reader === "script" && first === "2") {
  process.stdout.write("```canon\nworld walks\n```\n");
  process.exit(0);
}
const failOnce = join(process.cwd(), "fail-once-" + first);
if (existsSync(failOnce) && !existsSync(failOnce + ".done")) {
  writeFileSync(failOnce + ".done", "");
  process.stderr.write("the reader broke on scene " + first);
  process.exit(1);
}
const lines = ["world walks"];
// A reader that also counts a coin a scene, so a second reader rereads the lines feeding the sum.
const purse = existsSync(join(process.cwd(), "purse"));
if (first === "0") {
  lines.push("predicate in moves", ...(purse ? ["predicate purse amount"] : []));
}
// A reader that orders a passage read ahead after the last moment it was shown, as a model may.
const forks = existsSync(join(process.cwd(), "fork")) && brief.includes("read alongside this one");
// A reader that heeds the line the brief quotes from just before its passage orders after that.
const before = existsSync(join(process.cwd(), "heed"))
  ? /comes\nafter, .*:\nScene (\d+)\./.exec(brief)?.[1]
  : undefined;
for (const [index, [, n, who, where]] of scenes.entries()) {
  const shown = /^moment (\S+)/gm.exec(brief.split("The end of")[1] ?? "")?.[1];
  const after = forks && index === 0 ? (before === undefined ? shown : "s" + before) : undefined;
  lines.push(n === "0" ? "moment s0" : "moment s" + n + " after " + (after ?? "s" + (Number(n) - 1)));
  lines.push("@s" + n, "  " + who + ".in = " + where);
  if (purse) {
    lines.push("  " + who + ".purse + 1");
  }
}
process.stdout.write("```canon\n" + lines.join("\n") + "\n```\n");
