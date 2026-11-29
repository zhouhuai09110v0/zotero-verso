// Checks that the files a release consists of agree with each other:
// manifest.json ↔ update.json ↔ the committed .xpi ↔ README, and code ↔ prefs.js defaults.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROOT, read, defaultPrefs } from "./helpers/load.mjs";
import { sha256, readZipEntry, xpiName, ADDON_ID, REPO, buildCore, CORE_OUT } from "../scripts/lib.mjs";

const manifest = JSON.parse(read("manifest.json"));
const updates = JSON.parse(read("update.json")).addons[ADDON_ID].updates;
const latest = updates[updates.length - 1];

describe("release files", () => {
  test("manifest", () => {
    assert.equal(manifest.applications.zotero.id, ADDON_ID);
    assert.equal(manifest.applications.zotero.update_url, `https://raw.githubusercontent.com/${REPO}/main/update.json`);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    for (const icon of Object.values(manifest.icons)) assert.ok(fs.existsSync(path.join(ROOT, icon)), icon);
  });
  test("update.json lists the manifest version last, in ascending order", () => {
    assert.equal(latest.version, manifest.version);
    const vs = updates.map((u) => u.version);
    assert.equal(new Set(vs).size, vs.length, "duplicate versions");
    const t = vm.runInNewContext("(" + read("content/clitrans.js").match(/function cmpVersion\(a, b\) \{[\s\S]+?\n  \}/)[0] + ")");
    for (let i = 1; i < vs.length; i++) assert.ok(t(vs[i - 1], vs[i]) < 0, vs[i - 1] + " before " + vs[i]);
  });
  test("every update entry points at a committed .xpi with the right hash", () => {
    for (const u of updates) {
      const file = path.basename(u.update_link);
      assert.equal(u.update_link, `https://raw.githubusercontent.com/${REPO}/main/${file}`);
      const p = path.join(ROOT, file);
      assert.ok(fs.existsSync(p), "missing " + file);
      assert.equal(u.update_hash, "sha256:" + sha256(p), file);
      assert.equal(u.applications.zotero.strict_min_version, manifest.applications.zotero.strict_min_version);
    }
  });
  test("the latest .xpi carries the same manifest", () => {
    const inner = JSON.parse(readZipEntry(path.join(ROOT, xpiName(manifest.version)), "manifest.json"));
    assert.equal(inner.version, manifest.version);
    assert.equal(inner.applications.zotero.id, ADDON_ID);
  });
  test("README badge, download link and changelog name the current version", () => {
    const readme = read("README.md");
    assert.match(readme, new RegExp(`badge/version-${manifest.version.replace(/\./g, "\\.")}-`));
    assert.ok(readme.includes(`(${xpiName(manifest.version)})`), "download link");
    assert.ok(readme.includes(`\n**${manifest.version}**\n`), "changelog entry");
  });
});

describe("code ↔ settings", () => {
  // read with `pref()` but deliberately without a default: unset means "off" / "same as defaultEngine"
  const HIDDEN = new Set(["docEngine", "inPlaceLayout"]);
  test("every pref the code reads has a default in prefs.js", () => {
    const defaults = defaultPrefs();
    const used = new Set();
    for (const f of ["content/clitrans.js", "content/preferences.js", "bootstrap.js", "content/preferences.xhtml"]) {
      const s = read(f);
      for (const m of s.matchAll(/\b(?:pref|setPref)\(\s*"([A-Za-z0-9_]+)"/g)) used.add(m[1]);
      for (const m of s.matchAll(/clitrans\.([A-Za-z][A-Za-z0-9_]*)\b(?!\.)/g)) if (m[1] !== "js") used.add(m[1]);
    }
    const missing = [...used].filter((k) => !HIDDEN.has(k) && !(("clitrans." + k) in defaults));
    assert.deepEqual(missing, []);
  });
  test("content/clitrans.js is built from src/core (run node scripts/build.mjs)", () => {
    assert.ok(read(CORE_OUT) === buildCore(), "content/clitrans.js differs from src/core — run node scripts/build.mjs");
  });
  test("scripts compile", () => {
    for (const f of ["bootstrap.js", "content/clitrans.js", "content/preferences.js", "prefs.js"])
      assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), f);
  });
  test("files loaded through rootURI exist", () => {
    for (const f of ["bootstrap.js", "content/clitrans.js"])
      for (const m of read(f).matchAll(/rootURI \+ "([^"]+)"/g)) assert.ok(fs.existsSync(path.join(ROOT, m[1])), m[1]);
  });
  test("preferences.xhtml is well-formed XML", () => {
    const x = read("content/preferences.xhtml");
    // no XML parser in Node: check tag balance, which is what breaks the settings pane
    const stack = [];
    for (const m of x.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
      if (m[3]) continue;
      if (m[1]) assert.equal(stack.pop(), m[2], "closing </" + m[2] + ">");
      else stack.push(m[2]);
    }
    assert.deepEqual(stack, []);
  });
});
