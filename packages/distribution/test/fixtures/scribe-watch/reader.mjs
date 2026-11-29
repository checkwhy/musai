import { readFileSync } from "node:fs";

const brief = readFileSync(0, "utf8");
if (brief.startsWith("A reader will read")) {
  const refused = brief.includes("The last draft was refused:");
  const asks = refused ? "ask first-payers: stated ?p.paid = ?x at story-time: s1" : "who paid first";
  process.stdout.write("```watch\npredicate paid many ; means money handed over\n" + asks + "\n```\n");
  process.exit(0);
}
const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(brief)[1];
const scene = /## (\d+)/.exec(passage)[1];
const watched = new Set([...brief.matchAll(/^- (\w+):/gm)].map((m) => m[1]));
const lines = ["world ledger"];
const again = brief.startsWith("Read ");
if (!again) {
  lines.push(scene === "1" ? "moment s1" : "moment s2 after s1", "@s" + scene);
  if (scene === "1") {
    lines.push("  ansel.paid = 2 coppers to the ferryman");
  } else {
    lines.push("  wren.paid = 5 silver to the miller");
  }
} else {
  lines.push("@s" + scene);
}
if (watched.has("loves") && scene === "2") {
  lines.push("  wren.loves = ansel");
}
process.stdout.write("```canon\n" + lines.join("\n") + "\n```\n");
