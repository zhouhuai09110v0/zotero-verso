// Shared by scripts/release.mjs and the tests. Node standard library only (Node >= 22).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ADDON_ID = "clitranslate@lisusu.local";
export const REPO = "zhouhuai09110v0/zotero-verso";
export const xpiName = (v) => `verso-${v}.xpi`;
export const updateLink = (v) => `https://raw.githubusercontent.com/${REPO}/main/${xpiName(v)}`;

export const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Files that go into the .xpi, as sorted repo-relative paths. */
export function xpiFiles(root = ROOT) {
  const out = ["manifest.json", "bootstrap.js", "prefs.js"];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel + "/" + e.name;
      if (e.name === "__pycache__" || e.name === ".DS_Store" || e.name.endsWith(".pyc")) continue;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk("content");
  walk("locale"); // Fluent files, registered by Zotero itself
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// ---------------------------------------------------------------- zip
// Fixed timestamps and order: the same sources always give the same .xpi, so its hash can be re-checked.
const DOS_TIME = 0, DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1; // 2020-01-01 00:00

/** Writes a deflated zip of `files` (repo-relative) to `out`; returns its sha256. */
export function buildXpi(out, files = xpiFiles(), root = ROOT) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const rel of files) {
    const data = fs.readFileSync(path.join(root, rel));
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const name = Buffer.from(rel, "utf8");
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(8, 8); head.writeUInt16LE(DOS_TIME, 10); head.writeUInt16LE(DOS_DATE, 12);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(comp.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26); head.writeUInt16LE(0, 28);
    locals.push(head, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(0x0314, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10); cen.writeUInt16LE(DOS_TIME, 12); cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE((0o100644 << 16) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    centrals.push(cen, name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(out, Buffer.concat([...locals, ...centrals, end]));
  return sha256(out);
}

/** { name: Buffer } for every file in a zip (stored or deflated entries). */
export function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error(file + " is not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/")) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    out[name] = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
  }
  return out;
}
export function readZipEntry(file, name) {
  const e = readZip(file)[name];
  if (!e) throw new Error(name + " not in " + file);
  return e.toString("utf8");
}

/** Repo files that differ from what the .xpi carries: [] when the .xpi was built from these sources. */
export function xpiDrift(file, root = ROOT) {
  const z = readZip(file), files = xpiFiles(root), diff = [];
  for (const f of files) if (!z[f] || !z[f].equals(fs.readFileSync(path.join(root, f)))) diff.push(f);
  for (const f of Object.keys(z)) if (!files.includes(f)) diff.push(f + " (only in .xpi)");
  return diff;
}

// ---------------------------------------------------------------- core module
// content/clitrans.js is one closure (createCLITrans) kept in pieces under src/core/, by area.
export const CORE_SRC = "src/core";
export const CORE_OUT = "content/clitrans.js";
const CORE_BANNER = "/* GENERATED by scripts/build.mjs from src/core/*.js — edit those files, then run: node scripts/build.mjs */\n";
/** The text content/clitrans.js should have. */
export function buildCore(root = ROOT) {
  const dir = path.join(root, CORE_SRC);
  const parts = fs.readdirSync(dir).filter((f) => /^\d\d-[\w-]+\.js$/.test(f)).sort();
  return CORE_BANNER + parts.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("");
}
