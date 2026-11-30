// Unit tests for the pure parts of content/clitrans.js. Run: npm test (or node --test tests/)
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { load, plain, read, fakeLogins, fakeCodex } from "./helpers/load.mjs";

const { t } = load();

describe("glossary", () => {
  test("parses the separators users type", () => {
    const g = plain(t.parseGlossary([
      "# comment", "", "trade credit = 商业信用", "working capital → 营运资本", "bullwhip -> 牛鞭效应",
      "inventory\t库存", "retailer, 零售商", "supplier，供应商", "trade credit, bank credit = 贸易与银行信贷", "broken =",
    ].join("\n")));
    assert.deepEqual(g, [
      ["trade credit", "商业信用"], ["working capital", "营运资本"], ["bullwhip", "牛鞭效应"], ["inventory", "库存"],
      ["retailer", "零售商"], ["supplier", "供应商"], ["trade credit, bank credit", "贸易与银行信贷"],
    ]);
  });
  test("keeps only the entries the text uses, case-insensitively", () => {
    const g = t.parseGlossary("Trade Credit = 商业信用\nfactoring = 保理");
    assert.deepEqual(plain(t.glossaryForText(g, "On trade credit terms")), [["Trade Credit", "商业信用"]]);
  });
  test("CSV export quotes commas and quotes", () => {
    assert.equal(t.glossaryToCSV([['a, "b"', "乙"]], "zh"), 'source,target,tgt_lng\n"a, ""b""",乙,zh\n');
  });
});

describe("text helpers", () => {
  test("cleanSelection joins hyphenated and wrapped lines", () => {
    assert.equal(t.cleanSelection("suppl-\ny chain\n  finance   works"), "supply chain finance works");
  });
  test("chunkText splits at sentence ends and loses nothing", () => {
    const text = Array.from({ length: 80 }, (_, i) => "Sentence number " + i + " is here.").join(" ");
    const parts = t.chunkText(text, 200);
    assert.ok(parts.length > 5);
    assert.equal(parts.join(""), text);
    for (const p of parts) assert.ok(p.length <= 201, p.length);
  });
  test("Google response", () => {
    assert.equal(t.parseGoogleResponse([[["你好", "hello"], ["世界", "world"]]]), "你好世界");
    assert.throws(() => t.parseGoogleResponse({ error: 1 }), /Google/);
  });
  test("headerValue reads plain objects and Headers-like objects", () => {
    assert.equal(t.headerValue({ authorization: "Bearer x" }, "Authorization"), "Bearer x");
    assert.equal(t.headerValue(new Map([["Authorization", "y"]]), "Authorization"), "y");
    assert.equal(t.headerValue(null, "x"), "");
  });
  test("note HTML escapes the PDF text", () => {
    const h = t.noteBlockHTML({ source: "<script>a&b</script>", translation: "一\n二", engineLabel: "Google", pageLabel: "3" });
    assert.ok(!h.includes("<script>"));
    assert.match(h, /&lt;script&gt;a&amp;b/);
    assert.match(h, /一<br\/>二/);
    assert.match(h, /Google · p\. 3/);
  });
});

describe("engine responses", () => {
  test("DeepSeek request body", () => {
    const b = plain(t.buildDeepSeekBody("deepseek-flash", "sys", "hi", ["QUJD"]));
    assert.equal(b.model, "deepseek-flash");
    assert.deepEqual(b.thinking, { type: "disabled" });
    assert.equal(b.stream, false);
    assert.deepEqual(b.messages[0], { role: "system", content: "sys" });
    assert.equal(b.messages[1].content[1].image_url.url, "data:image/png;base64,QUJD");
    assert.equal(plain(t.buildDeepSeekBody("m", "", "hi", [])).messages[0].content, "hi");
  });
  test("DeepSeek response and errors", () => {
    assert.equal(t.parseDeepSeekResponse('{"choices":[{"message":{"content":"  译文 "}}]}'), "译文");
    assert.throws(() => t.parseDeepSeekResponse({ choices: [{ message: { content: "" }, finish_reason: "length" }] }), /length/);
    assert.match(t.deepseekErrorText(402), /余额不足/);
    assert.match(t.deepseekErrorText(401, "bad key"), /API Key 无效.*bad key/);
    assert.match(t.deepseekErrorText(0, "boom"), /DeepSeek 调用失败：boom/);
  });
  test("Gemini response", () => {
    assert.equal(t.parseGeminiResponse({ candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }), "ab");
    assert.throws(() => t.parseGeminiResponse({ promptFeedback: { blockReason: "SAFETY" } }), /SAFETY/);
  });
  test("batch JSON, even inside a code fence", () => {
    assert.deepEqual(plain(t.parseBatchResult('```json\n{"1":"一","2":"二","3":4}\n```')), { 1: "一", 2: "二" });
    assert.throws(() => t.parseBatchResult("sorry"), /JSON/);
  });
  test("vision result blocks", () => {
    assert.deepEqual(plain(t.parseVisionResult("@@@ 1\n第一段\n@@@ 2\n\n@@@ 3\n第三段\n")), { 1: "第一段", 3: "第三段" });
  });
  test("chat requests pick an engine from the model name", () => {
    assert.equal(t.pickEngineFromModel("claude-haiku"), "claude");
    assert.equal(t.pickEngineFromModel("gpt-6-luna"), "codex");
    assert.equal(t.pickEngineFromModel("deepseek-flash"), "deepseek");
    assert.equal(t.pickEngineFromModel("gemini-3.5-flash"), "gemini");
    assert.equal(t.pickEngineFromModel("llama"), null);
    assert.deepEqual(plain(t.splitMessages([
      { role: "system", content: "S" }, { role: "user", content: [{ type: "text", text: "U" }] }, { role: "assistant", content: "A" },
    ])), { system: "S", user: "U\n\n[assistant]\nA" });
  });
});

describe("CLI arguments", () => {
  test("Codex runs read-only and reads the prompt from stdin", () => {
    const a = plain(t.buildCodexArgs("/tmp/out.txt", "/tmp", new Set(), "/tmp/ins.md", null, ["/tmp/p.png"]));
    assert.deepEqual(a.slice(0, 3), ["exec", "-i", "/tmp/p.png"]);
    assert.equal(a[a.indexOf("--sandbox") + 1], "read-only");
    assert.equal(a.at(-1), "-");
    assert.ok(a.includes("--ephemeral"));
    assert.ok(!plain(t.buildCodexArgs("o", "w", new Set(["--ephemeral"]), null, null, [])).includes("--ephemeral"));
  });
  test("Claude runs without tools", () => {
    const a = plain(t.buildClaudeArgs("sys", new Set()));
    assert.equal(a[a.indexOf("--tools") + 1], "");
    assert.equal(a[a.indexOf("--system-prompt") + 1], "sys");
  });
  test("cmd.exe metacharacters are refused (BatBadBut)", () => {
    assert.equal(t.cmdUnsafeArg(["-p", "plain text, with: punctuation (ok)"]), null);
    for (const bad of ["a & calc", "a | b", "x > y", "50% off", "^", "hi!", "line\nbreak", 'say "x" & y'])
      assert.equal(t.cmdUnsafeArg(["ok", bad]), bad);
    assert.equal(t.cmdUnsafeArg(undefined), null);
  });
});

