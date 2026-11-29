/* Verso (formerly Verso Translate) — core module.
 * Loaded by bootstrap.js via Services.scriptloader.loadSubScript into a scope
 * object; exposes createCLITrans(env). Everything that touches Zotero / the OS
 * goes through `env`, so the pure logic can be unit-tested outside Zotero.
 */
/* eslint-disable no-unused-vars */
function createCLITrans(env) {
  "use strict";
  const { Zotero } = env;
  const PREF = "clitrans.";
  // the last errors, for "copy diagnostics"
  const recentErrors = [];
  const LOG = (...a) => {
    const text = a.map(String).join(" ");
    try { Zotero.debug("[CLITrans] " + text); } catch (e) {}
    if (a.some((x) => x instanceof Error || (x && typeof x === "object" && "message" in x && "stack" in x))) {
      recentErrors.push(new Date().toISOString().slice(0, 19).replace("T", " ") + "  " + text.slice(0, 400));
      if (recentErrors.length > 20) recentErrors.shift();
    }
  };

