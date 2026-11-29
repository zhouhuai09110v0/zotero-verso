// The English interface: every Chinese string the user can see has an English entry in content/i18n.js.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { read, load, EN } from "./helpers/load.mjs";

const HAN = /[一-鿿]/;
const placeholders = (s) => (String(s).match(/\{\d+\}/g) || []).sort().join(",");

/** Chinese text of the settings page, as the DOM sees it: trimmed text nodes and label-like attributes. */
function xhtmlStrings() {
  const x = read("content/preferences.xhtml").replace(/<!--[\s\S]*?-->/g, "").replace(/<html:style>[\s\S]*?<\/html:style>/, "");
  const decode = (s) => s.replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const out = new Set();
  for (const m of x.matchAll(/>([^<>]+)</g)) { const t = decode(m[1]).trim(); if (HAN.test(t)) out.add(t); }
  for (const m of x.matchAll(/\b(?:label|placeholder|description|tooltiptext|title)="([^"]*)"/g)) { const t = decode(m[1]); if (HAN.test(t)) out.add(t); }
  return [...out];
}
/** Literal keys passed to tr("…") in the code (string concatenations are not keys). */
function trKeys(file) {
  const out = new Set();
  for (const m of read(file).matchAll(/\btr\(\s*"((?:[^"\\]|\\.)*)"/g)) out.add(JSON.parse('"' + m[1] + '"'));
  return [...out].filter((k) => HAN.test(k));
}

describe("English interface", () => {
  test("every Chinese string of the settings page has an English entry", () => {
    const missing = xhtmlStrings().filter((s) => EN[s] == null);
    assert.deepEqual(missing, []);
  });
  for (const file of ["content/clitrans.js", "content/preferences.js", "bootstrap.js"]) {
    test("every tr() key in " + file + " has an English entry", () => {
      const missing = trKeys(file).filter((k) => EN[k] == null);
      assert.deepEqual(missing, []);
    });
  }
  test("translations keep their {0} placeholders and contain no Chinese (except examples)", () => {
    for (const [zh, en] of Object.entries(EN)) {
      assert.equal(placeholders(en), placeholders(zh), zh);
      if (!/供应链金融|中文/.test(en)) assert.ok(!HAN.test(en), zh + " → " + en);
    }
  });
  test("layout labels, progress stages and quick questions are covered", () => {
    const src = read("content/clitrans.js");
    const block = (name) => src.slice(src.indexOf("const " + name), src.indexOf("};", src.indexOf("const " + name)) + 2);
    const strings = (txt) => [...txt.matchAll(/"([^"]*[一-鿿][^"]*)"/g)].map((m) => m[1]);
    for (const s of strings(block("STAGE_ZH"))) assert.ok(EN[s] != null, s);
    for (const m of block("LAYOUTS").matchAll(/label: "([^"]+)"/g)) assert.ok(EN[m[1]] != null, m[1]);
    const quick = src.slice(src.indexOf("const QA_QUICK"), src.indexOf("];", src.indexOf("const QA_QUICK")));
    for (const s of strings(quick)) assert.ok(EN[s] != null, s);
  });
  test("tr() picks the language from the setting or from Zotero's locale", () => {
    assert.equal(load().t.tr === undefined, true); // tr is on the module, not in _t
    assert.equal(load().mod.tr("复制"), "复制");
    assert.equal(load({ locale: "en-US" }).mod.tr("复制"), "Copy");
    assert.equal(load({ prefs: { uiLanguage: "en" } }).mod.tr("{0} 翻译中…", "GPT"), "GPT translating…");
    assert.equal(load({ locale: "en-US", prefs: { uiLanguage: "zh" } }).mod.tr("复制"), "复制");
    assert.equal(load({ locale: "en-US" }).mod.tr("没有这条"), "没有这条"); // missing entries stay as they are
    assert.equal(load({ locale: "en-US" }).t.fmtDuration(65000), "1 min 05 s");
  });
});