describe("Windows output decoding", () => {
  const gbk = Uint8Array.from(Buffer.from("cfb5cdb3d5d2b2bbb5bdd6b8b6a8b5c4c2b7beb6", "hex")); // 系统找不到指定的路径
  test("UTF-8 first", () => assert.equal(t.decodeOutput(new TextEncoder().encode("错误 error"), true), "错误 error"));
  test("GBK console output on Windows", () => assert.equal(t.decodeOutput(gbk, true), "系统找不到指定的路径"));
  test("empty", () => assert.equal(t.decodeOutput(new Uint8Array(0), true), ""));
});

describe("proxy", () => {
  test("system proxy → CLI environment (macOS)", () => {
    const e = plain(t.proxyEnvFromInfo({ type: "http", host: "127.0.0.1", port: 7897 }, false));
    assert.equal(e.HTTPS_PROXY, "http://127.0.0.1:7897");
    assert.equal(e.https_proxy, "http://127.0.0.1:7897");
    assert.equal(e.no_proxy, "localhost,127.0.0.1,::1");
  });
  test("Windows sets each variable once (names are case-insensitive there)", () => {
    const e = plain(t.proxyEnvFromInfo({ type: "socks", host: "::1", port: 1080 }, true));
    assert.equal(e.ALL_PROXY, "socks5h://[::1]:1080");
    assert.ok(!("https_proxy" in e) && !("no_proxy" in e));
    assert.equal(e.NO_PROXY, "localhost,127.0.0.1,::1");
  });
  test("no proxy", () => {
    assert.deepEqual(plain(t.proxyEnvFromInfo({ type: "direct", host: "", port: 0 }, false)), {});
    assert.deepEqual(plain(t.proxyEnvFromInfo(null, false)), {});
  });
  test("recognises dead-proxy errors", () => {
    for (const s of ["error: tunnel error: unsuccessful", "由于目标计算机积极拒绝，无法连接。 (os error 10061)",
      "httpx.ConnectError: [Errno 61] Connection refused", "ProxyError('Cannot connect to proxy.')"])
      assert.ok(t.isProxyFailure(s), s);
    assert.ok(!t.isProxyFailure("model not found"));
    assert.match(t.friendlyError("tunnel error"), /^代理连接失败/);
  });
});

describe("whole-document segment guards", () => {
  test("placeholders survive translation", () => {
    assert.equal(t.normalizePlaceholders("｛V1｝ and <style id=“2”>x</ style >"), "{v1} and <style id='2'>x</style>");
    assert.ok(t.placeholdersIntact("a {v1} b {v2}", "乙 {v2} 甲 {v1}"));
    assert.ok(!t.placeholdersIntact("a {v1} b {v2}", "甲 {v1}"));
  });
  test("references, fragments, formulas and garbled text are left as printed", () => {
    const ref = "Smith, J. (2019). Trade credit and supply chains. Management Science 65(3), 1234–1250.";
    assert.ok(t.isReferenceLike(ref));
    assert.ok(!t.isReferenceLike("We study how trade credit affects inventory decisions in a two-echelon supply chain."));
    assert.ok(t.isFragment("ycara") && t.isFragment("(C.1)") && t.isFragment("{v1}S"));
    assert.ok(!t.isFragment("This sentence is long enough to be real text."));
    assert.ok(t.isFormulaDense("{v1} = {v2} + {v3} {v4} {v5} {v6} and"));
    assert.equal(t.segmentGuard("The value \uFFFD is bounded by the constraint above."), "garbled");
    assert.equal(t.segmentGuard(ref), "refs");
    assert.equal(t.segmentGuard("We study how trade credit affects inventory decisions."), null);
    assert.equal(load({ prefs: { skipReferences: false } }).t.segmentGuard(ref), null);
  });
});

describe("math", () => {
  const kinds = (s) => plain(t.splitMath(s)).map((x) => x.t + ":" + x.v);
  test("inline and display math", () => {
    assert.deepEqual(kinds("so $2a$ and $$x^2$$"), ["text:so ", "math:2a", "text: and ", "dmath:x^2"]);
    assert.deepEqual(kinds("\\(a\\) then \\[b\\]"), ["math:a", "text: then ", "dmath:b"]);
  });
  test("money stays text", () => {
    assert.deepEqual(kinds("costs $5 and $10"), ["text:costs $5 and $10"]);
    assert.deepEqual(kinds("$5$10"), ["text:$5$10"]);
  });
  test("looksMathy", () => {
    assert.ok(t.looksMathy("where π = p − c ≥ 0 and q ∈ Q"));
    assert.ok(!t.looksMathy("We thank the editor and two anonymous referees for their comments."));
  });
  test("bundled KaTeX renders MathML", () => {
    const ctx = vm.createContext({});
    vm.runInContext(read("content/lib/katex.min.js"), ctx);
    const html = ctx.katex.renderToString("\\frac{a}{b}^2", { output: "mathml", throwOnError: false });
    assert.match(html, /<math/);
    assert.ok(!html.includes("katex-error"));
  });
});

describe("Q&A prompt", () => {
  test("includes the context and only the last 6 turns", () => {
    const history = Array.from({ length: 9 }, (_, i) => ({ q: "q" + i, a: "a" + i }));
    const p = t.buildQAPrompt({ title: "T", paragraph: "P", translation: "译", history, question: "  why?  " });
    assert.match(p, /Paper title: T/);
    assert.match(p, /"""\nP\n"""/);
    assert.ok(!p.includes("Q: q2") && p.includes("Q: q3") && p.includes("Q: q8"));
    assert.ok(p.endsWith("Reader's question: why?"));
  });
});

describe("translation memo", () => {
  test("key changes with model, target language and glossary", () => {
    const a = load({ prefs: { codexModel: "gpt-a" } }).t, b = load({ prefs: { codexModel: "gpt-b" } }).t;
    assert.equal(a.memoKey("t", "codex", "x"), a.memoKey("t", "codex", "x"));
    assert.notEqual(a.memoKey("t", "codex", "x"), b.memoKey("t", "codex", "x"));
    assert.notEqual(a.memoKey("t", "codex", "x"), a.memoKey("v", "codex", "x"));
    assert.notEqual(load({ prefs: { glossary: "a=b" } }).t.memoKey("t", "google", "x"), load().t.memoKey("t", "google", "x"));
    assert.notEqual(load({ prefs: { targetLang: "ja" } }).t.memoKey("t", "google", "x"), load().t.memoKey("t", "google", "x"));
  });
});

describe("updates", () => {
  test("cmpVersion", () => {
    assert.equal(t.cmpVersion("0.7.10", "0.7.9"), 1);
    assert.equal(t.cmpVersion("0.9.5", "0.10.0"), -1);
    assert.equal(t.cmpVersion("1.0", "1.0.0"), 0);
  });
  test("latestUpdate", () => {
    assert.equal(t.latestUpdate([{ version: "0.7.9" }, { version: "0.7.10" }, {}, null]).version, "0.7.10");
    assert.equal(t.latestUpdate([]), null);
    assert.equal(t.latestUpdate(undefined), null);
  });
  test("progress text", () => {
    assert.equal(t.fmtDuration(65000), "1分05秒");
    assert.equal(t.fmtDuration(9000), "9秒");
    assert.equal(t.formatProgress({ pct: 50, elapsedMs: 60000 }), "50% · 已用 1分00秒 · 约剩 1分00秒");
  });
  test("translation attachments", () => {
    assert.ok(t.isTranslationTitle("双语对照（左右） · Google", "x.pdf"));
    assert.ok(t.isTranslationTitle("", "paper.dual.pdf"));
    assert.ok(!t.isTranslationTitle("Paper", "paper.pdf"));
    assert.equal(t.engineFromTitle("双语对照（左右） · Google"), "Google");
  });
});

