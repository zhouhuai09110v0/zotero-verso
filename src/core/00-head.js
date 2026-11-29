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
  const LOG = (...a) => {
    try { Zotero.debug("[CLITrans] " + a.map(String).join(" ")); } catch (e) {}
  };

