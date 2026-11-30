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
export const EN = (() => { const c = { }; vm.runInNewContext(read("content/i18n.js"), c); return c.VERSO_EN; })();

export function load({ prefs = {}, isWin = false, isMac = true, version = "0.0.0-test", services = {}, globals = {}, Subprocess = null, zotero = {}, locale = "zh-CN" } = {}) {
  const store = Object.assign(defaultPrefs(), Object.fromEntries(Object.entries(prefs).map(([k, v]) => ["clitrans." + k, v])));
  const Zotero = {
    isWin, isMac, locale,
    debug() {},
    Prefs: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    ...zotero,
  };
  const ctx = vm.createContext({ TextDecoder, TextEncoder, URL, console, ...globals });
  vm.runInContext(read("content/clitrans.js"), ctx, { filename: "content/clitrans.js" });
  const mod = ctx.createCLITrans({
    Zotero, Subprocess, setTimeout, clearTimeout,
    Services: { env: { get: () => "" }, ...services }, rootURI: "file:///verso/", pluginID: "clitranslate@lisusu.local", version, i18n: EN,
  });
  return { mod, t: mod._t, store };
}

/** Values made inside the vm context have other prototypes: compare them as plain JSON. */
export const plain = (v) => JSON.parse(JSON.stringify(v));

/** An in-memory stand-in for Services.logins plus the Components.Constructor it needs. */
export function fakeLogins({ broken = false } = {}) {
  const logins = [];
  const LoginInfo = function (origin, action, realm, user, password) { Object.assign(this, { origin, action, realm, user, password }); };
  return {
    logins,
    services: {
      logins: {
        findLogins: (origin, action, realm) => logins.filter((l) => l.origin === origin && l.realm === realm),
        removeLogin: (l) => { logins.splice(logins.indexOf(l), 1); },
        addLoginAsync: async (l) => { if (broken) throw new Error("NSS unusable"); logins.push(l); },
      },
    },
    globals: { Components: { Constructor: () => LoginInfo, interfaces: { nsILoginInfo: {} } } },
  };
}

/** A stand-in for `codex app-server` on Subprocess: answers the JSON-RPC calls Verso makes and streams
 *  `reply(text)` back in pieces. `script` can override what happens per spawn / per turn. */
// hangHomes: CODEX_HOMEs ("" = none set) whose turns never get an answer, as when the model is at capacity
export function fakeCodex({ reply = (u) => "译文：" + u, failTurn = null, unknownFlag = null, exitAtStart = false, stall = false, hangHomes = [] } = {}) {
  const log = { spawns: [], homes: [], turns: [], requests: [], unsubscribed: [], interrupted: [] };
  const Subprocess = {
    call: async ({ arguments: args, environment = {} }) => {
      const home = environment.CODEX_HOME || "";
      log.spawns.push(args);
      log.homes.push(home);
      const out = [], errOut = [];
      let closed = false;
      const wakes = new Map(); // one waiting reader per queue
      const wake = (q) => { const w = wakes.get(q); if (w) { wakes.delete(q); w(); } };
      const push = (q, s) => { q.push(new TextEncoder().encode(s)); wake(q); };
      const emit = (m) => { if (!broken) push(out, JSON.stringify(m) + "\n"); };
      const close = () => { closed = true; wake(out); wake(errOut); };
      const reader = (q) => ({ read: async () => { for (;;) { if (q.length) return q.shift(); if (closed) return new Uint8Array(0); await new Promise((r) => wakes.set(q, r)); } } });
      const broken = exitAtStart || (unknownFlag && args.includes(unknownFlag));
      if (broken) {
        setTimeout(() => { push(errOut, exitAtStart ? "boom: cannot start\n" : "Error: Unknown feature flag: " + unknownFlag + "\n"); close(); }, 5);
      }
      let threads = 0;
      const proc = {
        stdout: reader(out), stderr: reader(errOut),
        kill: () => close(),
        wait: async () => ({ exitCode: 0 }),
        stdin: {
          close: async () => {},
          write: async (s) => {
            for (const line of String(s).split("\n").filter(Boolean)) {
              const m = JSON.parse(line);
              if (m.id == null) continue; // notifications
              log.requests.push(m.method);
              if (m.method === "initialize") emit({ id: m.id, result: { userAgent: "fake" } });
              else if (m.method === "thread/start") emit({ id: m.id, result: { thread: { id: "t" + ++threads, base: m.params.baseInstructions, model: m.params.model } } });
              else if (m.method === "thread/unsubscribe") { log.unsubscribed.push(m.params.threadId); emit({ id: m.id, result: {} }); }
              else if (m.method === "turn/interrupt") { log.interrupted.push(m.params.threadId); emit({ id: m.id, result: {} }); }
              else if (m.method === "turn/start") {
                const tid = m.params.threadId, text = m.params.input.filter((i) => i.type === "text").map((i) => i.text).join("");
                emit({ id: m.id, result: { turn: { id: "turn-" + tid, status: "inProgress" } } });
                log.turns.push(home);
                emit({ method: "turn/started", params: { threadId: tid, turn: { id: "turn-" + tid } } });
                emit({ method: "item/started", params: { threadId: tid, item: { type: "userMessage", id: "u1" } } });
                if (text === "HANG" || hangHomes.includes(home)) continue;
                setTimeout(() => {
                  if (failTurn) {
                    emit({ method: "error", params: { threadId: tid, turnId: "x", willRetry: false, error: { message: failTurn } } });
                    emit({ method: "turn/completed", params: { threadId: tid, turn: { id: "x", status: "failed", items: [], error: { message: failTurn } } } });
                    return;
                  }
                  const full = reply(text, m.params);
                  for (let k = 0; k < full.length; k += 3) emit({ method: "item/agentMessage/delta", params: { threadId: tid, turnId: "x", itemId: "msg1", delta: full.slice(k, k + 3) } });
                  if (stall) return; // writes part of the answer, then never finishes
                  emit({ method: "item/completed", params: { threadId: tid, item: { type: "agentMessage", id: "msg1", text: full } } });
                  emit({ method: "turn/completed", params: { threadId: tid, turn: { id: "x", status: "completed", items: [] } } });
                }, 5);
              } else emit({ id: m.id, error: { code: -32601, message: "unknown " + m.method } });
            }
          },
        },
      };
      return proc;
    },
  };
  return { Subprocess, log };
}