describe("local HTTP endpoints", () => {
  const req = (data, headers = {}) => ({ method: "POST", headers, data: typeof data === "string" ? data : JSON.stringify(data) });
  test("translate bridge requires its token", async () => {
    const { t: x } = load({ prefs: { bridgeToken: "zt-secret" } });
    assert.equal((await x.handleTranslateRequest(req({ text: "hi" })))[0], 401);
    assert.equal((await x.handleTranslateRequest(req({ text: "hi" }, { Authorization: "Bearer wrong" })))[0], 401);
    assert.equal((await x.handleTranslateRequest(req({}, { Authorization: "Bearer zt-secret" })))[0], 400);
  });
  test("MCP: disabled, token, JSON-RPC", async () => {
    assert.equal((await load({ prefs: { mcpEnabled: false } }).t.handleMcpRequest(req({})))[0], 404);
    const locked = load({ prefs: { mcpEnabled: true, mcpToken: "tok" } }).t;
    assert.equal((await locked.handleMcpRequest(req({ jsonrpc: "2.0", id: 1, method: "ping" })))[0], 401);
    assert.equal((await locked.handleMcpRequest(req({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: "Bearer tok" })))[0], 200);

    const x = load({ prefs: { mcpEnabled: true, mcpToken: "" }, version: "9.9.9" }).t;
    const call = async (body) => { const [code, , text] = await x.handleMcpRequest(req(body)); return [code, text ? JSON.parse(text) : null]; };
    const [c1, init] = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(c1, 200);
    assert.equal(init.result.serverInfo.version, "9.9.9");
    const [, list] = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.ok(list.result.tools.length >= 3);
    for (const tool of list.result.tools) assert.ok(tool.name && tool.inputSchema, tool.name);
    const [, nf] = await call({ jsonrpc: "2.0", id: 3, method: "nope" });
    assert.equal(nf.error.code, -32601);
    assert.equal((await call({ jsonrpc: "2.0", method: "notifications/initialized" }))[0], 202);
    assert.equal((await x.handleMcpRequest(req("{not json")))[0], 400);
    const [, batch] = await call([{ jsonrpc: "2.0", id: 4, method: "ping" }, { jsonrpc: "2.0", method: "n" }]);
    assert.deepEqual(batch, [{ jsonrpc: "2.0", id: 4, result: {} }]);
  });
});

// ------------------------------------------------------------------ paragraph detection
/** Zotero-style char list from rows of text: [x0, x1, yBottom, height, text]. PDF space: y grows upward. */
function page(rows) {
  const chars = [];
  for (const [x0, x1, y, h, text] of rows) {
    const w = (x1 - x0) / text.length;
    [...text].forEach((c, i) => chars.push({ c, rect: [x0 + i * w, y, x0 + (i + 1) * w, y + h], spaceAfter: false }));
    chars[chars.length - 1].lineBreakAfter = true;
  }
  return chars;
}
const line = (s) => (s + " ").repeat(12).slice(0, 60);
function twoParagraphs(step, h = 10) {
  const rows = [];
  let y = 700;
  const add = (x0, x1, text) => { rows.push([x0, x1, y, h, text]); y -= step; };
  for (let i = 0; i < 4; i++) add(72, 540, line("first" + i));
  add(72, 300, "first end.");
  add(90, 540, line("second0"));                       // indented first line
  for (let i = 1; i < 4; i++) add(72, 540, line("second" + i));
  add(72, 260, "second end.");
  return page(rows);
}
const rowY = (i, step) => 700 - i * step + 5;

describe("paragraph detection", () => {
  for (const [name, step] of [["single-spaced", 12], ["double-spaced manuscript", 24]]) {
    test(name + ": a click selects its whole paragraph", () => {
      const chars = twoParagraphs(step);
      const p2 = t.findParagraph(chars, 300, rowY(7, step));
      assert.ok(p2.text.startsWith("second0") && p2.text.includes("second end."), p2.text);
      assert.ok(!p2.text.includes("first"));
      const p1 = t.findParagraph(chars, 200, rowY(1, step));
      assert.ok(p1.text.startsWith("first0") && p1.text.trim().endsWith("first end."), p1.text);
      assert.ok(!p1.text.includes("second"));
    });
  }
  test("a header in a larger font is not part of the paragraph", () => {
    const chars = page([[72, 300, 712, 14, "2. Model"], [72, 540, 696, 10, line("body0")], [72, 540, 684, 10, line("body1")], [72, 400, 672, 10, "body end."]]);
    const p = t.findParagraph(chars, 200, 690);
    assert.ok(p.text.startsWith("body0") && !p.text.includes("Model"), p.text);
  });
  test("nothing near the click", () => {
    assert.equal(t.findParagraph(twoParagraphs(12), 300, 100), null);
    assert.equal(t.findParagraph([], 1, 1), null);
  });
});

describe("API keys", () => {
  test("keys from older versions move from prefs.js to the login manager", async () => {
    const fl = fakeLogins();
    const { t: x, store } = load({ prefs: { deepseekApiKey: " sk-old ", geminiApiKey: "" }, ...fl });
    assert.deepEqual(plain(await x.migrateSecrets()), ["deepseekApiKey"]);
    assert.equal(store["clitrans.deepseekApiKey"], "");
    assert.deepEqual(fl.logins.map((l) => [l.origin, l.realm, l.password]), [["chrome://verso", "deepseekApiKey", "sk-old"]]);
    assert.equal(x.secret("deepseekApiKey"), "sk-old");
    assert.deepEqual(plain(await x.migrateSecrets()), []); // nothing left to move
  });
  test("saving replaces the stored key; an empty key removes it", async () => {
    const fl = fakeLogins();
    const { t: x } = load(fl);
    assert.equal(await x.setSecret("geminiApiKey", "k1"), "logins");
    assert.equal(await x.setSecret("geminiApiKey", "k2"), "logins");
    assert.deepEqual(fl.logins.map((l) => l.password), ["k2"]);
    await x.setSecret("geminiApiKey", "");
    assert.equal(fl.logins.length, 0);
    assert.equal(x.secret("geminiApiKey"), "");
    await assert.rejects(x.setSecret("mcpToken", "x"), /unknown key/);
  });
  test("a fresh start reads the key back from the login manager", async () => {
    const fl = fakeLogins();
    await load(fl).t.setSecret("deepseekApiKey", "sk-1");
    assert.equal(load(fl).t.secret("deepseekApiKey"), "sk-1");
  });
  test("an unusable login manager keeps the key in prefs", async () => {
    const fl = fakeLogins({ broken: true });
    const { t: x, store } = load({ prefs: { deepseekApiKey: "sk-old" }, ...fl });
    assert.deepEqual(plain(await x.migrateSecrets()), []);
    assert.equal(store["clitrans.deepseekApiKey"], "sk-old");
    assert.equal(x.secret("deepseekApiKey"), "sk-old");
  });
  test("without a login manager (tests, very old Zotero) prefs are used", () => {
    assert.equal(load({ prefs: { geminiApiKey: "g" } }).t.secret("geminiApiKey"), "g");
  });
});

