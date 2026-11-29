#!/usr/bin/env node
// Verso release tool. Node >= 22 and git; Python 3 for the Python tests (skipped when missing).
//
//   node scripts/release.mjs test                  run every test (Node + Python)
//   node scripts/release.mjs check                 tests, and whether the latest .xpi was built from these sources
//   node scripts/release.mjs x.y.z [options]       release x.y.z
//   node scripts/release.mjs verify-online [x.y.z] check that GitHub and jsDelivr serve the release
//
// Release options:
//   -m, --message "summary"   commit subject after "x.y.z: " (default: the first changelog bullet)
//   --trailer "Key: value"    extra commit trailer (repeatable), e.g. Co-Authored-By
//   --push                    push main and the tag, purge jsDelivr, then wait until both update sources list it
//   --dry-run                 do everything except commit, then put all files back
//
// Before releasing: write the changelog entry in README.md ("**x.y.z**" followed by "- …" lines).
// The release bumps manifest.json, the README badge and download link, builds verso-x.y.z.xpi
// (reproducible: same sources → same hash), appends it to update.json, runs the tests, commits and tags.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, ADDON_ID, REPO, xpiName, updateLink, buildXpi, xpiFiles, xpiDrift, sha256 } from "./lib.mjs";

const rel = (...p) => path.join(ROOT, ...p);
const readJSON = (f) => JSON.parse(fs.readFileSync(rel(f), "utf8"));
const writeJSON = (f, d) => fs.writeFileSync(rel(f), JSON.stringify(d, null, 2)); // the files have no final newline
const say = (...a) => console.log(...a);
const fail = (msg) => { console.error("\n✗ " + msg); process.exit(1); };

function run(cmd, args, { quiet = false, allowFail = false } = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: quiet ? "pipe" : "inherit" });
  if (r.error && r.error.code === "ENOENT") { if (allowFail) return null; fail(cmd + " not found"); }
  if (r.status !== 0 && !allowFail) fail(cmd + " " + args.join(" ") + " failed" + (quiet ? ":\n" + (r.stderr || r.stdout) : ""));
  return r;
}
const git = (...args) => run("git", args, { quiet: true }).stdout.trim();

function cmpVersion(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  return 0;
}

