import { readFileSync } from "node:fs";

const brief = readFileSync(0, "utf8");
const fixing = brief.startsWith("musai could not land");
const file = /(?:into|could not land) (\S+?),/.exec(brief)[1];
const first = [
  "world tale",
  "predicate in moves",
  "predicate holder changes",
  "predicate purse amount",
  "law roads: travel in",
  "  Couford -- Veadale 16h",
  "moment s0 on 1747-07-28T10:00",
  "moment s1 after s0 gap 2h",
  "@s0",
  "  Ilse.in = Couford",
  "  the copper map.holder = Ilse",
  "@s1",
  fixing ? "  Ilse.in = Veadale" : "  Ilse.in Veadale",
  "  the copper map.holder = Tobin",
];
const second = [
  "world tale",
  "moment s2 after s1 gap 18h",
  "moment s3 after s2 gap 6h",
  "@s2",
  "  Tobin.in = Veadale",
  "@s3",
  "  Tobin.in = Couford",
  "  Tobin.purse - 4",
];
const lines = file.endsWith("-000.canon") ? first : second;
process.stdout.write("Here is the file.\n\n```canon\n" + lines.join("\n") + "\n```\n");