describe("model lists", () => {
  test("DeepSeek /models", () => {
    assert.deepEqual(plain(t.parseModelList("deepseek", { object: "list", data: [{ id: "deepseek-flash", owned_by: "deepseek" }, { id: "" }] })),
      [{ id: "deepseek-flash", description: "deepseek" }]);
  });
  test("Gemini models.list keeps text-generation Gemini models", () => {
    const d = { models: [
      { name: "models/gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite", supportedGenerationMethods: ["generateContent", "countTokens"] },
      { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
      { name: "models/imagen-4", supportedGenerationMethods: ["predict"] },
      { name: "models/gemini-3.8-flash-tts", supportedGenerationMethods: ["generateContent"] },
    ] };
    assert.deepEqual(plain(t.parseModelList("gemini", d)), [{ id: "gemini-3.5-flash-lite", description: "Gemini 3.5 Flash-Lite" }]);
    assert.deepEqual(plain(t.parseModelList("gemini", "{}")), []);
  });
});

describe("shutdown", () => {
  test("ends child processes that are still running", async () => {
    let killed = 0, release;
    const exited = new Promise((r) => { release = r; });
    const pipe = () => ({ read: async () => { await exited; return new Uint8Array(0); } });
    const Subprocess = { call: async () => ({
      stdin: { write: async () => {}, close: async () => {} }, stdout: pipe(), stderr: pipe(),
      kill: () => { killed++; release(); }, wait: async () => { await exited; return { exitCode: -9 }; },
    }) };
    const { mod } = load({ Subprocess, globals: { IOUtils: { exists: async () => true } } });
    const running = mod._t.runWithFlagFallback("/bin/sleep", () => ["100"], [], {});
    for (let i = 0; i < 20 && !killed; i++) {
      await new Promise((r) => setTimeout(r, 5));
      if (mod.killAllProcesses()) break;
    }
    assert.equal(killed, 1);
    assert.equal((await running).exitCode, -9);
    assert.equal(mod.killAllProcesses(), 0); // nothing left
  });
});

describe("paragraphs across columns and pages", () => {
  const fill = (s, n = 40) => (s + " ").repeat(20).slice(0, n - 8).trim().padEnd(n - 8, "x");
  // two columns: x 72–300 and 320–540, rows 12 pt apart, text 10 pt high; char order is column by column
  function twoColumns({ col1End = "and the", col2Start = "retailer orders more", col2Para1End = "done.", alphaEnd = "alpha end." } = {}) {
    const rows = [];
    const col = (x0, x1, lines) => { let y = 700; for (const [text, short, indent] of lines) { rows.push([x0 + (indent ? 18 : 0), short ? x0 + 120 : x1, y, 10, text]); y -= 12; } };
    col(72, 300, [
      [fill("alpha one"), 0, 1], [fill("alpha two")], [fill("alpha three")], [alphaEnd, 1],
      [fill("beta one"), 0, 1], [fill("beta two")], [fill("beta three")], [fill("beta four") + " " + col1End],
    ]);
    col(320, 540, [
      [col2Start + " " + fill("gamma one", 30)], [fill("gamma two")], [col2Para1End, 1],
      [fill("delta one"), 0, 1], [fill("delta two")], ["delta end.", 1],
    ]);
    return page(rows);
  }
  const at = (chars, word) => { const i = chars.findIndex((c, k) => chars.slice(k, k + word.length).map((x) => x.c).join("") === word); const r = chars[i].rect; return [r[0] + 1, r[1] + 5]; };
  const clickPara = (chars, word) => t.findParagraph(chars, ...at(chars, word));

  test("bottom of column 1 continues at the top of column 2", () => {
    const chars = twoColumns();
    const p = clickPara(chars, "beta two");
    const c = t.paragraphContinuation(chars, p, {});
    assert.equal(c.after.where, "column");
    assert.ok(cleanText(c.after.para.text).startsWith("retailer orders more"));
    assert.equal(c.before, null);
  });
  test("top of column 2 is joined to the end of column 1", () => {
    const chars = twoColumns();
    const c = t.paragraphContinuation(chars, clickPara(chars, "gamma two"), {});
    assert.equal(c.before.where, "column");
    assert.ok(cleanText(c.before.para.text).startsWith("beta one"));
    assert.equal(c.after, null); // ends with "done."
  });
  test("no join when the paragraph ends with a full stop or the next one starts a sentence", () => {
    let chars = twoColumns({ col1End: "and the end." });
    assert.equal(t.paragraphContinuation(chars, clickPara(chars, "beta two"), {}).after, null);
    chars = twoColumns({ col1End: "and more", col2Start: "The retailer orders" });
    assert.equal(t.paragraphContinuation(chars, clickPara(chars, "beta two"), {}).after, null);
    // a sentence stopping on "the" or a comma goes on even into a capital ("Desai et al. 2010, ⟶ Arya and …")
    chars = twoColumns({ col1End: "studies by", col2Start: "Arya and Mittendorf" });
    assert.equal(t.paragraphContinuation(chars, clickPara(chars, "beta two"), {}).after.where, "column");
  });
  test("a paragraph ending in the middle of a column is left alone", () => {
    const chars = twoColumns({ alphaEnd: "alpha end" }); // no full stop, and the next paragraph starts in lower case
    const c = t.paragraphContinuation(chars, clickPara(chars, "alpha two"), {});
    assert.deepEqual(plain(c), { before: null, after: null });
  });
  test("continues on the next page, past its running head", () => {
    const p1 = page([[72, 540, 700, 10, line("one")], [72, 540, 688, 10, line("two")], [72, 540, 676, 10, line("three") + " we find that"]]);
    const p2 = page([[72, 400, 760, 7, "Management Science 70(3), pp. 1-20, 2024"], [72, 540, 700, 10, "inventory rises when " + line("four")],
      [72, 540, 688, 10, line("five")], [72, 200, 676, 10, "the end."]]);
    const para = t.findParagraph(p1, 300, 690);
    const c = t.paragraphContinuation(p1, para, { next: p2 });
    assert.equal(c.after.where, "page");
    assert.ok(cleanText(c.after.para.text).startsWith("inventory rises"));
    const back = t.paragraphContinuation(p2, t.findParagraph(p2, 300, 692), { prev: p1 });
    assert.equal(back.before.where, "page");
  });
  test("captions, headings and author lines never continue", () => {
    for (const end of ["Figure 3. Inventory levels in the", "2.1. Market Demand and the"]) {
      const chars = twoColumns({ col1End: "x" });
      const p = { ...plain(clickPara(chars, "beta two")) };
      p.text = end;
      assert.equal(t.paragraphContinuation(chars, p, {}).after, null, end);
    }
  });
  test("joining mends hyphenated words", () => {
    assert.equal(t.joinParagraphParts([null, "supply chain fi-", "nance works"]), "supply chain finance works");
    assert.equal(t.joinParagraphParts(["a b", "c", undefined]), "a b c");
  });
  const cleanText = (s) => t.cleanSelection(s);
});

describe("GPT through the Codex app-server", () => {
  const zotero = { File: { pathToFile: () => ({ exists: () => true }), getContentsAsync: async () => { throw new Error("no file"); } }, getTempDirectory: () => ({ path: "/tmp" }) };
  const loaded = [];
  after(() => { for (const m of loaded) m.killAllProcesses(); });
  const track = (r) => { loaded.push(r.mod); return r; };
  const codexLoad = (fake, prefs = {}) => track(load({ Subprocess: fake.Subprocess, zotero, prefs: { codexPath: "/fake/codex", cliUseSystemProxy: false, codexModel: "gpt-test", ...prefs } }));

  test("streams the answer, reuses one server, cleans up each thread", async () => {
    const fake = fakeCodex();
    const { mod, t: x } = codexLoad(fake);
    const seen = [];
    const out = await x.callCodex("SYSTEM", "hello world", null, { onDelta: (s) => seen.push(s) });
    assert.equal(out, "译文：hello world");
    assert.ok(seen.length >= 3 && seen[0].length < out.length && seen.at(-1) === out, JSON.stringify(seen));
    assert.equal(await x.callCodex("S", "again"), "译文：again");
    assert.equal(fake.log.spawns.length, 1, "one app-server for both calls");
    assert.equal(fake.log.spawns[0][0], "app-server");
    assert.ok(fake.log.spawns[0].includes("--disable") && fake.log.spawns[0].includes("hooks"));
    assert.deepEqual(fake.log.requests.filter((r) => r !== "thread/unsubscribe"), ["initialize", "thread/start", "turn/start", "thread/start", "turn/start"]);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fake.log.unsubscribed, ["t1", "t2"]);
    assert.equal(mod.killAllProcesses(), 1); // shutdown ends the server
  });
  test("a failed turn is reported with the model's message", async () => {
    const { t: x } = codexLoad(fakeCodex({ failTurn: "You've hit your usage limit." }));
    await assert.rejects(x.callCodex("S", "hi"), /Codex 调用失败：You've hit your usage limit/);
  });
  test("a feature flag the installed Codex does not know is dropped", async () => {
    const fake = fakeCodex({ unknownFlag: "worktrees" });
    const { t: x } = codexLoad(fake);
    assert.equal(await x.codexTurn("S", "hi"), "译文：hi");
    assert.equal(fake.log.spawns.length, 2);
    assert.ok(fake.log.spawns[0].includes("worktrees") && !fake.log.spawns[1].includes("worktrees"));
  });
  test("a server that cannot start is flagged so the caller can fall back to codex exec", async () => {
    const { t: x } = codexLoad(fakeCodex({ exitAtStart: true }));
    const e = await x.codexTurn("S", "hi").then(() => null, (err) => err);
    assert.ok(e && e.beforeTurn, String(e));
    assert.match(e.message, /启动失败|已退出/);
  });
  test("a turn that runs too long is interrupted", async () => {
    const fake = fakeCodex();
    const { t: x } = codexLoad(fake);
    await assert.rejects(x.codexTurn("S", "HANG", null, { timeoutMs: 30 }), /没有任何回应/);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fake.log.interrupted, ["t1"]);
  });
  // ---- several ChatGPT accounts
  const ACCOUNTS = JSON.stringify([{ id: "default", name: "默认账号", home: "" }, { id: "b", name: "team2", home: "/h/b" }, { id: "c", name: "sandbox", home: "/h/c" }]);
  test("an account that gives no answer is left for the next one, which is then used first", async () => {
    const fake = fakeCodex({ hangHomes: [""] });
    const { mod, t: x } = codexLoad(fake, { codexAccounts: ACCOUNTS, codexAccount: "auto", codexStallSec: 0.03 });
    assert.equal(await x.callCodex("S", "one"), "译文：one");
    assert.deepEqual(fake.log.turns, ["", "/h/b"]);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fake.log.interrupted, ["t1"], "the stalled turn is stopped");
    assert.equal(await x.callCodex("S", "two"), "译文：two");
    assert.deepEqual(fake.log.turns, ["", "/h/b", "/h/b"], "the account that answered goes first");
    assert.match(mod.engineLabel("codex"), /team2/);
  });
  test("when every account is silent the error says capacity, not network", async () => {
    const fake = fakeCodex({ hangHomes: ["", "/h/b", "/h/c"] });
    const { t: x } = codexLoad(fake, { codexAccounts: ACCOUNTS, codexAccount: "auto", codexStallSec: 0.02 });
    const e = await x.callCodex("S", "x", null, { timeoutMs: 60 }).then(() => null, (err) => err);
    assert.deepEqual(fake.log.turns, ["", "/h/b", "/h/c"]);
    assert.match(e.message, /满载/);
    assert.match(e.message, /所有 GPT 账号都试过了/);
    assert.ok(!/连不上|代理/.test(e.message), e.message);
  });
  test("a chosen account is used alone", async () => {
    const fake = fakeCodex({ hangHomes: [""] });
    const { t: x } = codexLoad(fake, { codexAccounts: ACCOUNTS, codexAccount: "c", codexStallSec: 0.02 });
    assert.equal(await x.callCodex("S", "y"), "译文：y");
    assert.deepEqual(fake.log.homes, ["/h/c"]);
  });
  test("one account: a silent GPT suggests adding accounts", async () => {
    const fake = fakeCodex({ hangHomes: [""] });
    const { t: x } = codexLoad(fake);
    const e = await x.callCodex("S", "x", null, { timeoutMs: 40 }).then(() => null, (err) => err);
    assert.match(e.message, /满载/);
    assert.match(e.message, /GPT 账号/);
  });
  test("account order, profiles and activity", () => {
    const { t: x } = load();
    const L = JSON.parse(ACCOUNTS);
    const ids = (o) => Array.from(o, (a) => a.id);
    assert.deepEqual(ids(x.codexOrder(L, "auto", null, new Map(), 0)), ["default", "b", "c"]);
    assert.deepEqual(ids(x.codexOrder(L, "auto", "c", new Map(), 0)), ["c", "default", "b"]);
    assert.deepEqual(ids(x.codexOrder(L, "auto", "default", new Map([["default", 50], ["b", 40]]), 10)), ["c", "b", "default"]);
    assert.deepEqual(ids(x.codexOrder(L, "auto", null, new Map([["default", 5]]), 10)), ["default", "b", "c"], "cooldown over");
    assert.deepEqual(ids(x.codexOrder(L, "b", null, new Map(), 0)), ["b"]);
    assert.deepEqual(ids(x.codexOrder(L, "gone", null, new Map(), 0)), ["default"]);
    const p = x.codexProfilesFrom(JSON.stringify({ profiles: [
      { id: "team2", name: "周淮team2", paths: { codexHome: "/u/.codex-profiles/team2/codex-home" } },
      { id: "old", name: "old", status: "deleted", paths: { codexHome: "/x" } },
      { id: "nohome", name: "n", paths: {} },
    ] }));
    assert.deepEqual(JSON.parse(JSON.stringify(p)), [{ id: "profile:team2", name: "周淮team2", home: "/u/.codex-profiles/team2/codex-home" }]);
    assert.equal(x.codexProfilesFrom("not json").length, 0);
    assert.equal(x.accountFolderName("  工作/账号:2 "), "工作账号2");
    assert.equal(x.accountFolderName("..\\.."), "");
    assert.equal(x.accountFolderName(""), "");
    assert.equal(x.codexModelActive({ method: "item/started", params: { item: { type: "userMessage" } } }), false);
    assert.equal(x.codexModelActive({ method: "turn/started", params: {} }), false);
    assert.equal(x.codexModelActive({ method: "item/started", params: { item: { type: "reasoning" } } }), true);
    assert.equal(x.codexModelActive({ method: "item/reasoning/summaryTextDelta", params: {} }), true);
    assert.equal(x.codexModelActive({ method: "item/agentMessage/delta", params: {} }), true);
  });
  test("a model that writes but does not finish in time is reported as slow, not unreachable", async () => {
    const fake = fakeCodex({ stall: true });
    const { t: x } = codexLoad(fake);
    const e = await x.callCodex("S", "a long paper", null, { timeoutMs: 60 }).then(() => null, (err) => err);
    assert.match(e.message, /没有写完（已写 \d+ 字）/);
    assert.match(e.message, /写得慢/);
    assert.ok(!/连不上/.test(e.message), e.message);
  });
  test("long tasks get at least 8 minutes; a call can set its own limit", () => {
    assert.equal(load().t.LONG_TASK_MS(), 900000);
    assert.equal(load({ prefs: { cliTimeoutSec: 1200 } }).t.LONG_TASK_MS(), 1200000);
    assert.equal(load().t.cliTimeoutMs({ timeoutMs: 5 }), 5);
    assert.equal(load({ prefs: { cliTimeoutSec: 60 } }).t.cliTimeoutMs(), 60000);
  });
  test("images go in as local image inputs", async () => {
    let params = null;
    const fake = fakeCodex({ reply: (u, p) => { params = p; return "ok"; } });
    const { t: x } = codexLoad(fake, { codexEffort: "low" });
    await x.codexTurn("S", "look", ["/tmp/a.png"]);
    assert.deepEqual(plain(params.input), [{ type: "localImage", path: "/tmp/a.png" }, { type: "text", text: "look" }]);
    assert.equal(params.effort, "low");
  });
  test("JSON-RPC lines split across reads; the server's own requests are declined", () => {
    const sent = [], notes = [];
    const rpc = t.createRpc((s) => sent.push(JSON.parse(s)), { onNotification: (m) => notes.push(m.method) });
    const got = rpc.request("ping", {});
    rpc.feed('{"id":1,"res'); rpc.feed('ult":{"ok":true}}\n{"method":"a/b","params":{}}\n{"id":"s1","method":"item/commandExecution/requestApproval","params":{}}\n');
    assert.deepEqual(notes, ["a/b"]);
    assert.deepEqual(sent.at(-1), { id: "s1", error: { code: -32601, message: "not supported by Verso" } });
    return got.then((r) => assert.deepEqual(plain(r), { ok: true }));
  });
  test("MCP server names from config.toml", () => {
    const toml = '[mcp_servers.node_repl]\ncommand = "x"\n[mcp_servers.node_repl.env]\nA = "1"\n  [mcp_servers.academic-search]\n[features]\n';
    assert.deepEqual(plain(t.codexMcpServerNames(toml)), ["node_repl", "academic-search"]);
  });
  test("lite mode switches off the user's MCP servers", async () => {
    const fake = fakeCodex();
    const z = { ...zotero, File: { ...zotero.File, getContentsAsync: async () => "[mcp_servers.node_repl]\ncommand='x'\n" } };
    const { t: x } = track(load({ Subprocess: fake.Subprocess, zotero: z, prefs: { codexPath: "/fake/codex", cliUseSystemProxy: false, codexLite: true } }));
    await x.codexTurn("S", "hi");
    assert.ok(fake.log.spawns[0].join(" ").includes("-c mcp_servers.node_repl.enabled=false"));
  });
});