// ------------------------------------------------------------------ tests
function python() {
  for (const p of process.platform === "win32" ? ["py", "python"] : ["python3", "python"]) {
    const r = spawnSync(p, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return p;
  }
  return null;
}
function runTests({ brief = false } = {}) {
  run(process.execPath, [rel("scripts", "build.mjs")], { quiet: true });
  say("▸ Node tests");
  run(process.execPath, ["--test", ...(brief ? ["--test-reporter=dot"] : []), "tests/*.test.mjs"]);
  const py = python();
  if (!py) { say("! Python not found: Python tests skipped"); return; }
  say("▸ Python tests");
  run(py, ["-m", "unittest", "discover", "-s", "tests"]);
}

function check() {
  runTests();
  const v = readJSON("manifest.json").version;
  const drift = xpiDrift(rel(xpiName(v)));
  if (drift.length) say(`\n! The sources changed since ${xpiName(v)} was built (${drift.join(", ")}). Release a new version to ship them.`);
  else say(`\n✓ ${xpiName(v)} matches the sources`);
}

// ---------------------------------------------------------------- release
function changelog(readme, v) {
  const m = readme.match(new RegExp(`\\n\\*\\*${v.replace(/\./g, "\\.")}\\*\\*\\n((?:- .*\\n?(?:  .*\\n?)*)+)`));
  return m ? m[1].trim().split(/\n(?=- )/).map((s) => s.replace(/^- /, "").replace(/\s*\n\s*/g, (m, i, all) => (/[　-鿿＀-￯]/.test(all[i - 1]) ? "" : " ")).replace(/[；;。]$/, "")) : null;
}

function parseArgs(argv) {
  const o = { trailers: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-m" || a === "--message") o.message = argv[++i];
    else if (a === "--trailer") o.trailers.push(argv[++i]);
    else if (a === "--push") o.push = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (!o.version) o.version = a;
    else fail("unknown option " + a);
  }
  return o;
}

function release(o) {
  const v = o.version;
  if (!/^\d+\.\d+\.\d+$/.test(v)) fail(`version must look like 1.2.3, got "${v}"`);
  const manifest = readJSON("manifest.json"), old = manifest.version;
  if (cmpVersion(v, old) <= 0) fail(`${v} is not newer than the current ${old}`);
  if (fs.existsSync(rel(xpiName(v)))) fail(xpiName(v) + " already exists");

  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "main") fail(`releases are made from main (now on ${branch})`);
  if (git("tag", "-l", "v" + v)) fail(`tag v${v} already exists`);
  if (o.push) {
    say("▸ git fetch");
    run("git", ["fetch", "--quiet", "origin", "main"]);
    if (git("rev-list", "--count", "HEAD..origin/main") !== "0") fail("origin/main has commits this checkout lacks: pull first");
  }
  const untracked = new Set(git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean));
  const loose = xpiFiles().filter((f) => untracked.has(f));
  if (loose.length) fail("these files would ship in the .xpi but are not in git — git add them first:\n  " + loose.join("\n  "));

  const readme = fs.readFileSync(rel("README.md"), "utf8");
  const notes = changelog(readme, v);
  if (!notes) fail(`README.md has no changelog entry for ${v}. Add one under "## 更新日志":\n\n**${v}**\n- …\n`);
  const subject = v + ": " + (o.message || notes[0]).replace(/\s+/g, " ").slice(0, 100);

  say(`▸ Tests before the release (${old} → ${v})`);
  runTests({ brief: true });

  const backup = Object.fromEntries(["manifest.json", "README.md", "update.json"].map((f) => [f, fs.readFileSync(rel(f), "utf8")]));
  const restore = () => {
    for (const [f, s] of Object.entries(backup)) fs.writeFileSync(rel(f), s);
    try { fs.unlinkSync(rel(xpiName(v))); } catch (e) {}
  };
  try {
    manifest.version = v;
    writeJSON("manifest.json", manifest);
    const badge = `badge/version-${old}-`;
    if (!readme.includes(badge)) throw new Error("README.md has no version badge for " + old);
    fs.writeFileSync(rel("README.md"), readme.split(badge).join(`badge/version-${v}-`).split(xpiName(old)).join(xpiName(v)));

    const hash = buildXpi(rel(xpiName(v)));
    const upd = readJSON("update.json");
    upd.addons[ADDON_ID].updates.push({
      version: v, update_link: updateLink(v), update_hash: "sha256:" + hash,
      applications: { zotero: { strict_min_version: manifest.applications.zotero.strict_min_version } },
    });
    writeJSON("update.json", upd);
    say(`▸ Built ${xpiName(v)}  sha256 ${hash.slice(0, 12)}…  (${(fs.statSync(rel(xpiName(v))).size / 1024).toFixed(0)} KB)`);

    say("▸ Tests after the version bump");
    runTests({ brief: true });
  } catch (e) {
    restore();
    fail("release stopped, files put back: " + (e.message || e));
  }

  const message = [subject, "", ...notes.map((n) => "- " + n), ...(o.trailers.length ? ["", ...o.trailers] : [])].join("\n") + "\n";
  if (o.dryRun) {
    say("\n--- dry run: commit message ---\n" + message + "--- files ---");
    say(git("status", "--short"));
    restore();
    say("\n✓ Dry run passed; all files put back.");
    return;
  }

  git("add", "-u");
  git("add", xpiName(v), "update.json");
  const msgFile = rel(".git", "VERSO_RELEASE_MSG");
  fs.writeFileSync(msgFile, message);
  run("git", ["commit", "--quiet", "-F", msgFile]);
  fs.unlinkSync(msgFile);
  run("git", ["tag", "-a", "v" + v, "-m", "Verso " + v]);
  say(`\n✓ Committed and tagged v${v}: ${subject}`);
  const left = git("status", "--short");
  if (left) say("! Not committed (untracked):\n" + left);

  if (!o.push) { say(`\nTo publish: git push origin main v${v} && node scripts/release.mjs verify-online ${v}`); return; }
  say("▸ git push");
  run("git", ["push", "--quiet", "origin", "main", "v" + v]);
  return verifyOnline(v);
}

