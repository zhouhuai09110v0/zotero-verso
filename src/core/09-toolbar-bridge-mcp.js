  // ------------------------------------------------ reader toolbar: layout button
  function buildToolbar(event) {
    const { reader, doc, append } = event;
    attachReader(reader);
    const btn = doc.createElement("button");
    btn.className = "toolbar-button clitrans-layout-button";
    btn.textContent = tr("排版");
    btn.title = tr("Verso：切换双语排版方式");
    btn.style.cssText = "width:auto;padding:0 8px;font-size:12px;white-space:nowrap;";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleLayoutMenu(doc, btn, reader);
    });
    append(btn);
  }
  function toggleLayoutMenu(doc, btn, reader) {
    const existing = doc.getElementById("clitrans-layout-menu");
    if (existing) { existing.remove(); return; }
    const menu = doc.createElement("div");
    menu.id = "clitrans-layout-menu";
    const r = btn.getBoundingClientRect();
    const view = doc.defaultView;
    menu.style.cssText =
      "position:fixed;z-index:99999;min-width:250px;padding:4px;border-radius:8px;background:Canvas;" +
      "color:CanvasText;border:1px solid rgba(128,128,128,.5);box-shadow:0 4px 16px rgba(0,0,0,.25);" +
      "font:13px/1.5 system-ui,sans-serif;top:" + (r.bottom + 4) + "px;right:" +
      Math.max(4, view.innerWidth - r.right) + "px;";
    const close = () => { menu.remove(); doc.removeEventListener("pointerdown", onOutside, true); };
    const onOutside = (e) => { if (!menu.contains(e.target) && e.target !== btn) close(); };
    const cur = docLayout();
    for (const [k, l] of Object.entries(LAYOUTS)) {
      const it = doc.createElement("div");
      it.textContent = (k === cur ? "✓ " : "　 ") + tr(l.label);
      it.style.cssText = "padding:4px 10px;border-radius:5px;cursor:pointer;";
      it.addEventListener("mouseenter", () => { it.style.background = "rgba(128,128,128,.2)"; });
      it.addEventListener("mouseleave", () => { it.style.background = ""; });
      it.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
        setPref("docLayout", k);
        const win = Zotero.getMainWindow();
        try {
          await relayoutDocument(Zotero.Items.get(reader.itemID), win, k);
        } catch (err) {
          LOG(err);
          Zotero.alert(win, "Verso", String((err && err.message) || err));
        }
      });
      menu.append(it);
    }
    const hint = doc.createElement("div");
    hint.textContent = tr("选中后为这篇文献生成该排版并打开。已经翻译过的段落直接复用，不会重复消耗额度；没翻译过的会用上次的引擎翻译。");
    hint.style.cssText = "padding:4px 10px;font-size:11px;opacity:.65;max-width:260px;";
    menu.append(hint);
    doc.body.append(menu);
    doc.addEventListener("pointerdown", onOutside, true);
  }

  // ------------------------------------------- local OpenAI-compatible bridge
  function headerValue(headers, name) {
    if (!headers) return "";
    if (typeof headers.get === "function") return headers.get(name) || "";
    const k = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
    return k ? String(headers[k]) : "";
  }
  function contentToText(c) {
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map((p) => (p && (p.text || (typeof p === "string" ? p : ""))) || "").join("");
    return "";
  }
  function splitMessages(messages) {
    const sys = [], conv = [];
    for (const m of messages || []) {
      const t = contentToText(m.content);
      if (!t) continue;
      if (m.role === "system" || m.role === "developer") sys.push(t);
      else conv.push(m.role === "assistant" ? "[assistant]\n" + t : t);
    }
    return { system: sys.join("\n\n"), user: conv.join("\n\n") };
  }
  function pickEngineFromModel(model) {
    const m = String(model || "").toLowerCase();
    if (m.includes("claude")) return "claude";
    if (m.includes("gemini")) return "gemini";
    if (m.includes("deepseek")) return "deepseek";
    if (m === "openai" || m === "custom") return "openai";
    if (m.includes("codex") || m.includes("gpt")) return "codex";
    return null;
  }
  function chatCompletion(model, content) {
    return {
      id: "chatcmpl-" + uid(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    };
  }
  async function handleChatRequest(req) {
    const token = pref("bridgeToken");
    const auth = headerValue(req.headers, "Authorization");
    if (!token || auth !== "Bearer " + token) {
      return [401, "application/json", JSON.stringify({ error: { message: "invalid api key" } })];
    }
    let body = req.data;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
    if (!body || !Array.isArray(body.messages)) {
      return [400, "application/json", JSON.stringify({ error: { message: "messages required" } })];
    }
    const engine = pickEngineFromModel(body.model);
    if (!engine) return [400, "application/json", JSON.stringify({ error: { message: "model must be codex, claude, gemini or deepseek" } })];
    const { system, user } = splitMessages(body.messages);
    try {
      const text = await callLLM(engine, system, user);
      return [200, "application/json", JSON.stringify(chatCompletion(body.model, text))];
    } catch (e) {
      return [500, "application/json", JSON.stringify({ error: { message: String(e && e.message || e) } })];
    }
  }

  // ------------------------------------------------------------ MCP server
  const MCP_TOOLS = [
    {
      name: "search_library",
      description: "Search the user's Zotero library (title, creators, year, tags, full text). Returns item keys.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "number" } }, required: ["query"] },
    },
    {
      name: "get_item",
      description: "Get metadata (title, authors, year, venue, DOI, abstract, tags, attachments) of a Zotero item by key.",
      inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    },
    {
      name: "get_fulltext",
      description: "Get the extracted full text of the item's PDF. Use offset/max_chars to page through long papers.",
      inputSchema: { type: "object", properties: { key: { type: "string" }, offset: { type: "number" }, max_chars: { type: "number" } }, required: ["key"] },
    },
    {
      name: "get_notes_and_annotations",
      description: "Get the user's notes and PDF annotations (highlights + comments) for an item.",
      inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    },
    {
      name: "translate_text",
      description: "Translate text with the plugin's engines (google is free and fast; codex/claude use local CLIs; gemini uses an API key or CLI).",
      inputSchema: { type: "object", properties: { text: { type: "string" }, engine: { type: "string", enum: ["google", "codex", "claude", "deepseek", "gemini", "openai"] } }, required: ["text"] },
    },
  ];

  async function itemByKey(key) {
    const item = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, String(key || "").trim());
    if (!item) throw new Error("找不到条目 " + key);
    return item.isAttachment() && item.parentItem ? item.parentItem : item;
  }
  function itemSummary(item) {
    return {
      key: item.key,
      title: item.getField("title"),
      creators: item.getCreators().map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ")).join("; "),
      year: (item.getField("date", true, true) || "").slice(0, 4),
      type: item.itemType,
    };
  }
  async function bestPDF(item) {
    if (item.isAttachment()) return item;
    const att = await item.getBestAttachment();
    return att || null;
  }
  async function mcpCallTool(name, args) {
    args = args || {};
    if (name === "search_library") {
      const s = new Zotero.Search();
      s.libraryID = Zotero.Libraries.userLibraryID;
      s.addCondition("quicksearch-everything", "contains", String(args.query || ""));
      const ids = await s.search();
      const items = Zotero.Items.get(ids)
        .map((it) => (it.isRegularItem() ? it : it.parentItem))
        .filter((it) => it && it.isRegularItem());
      const seen = new Set(), out = [];
      for (const it of items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        out.push(itemSummary(it));
        if (out.length >= Math.min(Number(args.limit) || 10, 50)) break;
      }
      return out;
    }
    if (name === "get_item") {
      const it = await itemByKey(args.key);
      const fields = {};
      for (const f of ["title", "abstractNote", "date", "publicationTitle", "volume", "issue", "pages", "DOI", "url"]) {
        try { const v = it.getField(f); if (v) fields[f] = v; } catch (e) {}
      }
      return {
        ...itemSummary(it), ...fields,
        tags: it.getTags().map((t) => t.tag),
        attachments: it.getAttachments().map((id) => Zotero.Items.get(id)).filter(Boolean)
          .map((a) => ({ key: a.key, title: a.getField("title"), contentType: a.attachmentContentType })),
      };
    }
    if (name === "get_fulltext") {
      const it = await itemByKey(args.key);
      const att = await bestPDF(it);
      if (!att) throw new Error("该条目没有 PDF 附件");
      const text = (await att.attachmentText) || "";
      const offset = Math.max(0, Number(args.offset) || 0);
      const max = Math.min(Number(args.max_chars) || 40000, 120000);
      return { key: it.key, total_chars: text.length, offset, text: text.slice(offset, offset + max) };
    }
    if (name === "get_notes_and_annotations") {
      const it = await itemByKey(args.key);
      const notes = it.isRegularItem()
        ? it.getNotes().map((id) => Zotero.Items.get(id)).filter(Boolean)
          .map((n) => Zotero.Utilities.unescapeHTML(n.getNote().replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
        : [];
      const annotations = [];
      for (const id of it.isRegularItem() ? it.getAttachments() : [it.id]) {
        const a = Zotero.Items.get(id);
        if (!a || !a.isAttachment() || !a.getAnnotations) continue;
        for (const an of a.getAnnotations()) {
          annotations.push({ type: an.annotationType, page: an.annotationPageLabel, text: an.annotationText || "", comment: an.annotationComment || "" });
        }
      }
      return { key: it.key, notes, annotations };
    }
    if (name === "translate_text") {
      return { translation: await translate(String(args.text || ""), args.engine || "google") };
    }
    throw new Error("未知工具 " + name);
  }

  async function mcpDispatch(msg) {
    const id = msg && msg.id;
    const isNotification = id === undefined || id === null;
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return isNotification ? null : fail(-32600, "Invalid Request");
    if (isNotification) return null;
    switch (msg.method) {
      case "initialize":
        return ok({
          protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "verso", version: env.version || "0.1.0" },
          instructions: "Read-only access to the user's Zotero library: search, metadata, full text, notes and annotations; plus translation.",
        });
      case "ping": return ok({});
      case "tools/list": return ok({ tools: MCP_TOOLS });
      case "tools/call": {
        const p = msg.params || {};
        try {
          const r = await mcpCallTool(p.name, p.arguments);
          return ok({ content: [{ type: "text", text: JSON.stringify(r, null, 2) }], isError: false });
        } catch (e) {
          return ok({ content: [{ type: "text", text: "Error: " + (e && e.message || e) }], isError: true });
        }
      }
      default: return fail(-32601, "Method not found: " + msg.method);
    }
  }
  async function handleMcpRequest(req) {
    if (!pref("mcpEnabled")) return [404, "text/plain", "MCP disabled"];
    const token = (pref("mcpToken") || "").trim();
    if (token && headerValue(req.headers, "Authorization") !== "Bearer " + token) {
      return [401, "application/json", JSON.stringify({ error: "unauthorized" })];
    }
    if (req.method === "GET") return [405, "text/plain", "SSE stream not supported"];
    let body = req.data;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { return [400, "application/json", JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })]; } }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(mcpDispatch))).filter(Boolean);
      return out.length ? [200, "application/json", JSON.stringify(out)] : [202, "text/plain", ""];
    }
    const res = await mcpDispatch(body);
    return res ? [200, "application/json", JSON.stringify(res)] : [202, "text/plain", ""];
  }

  async function handleTranslateRequest(req) {
    if (headerValue(req.headers, "Authorization") !== "Bearer " + pref("bridgeToken")) {
      return [401, "application/json", JSON.stringify({ error: "invalid token" })];
    }
    let body = req.data;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
    if (!body || typeof body.text !== "string") return [400, "application/json", JSON.stringify({ error: "text required" })];
    try {
      if (body.mode === "figure") {
        if (!visionCapable(body.engine || "")) throw new Error("该引擎不支持看图翻译");
        if (typeof body.image !== "string" || !/\.png$/i.test(body.image) || !fileExists(body.image)) throw new Error("image not found");
        const gl = glossaryForText(parseGlossary(pref("glossary")), body.text);
        const out = await callVision(body.engine, figurePrompt(pref("targetLangName") || "简体中文", gl),
          "Text extracted from the PDF (symbols may be garbled — trust the image): " + String(body.text || "").slice(0, 2500),
          [body.image]);
        return [200, "application/json", JSON.stringify({ translation: out })];
      }
      if (body.mode === "vision") {
        if (!visionCapable(body.engine || "")) throw new Error("该引擎不支持看图翻译");
        if (typeof body.image !== "string" || !/\.png$/i.test(body.image) || !fileExists(body.image)) throw new Error("image not found");
        return [200, "application/json", JSON.stringify({ translation: await enqueueVision(body.image, body.text, body.engine) })];
      }
      const translation = await translateSegment(body.text, body.engine || "google", body.mode);
      return [200, "application/json", JSON.stringify({ translation })];
    } catch (e) {
      return [502, "application/json", JSON.stringify({ error: String(e && e.message || e) })];
    }
  }

  const PATHS = {
    translate: "/clitrans/v1/translate",
    chat: "/clitrans/v1/chat/completions",
    models: "/clitrans/v1/models",
    mcp: "/clitrans/mcp",
  };
  function serverPort() {
    try { return Zotero.Prefs.get("httpServer.port") || 23119; } catch (e) { return 23119; }
  }
  function bridgeBaseURL() { return "http://127.0.0.1:" + serverPort() + "/clitrans/v1"; }
  function mcpURL() { return "http://127.0.0.1:" + serverPort() + PATHS.mcp; }

  function makeEndpoint(methods, handler) {
    const E = function () {};
    E.prototype = {
      supportedMethods: methods,
      supportedDataTypes: ["application/json", "text/plain"],
      permitBookmarklet: false,
      init: async function (req) {
        try { return await handler(req); } catch (e) {
          LOG("endpoint error", e);
          return [500, "application/json", JSON.stringify({ error: { message: String(e && e.message || e) } })];
        }
      },
    };
    return E;
  }
  function registerEndpoints() {
    const E = Zotero.Server.Endpoints;
    E[PATHS.chat] = makeEndpoint(["POST"], handleChatRequest);
    E[PATHS.translate] = makeEndpoint(["POST"], handleTranslateRequest);
    E[PATHS.models] = makeEndpoint(["GET"], async () => [200, "application/json", JSON.stringify({
      object: "list", data: ["codex", "claude", "gemini", "deepseek", "openai"].map((id) => ({ id, object: "model", owned_by: "local-cli" })),
    })]);
    E[PATHS.mcp] = makeEndpoint(["POST", "GET"], handleMcpRequest);
  }
  function unregisterEndpoints() {
    for (const p of Object.values(PATHS)) delete Zotero.Server.Endpoints[p];
  }