describe("custom engine (OpenAI-compatible API)", () => {
  const http = (handler) => {
    const calls = [];
    return { calls, zotero: { HTTP: { request: async (method, url, opts) => { calls.push({ method, url, opts }); return handler(method, url, opts); } } } };
  };
  test("sends a chat completion to the configured address and model", async () => {
    const h = http(() => ({ response: { choices: [{ message: { content: "<think>hmm</think>\n译文" } }] } }));
    const { t: x, mod } = load({ zotero: h.zotero, prefs: { openaiBaseURL: "https://api.example.cn/v1/", openaiModel: "m-1", openaiApiKey: "sk-abcdefgh" } });
    assert.equal(await x.callOpenAI("SYS", "hello"), "译文");
    const c = h.calls[0];
    assert.equal(c.url, "https://api.example.cn/v1/chat/completions");
    assert.equal(c.opts.headers.Authorization, "Bearer sk-abcdefgh");
    const body = JSON.parse(c.opts.body);
    assert.equal(body.model, "m-1");
    assert.deepEqual(body.messages[0], { role: "system", content: "SYS" });
    assert.equal(mod.engineLabel("openai"), "自定义（m-1）");
    assert.equal(await mod.translate("hello world", "openai", { fresh: true }), "译文");
  });
  test("a local server (Ollama) needs no key; a remote one does", async () => {
    const h = http(() => ({ response: { choices: [{ message: { content: "ok" } }] } }));
    const { t: local } = load({ zotero: h.zotero, prefs: { openaiBaseURL: "http://localhost:11434/v1", openaiModel: "qwen2.5", openaiPreset: "ollama" } });
    assert.equal(await local.callOpenAI("", "hi"), "ok");
    assert.equal(h.calls[0].opts.headers.Authorization, undefined);
    const { t: remote } = load({ zotero: h.zotero, prefs: { openaiBaseURL: "https://api.moonshot.cn/v1", openaiModel: "k", openaiPreset: "kimi" } });
    await assert.rejects(remote.callOpenAI("", "hi"), /Kimi 需要 API Key/);
    const { t: none } = load({ zotero: h.zotero });
    await assert.rejects(none.callOpenAI("", "hi"), /自定义模型未配置/);
  });
  test("HTTP errors say what to do", async () => {
    const h = http(() => { const e = new Error("HTTP 401"); e.status = 401; e.xmlhttp = { response: { error: { message: "Incorrect API key" } } }; throw e; });
    const { t: x } = load({ zotero: h.zotero, prefs: { openaiBaseURL: "https://open.bigmodel.cn/api/paas/v4", openaiModel: "glm", openaiApiKey: "k1234567", openaiPreset: "glm" } });
    await assert.rejects(x.callOpenAI("", "hi"), /智谱 GLM 调用失败（401）：API Key 无效 · Incorrect API key/);
  });
  test("pure helpers", () => {
    assert.ok(t.isLocalURL("http://127.0.0.1:1234/v1") && t.isLocalURL("http://localhost:11434/v1") && !t.isLocalURL("https://api.deepseek.com"));
    assert.deepEqual(plain(t.buildChatBody("m", "", "u", ["QQ=="])).messages[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } });
    assert.throws(() => t.parseOpenAIResponse({ choices: [{ message: { content: "" }, finish_reason: "length" }] }, "X"), /X 没有返回内容（length）/);
    assert.equal(load({ prefs: { openaiName: "我的模型" } }).t.openaiLabel(), "我的模型");
    assert.equal(load({ prefs: { openaiPreset: "qwen" }, locale: "en-US" }).t.openaiLabel(), "Qwen");
  });
  test("its button only shows once configured", () => {
    assert.equal(load().mod.ENGINES.openai.label, "自定义");
    assert.ok(Object.keys(load().mod.ENGINES).includes("openai"));
  });
});

