import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { keeper } = JSON.parse(readFileSync("data/canon.json", "utf8"));
const note = readFileSync("notes/n042.txt", "utf8");
const named = execFileSync("sh", ["-c", `grep -c ${keeper} notes/n042.txt`], { encoding: "utf8" }).trim();
if (!note.includes(keeper) || named !== "1") {
  console.log(`the keeper ${keeper} is not in note 42`);
  process.exit(1);
}
