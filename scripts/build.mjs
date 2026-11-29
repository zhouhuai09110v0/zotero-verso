#!/usr/bin/env node
// Builds content/clitrans.js from src/core/*.js.   node scripts/build.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { ROOT, CORE_OUT, buildCore } from "./lib.mjs";

const out = path.join(ROOT, CORE_OUT);
const text = buildCore();
const current = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
if (process.argv.includes("--check")) {
  if (current !== text) { console.error("✗ " + CORE_OUT + " is out of date: run node scripts/build.mjs"); process.exit(1); }
  console.log("✓ " + CORE_OUT + " is up to date");
} else if (current !== text) {
  fs.writeFileSync(out, text);
  console.log("✓ built " + CORE_OUT + " (" + text.split("\n").length + " lines)");
} else console.log("✓ " + CORE_OUT + " already up to date");