describe("diagnostics", () => {
  test("hide keys, tokens and the home folder", () => {
    const text = "path /Users/alice/Zotero key sk-1234567890abcdef zt-abcdefghij Bearer abcdefghijk AIzaSyABCDEFGH";
    const r = t.redact(text, "/Users/alice");
    assert.equal(r, "path ~/Zotero key sk-*** zt-*** Bearer *** AIza***");
  });
  test("errors passed to the log are kept (last 20), plain messages are not", () => {
    const { t: x } = load();
    x.log("just a message");
    assert.deepEqual(plain(x.recentErrors()), []);
    for (let i = 0; i < 25; i++) x.log("step", i, new Error("boom " + i));
    const errs = plain(x.recentErrors());
    assert.equal(errs.length, 20);
    assert.match(errs[0], /step 5 Error: boom 5$/);
    assert.match(errs[19], /boom 24$/);
  });
});

describe("quick summary and highlight translation", () => {
  test("Markdown from the model becomes note HTML, escaped", () => {
    const html = t.markdownToNoteHTML("## 一句话总结\n本文**证明**了 <x>。\n\n## 主要发现\n- 发现一\n- 发现 `二`\n1. 第一\n2. 第二\n## 局限 ##");
    assert.equal(html, "<h2>一句话总结</h2><p>本文<strong>证明</strong>了 &lt;x&gt;。</p><h2>主要发现</h2><ul><li>发现一</li><li>发现 <code>二</code></li></ul>" +
      "<ol><li>第一</li><li>第二</li></ol><h2>局限</h2>");
  });
  test("formulas use the note editor's math format", () => {
    assert.equal(t.markdownToNoteHTML("当 $h<1/(4+\\theta)$ 时成立\n$$D_{it}=1-p_{it}$$"),
      '<p>当 <span class="math">$h&lt;1/(4+\\theta)$</span> 时成立</p><pre class="math">$$D_{it}=1-p_{it}$$</pre>');
    assert.equal(t.markdownToNoteHTML("- 价格 $p$ 下降"), '<ul><li>价格 <span class="math">$p$</span> 下降</li></ul>');
    const qa = t.qaNoteBlockHTML({ source: "s", question: "q", answer: "- **要点** $x$", engineLabel: "GPT", pageLabel: "3" });
    assert.ok(qa.includes('<ul><li><strong>要点</strong> <span class="math">$x$</span></li></ul>'), qa);
  });
  test("long papers keep their beginning and their conclusion", () => {
    const text = "A".repeat(70000) + "CONCLUSION";
    const c = t.clipPaperText(text, 1000);
    assert.equal(c.length, 1000 + "\n\n[…]\n\n".length);
    assert.ok(c.startsWith("AAA") && c.endsWith("CONCLUSION"));
    assert.equal(t.clipPaperText("short\n\n\n\ntext"), "short\n\ntext");
  });
  test("the summary prompt asks for the fixed sections in the target language", () => {
    const p = t.summaryPrompt("English");
    for (const s of ["One-sentence summary", "Research question", "Limitations", "in English"]) assert.ok(p.includes(s), s);
  });
  test("only highlights and underlines without a comment get a translation", () => {
    const a = (type, text, comment) => ({ annotationType: type, annotationText: text, annotationComment: comment });
    assert.ok(t.annotationNeedsTranslation(a("highlight", "Inventory is costly.", "")));
    assert.ok(t.annotationNeedsTranslation(a("underline", "x y", null)));
    assert.ok(!t.annotationNeedsTranslation(a("highlight", "text", "my note")));
    assert.ok(!t.annotationNeedsTranslation(a("note", "", "")));
    assert.ok(!t.annotationNeedsTranslation(a("image", "", "")));
    assert.ok(!t.annotationNeedsTranslation(a("highlight", "  ", "")));
  });
  test("filling an annotation writes the translation unless a comment appeared meanwhile", async () => {
    const items = { 7: { annotationType: "highlight", annotationText: "hello", annotationComment: "", isEditable: () => true, saveTx: async function () { this.saved = true; } } };
    const google = async () => ({ response: [[["你好", "hello"]]] });
    const { t: x } = load({ zotero: { Items: { get: (id) => items[id] }, HTTP: { request: google } } });
    assert.equal(await x.fillAnnotation(7, "google"), true);
    assert.equal(items[7].annotationComment, "你好");
    assert.ok(items[7].saved);
    assert.equal(await x.fillAnnotation(7, "google"), false); // now it has a comment
  });
});

