#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModuleArtefacts } from "@musai/devkit";
import { canonicalBytes } from "@musai/records";
import { sourceStamp } from "./source-stamp.mjs";

const ARTEFACTS_DIR = fileURLToPath(new URL("../dist/artefacts/", import.meta.url));
const CHECKOUT = fileURLToPath(new URL("../../../", import.meta.url));
const SHIPPED = [
  { source: fileURLToPath(new URL("../../core-module/", import.meta.url)), out: ARTEFACTS_DIR },
  {
    source: fileURLToPath(new URL("../../harness-claude/", import.meta.url)),
    out: join(ARTEFACTS_DIR, "harness-claude"),
  },
  { source: fileURLToPath(new URL("../../world-module/", import.meta.url)), out: join(ARTEFACTS_DIR, "world") },
  { source: fileURLToPath(new URL("../../story-module/", import.meta.url)), out: join(ARTEFACTS_DIR, "story") },
];

// Every workspace descends from the receipt's commit, so a build-time clock would move every brief.
const PINNED_BUILD_INSTANT = "1970-01-01T00:00:00.000Z";

/** Files a package's build does not read, so editing one leaves its build current. */
const UNBUILT = /^(dist|node_modules|test|vitest\..*|.*\.md)$/;

function newestSource(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (UNBUILT.test(entry.name)) {
      continue;
    }
    const path = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestSource(path) : statSync(path).mtimeMs);
  }
  return newest;
}

/** The workspace packages the shipped build reads whose own `dist/` is older than their sources. */
function lagging() {
  const packages = join(CHECKOUT, "packages");
  const byName = new Map();
  for (const dir of readdirSync(packages)) {
    const path = join(packages, dir, "package.json");
    if (existsSync(path)) {
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      byName.set(manifest.name, { dir: join(packages, dir), manifest });
    }
  }
  const seen = new Set();
  const behind = [];
  const visit = (name) => {
    const found = byName.get(name);
    if (found === undefined || seen.has(name)) {
      return;
    }
    seen.add(name);
    const { dir, manifest } = found;
    for (const [dep, spec] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      if (String(spec).startsWith("workspace:")) {
        visit(dep);
      }
    }
    if (manifest.scripts?.build === undefined || name === "@musai/distribution") {
      return;
    }
    const output = join(dir, "dist", "index.js");
    if (!existsSync(output) || statSync(output).mtimeMs < newestSource(dir)) {
      behind.push(name);
    }
  };
  visit("@musai/distribution");
  for (const { source } of SHIPPED) {
    visit(JSON.parse(readFileSync(join(source, "package.json"), "utf8")).name);
  }
  return behind.sort();
}

async function main() {
  const behind = lagging();
  if (behind.length > 0) {
    throw new Error(
      `${behind.join(", ")} built before their sources last changed, and this build would ship them stale: ` +
        "run `pnpm build` from the repository's root",
    );
  }
  for (const { source, out } of SHIPPED) {
    const { name, version, bundleBytes, manifest, buildReceipt } = await buildModuleArtefacts(source, {
      now: () => PINNED_BUILD_INSTANT,
    });
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "bundle.js"), bundleBytes);
    await writeFile(join(out, "manifest.json"), canonicalBytes(manifest));
    await writeFile(join(out, "build-receipt.json"), canonicalBytes(buildReceipt));
    await writeFile(join(out, "install.json"), canonicalBytes({ name, version }));
  }
  // `musai scribe` hands a scribe the world's language as the skill teaches it.
  await copyFile(
    fileURLToPath(new URL("../../world-module/author/skill/language.md", import.meta.url)),
    join(ARTEFACTS_DIR, "world", "language.md"),
  );
  // What a clone runs can then tell whether its checkout has moved past its build.
  await writeFile(join(ARTEFACTS_DIR, "source.json"), `${JSON.stringify(sourceStamp(CHECKOUT))}\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
