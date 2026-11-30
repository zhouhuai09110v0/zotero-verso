  // ------------------------------------------------ titles & abstracts: translations for the item list
  // The translated title goes into the item's Extra field ("Verso-Title: …", one line Verso owns), which
  // a column of the item list shows; the abstract's translation becomes a child note.
  const TITLE_LINE = "Verso-Title";
  /** Pure: the translated title stored in an Extra field, or "". */
  function titleFromExtra(extra) {
    const m = String(extra || "").match(new RegExp("^" + TITLE_LINE + ":\\s*(.+)$", "m"));
    return m ? m[1].trim() : "";
  }
  /** Pure: Extra with Verso's title line set (or removed when `title` is empty); other lines untouched. */
  function extraWithTitle(extra, title) {
    const lines = String(extra || "").split("\n").filter((l) => !new RegExp("^" + TITLE_LINE + ":").test(l));
    if (title) lines.push(TITLE_LINE + ": " + String(title).replace(/\s*\n\s*/g, " ").trim());
    return lines.filter((l, i, a) => l.trim() || (i > 0 && i < a.length - 1)).join("\n").trim();
  }
  function metadataEngine() { const e = pref("metadataEngine"); return ENGINES[e] ? e : defaultEngine(); }
  async function translateItemMetadata(item, engine) {
    if (!item || !item.isRegularItem()) return { title: false, abstract: false };
    const out = { title: false, abstract: false };
    const title = item.getField("title");
    if (title && !titleFromExtra(item.getField("extra"))) {
      const t = String(await translate(title, engine)).trim();
      if (t) { item.setField("extra", extraWithTitle(item.getField("extra"), t)); await item.saveTx(); out.title = true; }
    }
    const abs = item.getField("abstractNote");
    const noteTitle = tr("摘要译文");
    if (abs && abs.length > 40 && !item.getNotes().some((id) => Zotero.Items.get(id).getNoteTitle() === noteTitle)) {
      const t = String(await translate(abs, engine, { raw: true })).trim();
      if (t) {
        const note = new Zotero.Item("note");
        note.libraryID = item.libraryID;
        note.parentID = item.id;
        note.setNote('<div data-schema-version="9"><h1>' + escapeHTML(noteTitle) + "</h1><p>" + escapeHTML(t).replace(/\n+/g, "</p><p>") +
          '</p><p><span style="color:#888">— Verso · ' + escapeHTML(engineLabel(engine)) + "</span></p></div>");
        await note.saveTx();
        out.abstract = true;
      }
    }
    return out;
  }
  /** Titles and abstracts of many items, three at a time, with one progress window. */
  async function translateMetadata(items) {
    const todo = (items || []).filter((it) => it && it.isRegularItem());
    if (!todo.length) throw new Error(tr("请选择文献条目（不是附件或笔记）"));
    const engine = metadataEngine();
    const pw = new Zotero.ProgressWindow({ closeOnClick: true });
    pw.changeHeadline(tr("翻译标题和摘要 · {0}", engineLabel(engine)));
    const line = new pw.ItemProgress(null, tr("共 {0} 个条目", todo.length));
    pw.show();
    let titles = 0, abstracts = 0, failed = 0, done = 0;
    const queue = todo.slice();
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        const it = queue.shift();
        try { const r = await translateItemMetadata(it, engine); titles += r.title; abstracts += r.abstract; }
        catch (e) { failed++; LOG("metadata translation failed", e); }
        done++;
        line.setProgress(Math.round((done / todo.length) * 100));
        line.setText(tr("{0}/{1} · 标题 {2} · 摘要 {3}", done, todo.length, titles, abstracts) + (failed ? tr("，{0} 条失败", failed) : ""));
      }
    }));
    line.setText(tr("完成 · 标题 {0} · 摘要 {1}", titles, abstracts) + (failed ? tr("，{0} 条失败", failed) : ""));
    pw.startCloseTimer(4000);
    return { titles, abstracts, failed };
  }
  let titleColumnKey = null;
  async function registerTitleColumn() {
    if (titleColumnKey || !Zotero.ItemTreeManager || !Zotero.ItemTreeManager.registerColumn) return;
    try {
      titleColumnKey = await Zotero.ItemTreeManager.registerColumn({
        dataKey: "verso-title", label: tr("译文标题"), pluginID: env.pluginID, flex: 2,
        dataProvider: (item) => { try { return item.isRegularItem() ? titleFromExtra(item.getField("extra")) : ""; } catch (e) { return ""; } },
      });
    } catch (e) { LOG("item tree column failed", e); }
  }
  async function unregisterTitleColumn() {
    if (!titleColumnKey) return;
    try { await Zotero.ItemTreeManager.unregisterColumn(titleColumnKey); } catch (e) {}
    titleColumnKey = null;
  }

  // ------------------------------------------------ glossary terms suggested from a paper
  /** Pure */
  function termPrompt(langName) {
    const lang = langName || "简体中文";
    return "You build a translation glossary for researchers. From the paper below, pick up to 30 technical terms that a " +
      "translator must render consistently: field-specific concepts, model and method names, multi-word terms. Skip common " +
      "words, author names and terms that need no translation. Give each the standard " + lang + " term used in the " +
      "academic literature of this field. Return ONLY a JSON array like [{\"term\": \"…\", \"translation\": \"…\"}].";
  }
  /** Pure: [[term, translation]] from a model's answer (JSON, possibly inside a code fence). */
  function parseTermList(text) {
    const t = String(text || "");
    const a = t.indexOf("["), b = t.lastIndexOf("]");
    if (a < 0 || b <= a) throw new Error(tr("模型没有返回术语列表"));
    const arr = JSON.parse(t.slice(a, b + 1));
    const seen = new Set(), out = [];
    for (const x of Array.isArray(arr) ? arr : []) {
      const s = String((x && (x.term || x.source || x.en)) || "").trim(), d = String((x && (x.translation || x.target || x.zh)) || "").trim();
      if (!s || !d || s.length > 80 || /[=\n]/.test(s) || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push([s, d.replace(/\n/g, " ")]);
    }
    return out;
  }
  /** Pure: the pairs not in the glossary yet (case-insensitive), and the glossary text with them added. */
  function mergeGlossary(glossaryText, pairs, heading) {
    const have = new Set(parseGlossary(glossaryText).map(([s]) => s.toLowerCase()));
    const fresh = pairs.filter(([s]) => !have.has(s.toLowerCase()));
    if (!fresh.length) return { added: [], text: String(glossaryText || "") };
    const base = String(glossaryText || "").replace(/\s+$/, "");
    const block = (heading ? "# " + heading + "\n" : "") + fresh.map(([s, d]) => s + " = " + d).join("\n");
    return { added: fresh, text: (base ? base + "\n\n" : "") + block + "\n" };
  }
  async function suggestTerms(item, window) {
    const att = await pdfAttachmentOf(item);
    if (!att) throw new Error(tr("这个条目没有 PDF 附件"));
    const parent = att.parentItem;
    const title = parent ? parent.getField("title") : att.getField("title");
    const engine = qaEngine();
    const pw = new Zotero.ProgressWindow({ closeOnClick: true });
    pw.changeHeadline(tr("提取术语 · {0}", engineLabel(engine)));
    const line = new pw.ItemProgress(null, title.length > 40 ? title.slice(0, 38) + "…" : title);
    line.setText(tr("读取全文…"));
    pw.show();
    let pairs;
    try {
      const text = clipPaperText(await paperFullText(att), 40000);
      if (text.length < 300) throw new Error(tr("没能读到这篇 PDF 的文字（可能是扫描件）"));
      line.setText(tr("{0} 挑选术语…", engineLabel(engine)));
      pairs = parseTermList(await callLLM(engine, termPrompt(pref("targetLangName") || "简体中文"), "Title: " + title + "\n\n" + text, {
        timeoutMs: LONG_TASK_MS(),
        onDelta: (s) => line.setText(tr("{0} 挑选术语… 已写 {1} 字", engineLabel(engine), s.length)),
      }));
    } catch (e) { line.setError(); pw.startCloseTimer(6000); throw e; }
    const merged = mergeGlossary(pref("glossary") || "", pairs, tr("来自《{0}》", title.slice(0, 60)));
    line.setProgress(100);
    if (!merged.added.length) { line.setText(tr("没有新术语：都已经在术语表里了")); pw.startCloseTimer(4000); return { added: 0 }; }
    line.setText(tr("找到 {0} 个新术语", merged.added.length));
    pw.startCloseTimer(2000);
    const list = merged.added.map(([s, d]) => s + " = " + d).join("\n");
    const ok = env.Services.prompt.confirm(window || null, "Verso", tr("把这 {0} 个术语加入术语表？之后可以在设置 →「术语与 MCP」里修改。\n\n{1}", merged.added.length, list));
    if (!ok) return { added: 0 };
    setPref("glossary", merged.text);
    return { added: merged.added.length };
  }