describe("titles, abstracts and glossary terms", () => {
  test("the translated title lives on its own line of Extra", () => {
    assert.equal(t.titleFromExtra("tex.ids: x\nVerso-Title: 供应链竞争下的战略库存\nfoo: bar"), "供应链竞争下的战略库存");
    assert.equal(t.titleFromExtra("nothing here"), "");
    assert.equal(t.extraWithTitle("tex.ids: x", "标题"), "tex.ids: x\nVerso-Title: 标题");
    assert.equal(t.extraWithTitle("a\nVerso-Title: 旧\nb", "新\n行"), "a\nb\nVerso-Title: 新 行");
    assert.equal(t.extraWithTitle("Verso-Title: 旧", ""), "");
    assert.equal(t.extraWithTitle("", "T"), "Verso-Title: T");
  });
  test("term lists from the model, deduplicated and cleaned", () => {
    const pairs = plain(t.parseTermList('```json\n[{"term":"strategic inventory","translation":"战略库存"},{"term":"Strategic Inventory","translation":"x"},{"term":"","translation":"y"},{"term":"bad = term","translation":"z"},{"source":"double marginalization","target":"双重加价"}]\n```'));
    assert.deepEqual(pairs, [["strategic inventory", "战略库存"], ["double marginalization", "双重加价"]]);
    assert.throws(() => t.parseTermList("sorry"), /术语列表/);
  });
  test("merging keeps the user's glossary and skips terms it already has", () => {
    const r = t.mergeGlossary("Strategic inventory = 策略性库存\n", [["strategic inventory", "战略库存"], ["bullwhip effect", "牛鞭效应"]], "来自《Paper》");
    assert.deepEqual(plain(r.added), [["bullwhip effect", "牛鞭效应"]]);
    assert.equal(r.text, "Strategic inventory = 策略性库存\n\n# 来自《Paper》\nbullwhip effect = 牛鞭效应\n");
    assert.deepEqual(plain(t.mergeGlossary("a = b", [["A", "c"]], "h").added), []);
  });
  test("an item's title and abstract are translated once", async () => {
    const notes = [];
    const item = {
      id: 5, libraryID: 1, fields: { title: "Inventory is costly", abstractNote: "We study strategic inventory under supply chain competition in a two-period model.", extra: "tex.key: 1" },
      isRegularItem: () => true, getField(k) { return this.fields[k] || ""; }, setField(k, v) { this.fields[k] = v; }, saveTx: async () => {}, getNotes: () => notes.map((n) => n.id),
    };
    const google = async (m, url, o) => ({ response: [[[decodeURIComponent(o.body.slice(2)).length > 30 ? "我们研究战略库存。" : "库存代价高昂", "x"]]] });
    class Note { constructor() { this.id = 100 + notes.length; } setNote(h) { this.html = h; } getNoteTitle() { return (this.html.match(/<h1>([^<]*)/) || [])[1]; } async saveTx() { notes.push(this); } }
    const { t: x } = load({ zotero: { HTTP: { request: google }, Item: Note, Items: { get: (id) => notes.find((n) => n.id === id) } } });
    assert.deepEqual(plain(await x.translateItemMetadata(item, "google")), { title: true, abstract: true });
    assert.equal(item.fields.extra, "tex.key: 1\nVerso-Title: 库存代价高昂");
    assert.match(notes[0].html, /<h1>摘要译文<\/h1><p>我们研究战略库存。<\/p>/);
    assert.deepEqual(plain(await x.translateItemMetadata(item, "google")), { title: false, abstract: false }); // already done
  });
});

