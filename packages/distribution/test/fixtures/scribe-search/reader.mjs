import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const brief = readFileSync(0, "utf8");
const [model, search] = process.argv.slice(2);
const fence = (lines) => process.stdout.write("```canon\n" + lines.join("\n") + "\n```\n");
if (process.env.MUSAI_SCRIBE_READING === "search") {
  const answer = /Write the canon to the file (\S+), however long/.exec(brief)[1];
  mkdirSync(dirname(answer), { recursive: true });
  writeFileSync(answer, "world ledger\n" + readFileSync(search, "utf8"));
  process.stdout.write(`The canon is in ${answer}.\n`);
} else {
  const passage = /<passage>\n([\s\S]*?)\n<\/passage>/.exec(brief)[1];
  const scene = /## (\d+)/.exec(passage)[1];
  const blind = brief.startsWith("The passage below");
  const lines = ["world ledger"];
  if (!blind) {
    lines.push(scene === "1" ? "moment s1" : "moment s2 after s1");
  }
  lines.push("@s" + scene);
  if (scene === "1") {
    lines.push("  ansel.paid = 2 coppers to the ferryman");
  } else if (model === "model-3" || model === "model-w") {
    lines.push("  wren.paid = 5 silver to the miller");
  }
  fence(lines);
}
