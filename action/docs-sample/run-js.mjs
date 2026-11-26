#!/usr/bin/env node
import { inspect } from "node:util";
import { runInNewContext } from "node:vm";

// Exit 0: prints as the page shows; 1: throws or prints otherwise; 3: cannot tell.
const example = JSON.parse(process.argv[2]);
if (/\.\.\./.test(example.code)) {
  console.log("the example holds an elision a reader fills in");
  process.exit(3);
}
const printed = [];
const console_ = {
  log: (...values) => printed.push(values.map((v) => (typeof v === "string" ? v : inspect(v))).join(" ")),
};
try {
  const scope = { console: console_ };
  for (const earlier of example.before) {
    runInNewContext(earlier.code, scope);
  }
  printed.length = 0;
  runInNewContext(example.code, scope);
} catch (error) {
  console.log(`it throws ${error}`);
  process.exit(1);
}
const shown = (example.shows ?? "").trim();
if (shown !== "" && printed.join("\n").trim() !== shown) {
  console.log(`the page shows ${JSON.stringify(shown)}, it prints ${JSON.stringify(printed.join("\n"))}`);
  process.exit(1);
}
console.log("prints as shown");