describe("Claude streaming and the document queue", () => {
  const events = [
    { type: "system", subtype: "init" },
    { type: "stream_event", event: { type: "message_start" } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "当零" } } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "售商竞争" } } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: "{}" } } },
    { type: "stream_event", event: { type: "message_stop" } },
    { type: "result", subtype: "success", is_error: false, result: "当零售商竞争激烈时。" },
  ].map((e) => JSON.stringify(e) + "\n").join("");
  test("the stream parser follows text deltas across arbitrary chunks", () => {
    const seen = [];
    const p = t.claudeStreamParser((s) => seen.push(s));
    for (let i = 0; i < events.length; i += 7) p.feed(events.slice(i, i + 7));
    assert.deepEqual(seen, ["当零", "当零售商竞争"]);
    assert.equal(p.result.result, "当零售商竞争激烈时。");
  });
  test("callClaude streams through Claude Code's stream-json output", async () => {
    const spawned = [];
    const enc = new TextEncoder();
    const Subprocess = { call: async ({ arguments: args }) => {
      spawned.push(args);
      const chunks = [enc.encode(events.slice(0, 120)), enc.encode(events.slice(120))];
      return { stdin: { write: async () => {}, close: async () => {} }, stdout: { read: async () => chunks.shift() || new Uint8Array(0) },
        stderr: { read: async () => new Uint8Array(0) }, wait: async () => ({ exitCode: 0 }), kill() {} };
    } };
    const zotero = { File: { pathToFile: () => ({ exists: () => true }) }, getTempDirectory: () => ({ path: "/tmp" }) };
    const { t: x } = load({ Subprocess, zotero, prefs: { claudePath: "/fake/claude", cliUseSystemProxy: false } });
    const seen = [];
    assert.equal(await x.callClaude("SYS", "hello", { onDelta: (s) => seen.push(s) }), "当零售商竞争激烈时。");
    assert.deepEqual(seen, ["当零", "当零售商竞争"]);
    const a = spawned[0];
    assert.equal(a[a.indexOf("--output-format") + 1], "stream-json");
    assert.ok(a.includes("--include-partial-messages") && a.includes("--verbose"));
    // without a listener the plain text output is used, as before
    spawned.length = 0;
    await x.callClaude("SYS", "hello").catch(() => {});
    assert.equal(spawned[0][spawned[0].indexOf("--output-format") + 1], "text");
  });
  test("whole-document jobs wait in line, one at a time by default", async () => {
    const { t: x } = load();
    const order = [];
    const job = (n) => ({ id: n, line: { setText: (s) => order.push(n + ":" + s) } });
    await x.docSlot(job(1));                        // runs at once
    const second = x.docSlot(job(2)).then(() => order.push("2 starts"));
    const third = x.docSlot(job(3)).then(() => order.push("3 starts"));
    assert.equal(x.docQueueLength(), 2);
    assert.ok(order.includes("2:排队中 · 前面还有 1 篇") && order.includes("3:排队中 · 前面还有 2 篇"), order.join(" | "));
    x.docSlotDone();                                // 1 finished
    await second;
    assert.equal(x.docQueueLength(), 1);
    x.docSlotDone();
    await third;
    assert.ok(order.indexOf("2 starts") < order.indexOf("3 starts"));
    x.docSlotDone();
  });
});

describe("word lookup and card style", () => {
  test("single words only", () => {
    for (const w of ["inventory", "well-being", "don't", "Bullwhip"]) assert.ok(t.isSingleWord(w), w);
    for (const w of ["two words", "x", "3D", "供应链", "a".repeat(40)]) assert.ok(!t.isSingleWord(w), w);
  });
  test("dictionary entries: phonetic and up to two definitions for up to three parts of speech", () => {
    const d = [{ word: "inventory", phonetics: [{}, { text: "/ɪnˈvɛn.tə.ɹi/" }], meanings: [
      { partOfSpeech: "noun", definitions: [{ definition: "The stock on hand." }, { definition: "A list." }, { definition: "Third." }] },
      { partOfSpeech: "verb", definitions: [{ definition: "To take stock." }] }] },
      { word: "inventory", meanings: [{ partOfSpeech: "noun", definitions: [{ definition: "ignored, two already" }] }, { partOfSpeech: "adjective", definitions: [] }] }];
    assert.deepEqual(plain(t.parseDictionary(d)), { phonetic: "/ɪnˈvɛn.tə.ɹi/", meanings: [
      { pos: "noun", defs: ["The stock on hand.", "A list."] }, { pos: "verb", defs: ["To take stock."] }] });
    assert.equal(t.parseDictionary({ title: "No Definitions Found" }), null);
    assert.equal(t.parseDictionary("not json"), null);
  });
  test("a missing word or no network gives no dictionary, quietly", async () => {
    const { t: x } = load({ zotero: { HTTP: { request: async () => { const e = new Error("404"); e.status = 404; throw e; } } } });
    assert.equal(await x.lookupWord("qwzxv"), null);
  });
  test("Chinese senses by part of speech: from Google's dictionary block, or from a model's lines", () => {
    const g = [[["韧性", "resilience"]], [["noun", ["恢复力", "韧性", "弹性", "适应力", "第五个"]], ["adjective", ["有弹性的"]]]];
    assert.equal(t.parseGoogleDict(g), "n. 恢复力；韧性；弹性；适应力\nadj. 有弹性的");
    assert.equal(t.parseGoogleDict([[["韧性", "resilience"]]]), "");
    assert.deepEqual(plain(t.parseSenses("n. 恢复力；韧性\n**adj.** 有弹性的\n- v.  反弹\n就是韧性")), [
      { pos: "n.", text: "恢复力；韧性" }, { pos: "adj.", text: "有弹性的" }, { pos: "v.", text: "反弹" }, { pos: "", text: "就是韧性" }]);
    assert.match(t.wordPrompt("简体中文"), /n\. \/ v\. \/ adj\./);
  });
  test("a single word asks the model for a dictionary entry, and remembers it", async () => {
    const asked = [];
    const { t: x } = load({ prefs: { openaiBaseURL: "http://localhost:11434/v1", openaiModel: "m", openaiPreset: "ollama" }, zotero: { HTTP: { request: async (m, url, o) => {
      asked.push(JSON.parse(o.body).messages[0].content);
      return { status: 200, response: { choices: [{ message: { content: "n. 恢复力；韧性" } }] } };
    } } } });
    assert.equal(await x.translateWord("resilience", "openai"), "n. 恢复力；韧性");
    assert.equal(await x.translateWord("resilience", "openai"), "n. 恢复力；韧性");
    assert.equal(asked.length, 1);
    assert.match(asked[0], /dictionary/);
  });
  test("card text size from the setting", () => {
    assert.equal(load().t.cardFontSize(), 14.5);
    assert.equal(load({ prefs: { cardFontSize: "xl" } }).t.cardFontSize(), 18);
    assert.equal(load({ prefs: { cardFontSize: "s" } }).t.cardFontSize(), 13);
  });
});

describe("first-run guide", () => {
  test("lists every engine and whether this computer can use it", () => {
    const list = plain(load().t.detectEngines ? load().t.detectEngines() : load().mod.detectEngines());
    assert.deepEqual(list.map((e) => e.engine), ["google", "codex", "claude", "gemini", "deepseek", "openai"]);
    assert.equal(list[0].ok, true);
    assert.equal(list.find((e) => e.engine === "deepseek").ok, false);
    assert.equal(load({ prefs: { deepseekApiKey: "sk-x" } }).mod.detectEngines().find((e) => e.engine === "deepseek").ok, true);
  });
});

describe("item pane section", () => {
  test("recognises the notes Verso writes", () => {
    for (const s of ["速读：Strategic inventories", "Summary: X", "摘要译文", "划词翻译笔记"]) assert.ok(t.isVersoNoteTitle(s), s);
    for (const s of ["My notes", "速读笔记", ""]) assert.ok(!t.isVersoNoteTitle(s), s);
  });
  test("shows for papers and their PDFs, not for notes or translations", () => {
    const paper = { isRegularItem: () => true };
    const pdf = { isRegularItem: () => false, isAttachment: () => true, attachmentContentType: "application/pdf", parentItem: paper, getField: () => "Paper", attachmentFilename: "p.pdf" };
    const dual = { ...pdf, getField: () => "双语对照（左右） · GPT" };
    const note = { isRegularItem: () => false, isAttachment: () => false };
    assert.equal(t.paneItem(paper), paper);
    assert.equal(t.paneItem(pdf), paper);
    assert.equal(t.paneItem(dual), null);
    assert.equal(t.paneItem(note), null);
  });
});
