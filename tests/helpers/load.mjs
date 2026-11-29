// Loads content/clitrans.js outside Zotero: the module only reaches Zotero / the OS through `env`,
// so a stub env with an in-memory pref store is enough for the pure functions.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Defaults from prefs.js, keyed the way the module asks for them ("clitrans.targetLang"). */
export function defaultPrefs() {
  const out = {};
  const pref = (k, v) => { out[k.replace(/^extensions\.zotero\./, "")] = v; };
  vm.runInNewContext(read("prefs.js"), { pref });
  return out;
}

/** A fresh module instance. `prefs` overrides defaults; `isWin` / `isMac` pick the platform. */
export function load({ prefs = {}, isWin = false, isMac = true, version = "0.0.0-test" } = {}) {
  const store = Object.assign(defaultPrefs(), Object.fromEntries(Object.entries(prefs).map(([k, v]) => ["clitrans." + k, v])));
  const Zotero = {
    isWin, isMac,
    debug() {},
    Prefs: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
  };
  const ctx = vm.createContext({ TextDecoder, TextEncoder, URL, console });
  vm.runInContext(read("content/clitrans.js"), ctx, { filename: "content/clitrans.js" });
  const mod = ctx.createCLITrans({
    Zotero, Subprocess: null, setTimeout, clearTimeout,
    Services: { env: { get: () => "" } }, rootURI: "file:///verso/", pluginID: "clitranslate@lisusu.local", version,
  });
  return { mod, t: mod._t, store };
}

/** Values made inside the vm context have other prototypes: compare them as plain JSON. */
export const plain = (v) => JSON.parse(JSON.stringify(v));
