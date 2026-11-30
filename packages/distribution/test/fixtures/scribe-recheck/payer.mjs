import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// `misreads` swaps `swap` scenes, drops `drop` ones; `reader` drops `skip`, `skim` in a batch.
const brief = readFileSync(0, "utf8");
const model = process.argv[2];
const passage = /<passage>\n([\s\S]*?)<\/passage>/.exec(brief)?.[1] ?? "";
const listed = (name) =>
  existsSync(join(process.cwd(), name)) ? readFileSync(join(process.cwd(), name), "utf8").trim().split(/\s+/) : [];
const misreads = model === "misreads";
const swap = misreads ? listed("swap") : [];
const scenesAsked = [...passage.matchAll(/^Scene (\d+)\./gm)].length;
const skipped = model === "reader" ? [...listed("skip"), ...(scenesAsked > 1 ? listed("skim") : [])] : [];
const drop = misreads ? listed("drop") : skipped;
const first = brief.startsWith("Scribe ");
const scenes = [...passage.matchAll(/^Scene (\d+)\. (.*)$/gm)];
appendFileSync(join(process.cwd(), "calls.log"), model + " " + scenes.map(([, n]) => n).join(",") + "\n");
// A call that fails, as a rate limit does, answers nothing at all.
if (!misreads && listed("silent").length > 0) {
  process.exit(0);
}
const lines = ["world coins"];
if (first && scenes[0]?.[1] === "0") {
  lines.push("predicate purse amount ; readings majority", "law solvent: bound purse ; least 0");
} else if (first && misreads && listed("redeclare").length > 0) {
  // As a model may: the purse declared again in a later passage, silent on its readings.
  lines.push("predicate purse amount");
}
for (const [, n, text] of scenes) {
  if (first) {
    lines.push(n === "0" ? "moment s0" : "moment s" + n + " after s" + (Number(n) - 1));
  }
  lines.push("@s" + n);
  for (const [, who, coins] of text.matchAll(/(\w+) has (\d+) coins/g)) {
    lines.push("  " + who + ".purse + " + coins);
  }
  const paid = /^(\w+) paid (\w+) (\d+) coins?\./.exec(text);
  if (paid !== null && !drop.includes(n)) {
    const [payer, payee] = swap.includes(n) ? [paid[2], paid[1]] : [paid[1], paid[2]];
    // A model may note payments its own way: `amounts` numbers by coins, `words` names the payee.
    const note =
      " ; note s" +
      n +
      " pay " +
      (misreads && listed("amounts").length > 0 ? paid[3] : "1") +
      (misreads && listed("words").length > 0 ? " to " + payee : "");
    lines.push("  " + payer + ".purse - " + paid[3] + note);
    lines.push("  " + payee + ".purse + " + paid[3] + note);
  }
}
process.stdout.write("```canon\n" + lines.join("\n") + "\n```\n");