// ------------------------------------------------------------ after a push
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function listed(url) {
  try {
    const r = await fetch(url + "?t=" + Date.now(), { headers: { "Cache-Control": "no-cache" } });
    if (!r.ok) return "HTTP " + r.status;
    const ups = (await r.json()).addons[ADDON_ID].updates;
    return ups.map((u) => u.version).sort(cmpVersion).at(-1);
  } catch (e) { return String(e.message || e).slice(0, 60); }
}
async function verifyOnline(v = readJSON("manifest.json").version) {
  const sources = {
    GitHub: `https://raw.githubusercontent.com/${REPO}/main/update.json`,
    jsDelivr: `https://cdn.jsdelivr.net/gh/${REPO}@main/update.json`,
  };
  // jsDelivr throttles repeated purges of one file: purge again only once its "throttlingReset" has passed
  let nextPurge = 0;
  const purge = async () => {
    if (Date.now() < nextPurge) return;
    try {
      const r = await (await fetch(`https://purge.jsdelivr.net/gh/${REPO}@main/update.json`)).json();
      const info = Object.values((r && r.paths) || {})[0] || {};
      nextPurge = Date.now() + (info.throttled ? (Number(info.throttlingReset) || 60) + 2 : 90) * 1000;
      if (info.throttled) say(`  jsDelivr purge throttled, next try in ${Math.round((nextPurge - Date.now()) / 1000)} s`);
    } catch (e) { nextPurge = Date.now() + 60000; }
  };
  say(`▸ Waiting for the update sources to list ${v} (GitHub required, jsDelivr best effort; up to 6 minutes)`);
  const t0 = Date.now();
  let seen = {};
  for (let round = 0; Date.now() - t0 < 6 * 60 * 1000; round++) {
    if (seen.jsDelivr !== v) await purge();
    seen = Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([k, u]) => [k, await listed(u)])));
    say(`  ${Math.round((Date.now() - t0) / 1000)}s  ` + Object.entries(seen).map(([k, s]) => k + " " + s).join(" · "));
    if (Object.values(seen).every((s) => s === v)) break;
    await sleep(15000);
  }
  if (seen.GitHub !== v) fail("GitHub does not list " + v + " yet; run verify-online again later");

  const r = await fetch(updateLink(v) + "?t=" + Date.now());
  if (!r.ok) fail(`${updateLink(v)} → HTTP ${r.status}`);
  const tmp = rel(".git", "verso-download.xpi");
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  const got = sha256(tmp);
  fs.unlinkSync(tmp);
  const want = readJSON("update.json").addons[ADDON_ID].updates.find((u) => u.version === v).update_hash.replace("sha256:", "");
  if (got !== want) fail(`downloaded ${xpiName(v)} has sha256 ${got}, update.json says ${want}`);
  say(`\n✓ ${v} is live: GitHub lists it and the downloaded .xpi matches its hash.`);
  if (seen.jsDelivr !== v) say(`! jsDelivr (the fallback mirror) still serves ${seen.jsDelivr}: its branch cache can take up to 12 hours. Users who reach GitHub update now; the rest a little later.`);
  say("  Users get it from Zotero → 设置 → Verso → 检查更新 (or the daily check).");
}

// ------------------------------------------------------------------- main
const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === "-h" || cmd === "--help") {
  const src = fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1);
  say(src.slice(0, src.findIndex((l) => !l.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
} else if (cmd === "test") runTests();
else if (cmd === "check") check();
else if (cmd === "verify-online") await verifyOnline(rest[0]);
else await release(parseArgs([cmd, ...rest]));
