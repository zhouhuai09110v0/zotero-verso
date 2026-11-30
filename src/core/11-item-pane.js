  // ------------------------------------------------ item pane: a Verso section for the selected paper
  // (also shown in the reader's side pane). What Verso has made for this paper, and one-click actions.
  let paneKey = null;
  function paneItem(item) {
    if (!item) return null;
    if (item.isRegularItem()) return item;
    if (item.isAttachment() && isPDF(item) && !isTranslationAttachment(item)) return item.parentItem || item;
    return null;
  }
  /** Pure: is this note one Verso wrote (quick summary, abstract translation, selection notes)? */
  function isVersoNoteTitle(title) {
    const t = String(title || "");
    return /^(?:速读|Summary)[：:]/.test(t) || t === "摘要译文" || t === tr("摘要译文") || t === (pref("noteTitle") || "划词翻译笔记");
  }
  function renderPane(doc, body, item) {
    body.replaceChildren();
    const it = paneItem(item);
    if (!it) return;
    const win = doc.defaultView;
    const h = (tag, css, text) => { const e = doc.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
    const wrap = h("div", "display:flex;flex-direction:column;gap:7px;padding:2px 0 4px;font-size:13px;line-height:1.5;");
    const label = (text) => h("div", "font-size:11.5px;opacity:.65;", text);
    const link = (text, onClick) => {
      const a = h("a", "cursor:pointer;color:var(--accent-blue, #2E6BD8);text-decoration:none;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;", text);
      a.addEventListener("click", (e) => { e.preventDefault(); onClick(); });
      return a;
    };
    const rerender = () => { try { renderPane(doc, body, item); } catch (e) { LOG(e); } };
    const act = (text, fn) => {
      const b = h("button", "font-size:12px;padding:2px 9px;margin:0 5px 5px 0;cursor:pointer;", text);
      b.addEventListener("click", async () => {
        b.disabled = true;
        try { await fn(); } catch (e) { if (!(e && e.cancelled)) { LOG(e); Zotero.alert(win, "Verso", String((e && e.message) || e)); } }
        finally { b.disabled = false; rerender(); }
      });
      return b;
    };
    if (it.isRegularItem()) {
      const t = titleFromExtra(it.getField("extra"));
      wrap.append(label(tr("译文标题")), h("div", t ? "" : "opacity:.55;", t || tr("还没有（点下方「翻译标题和摘要」）")));
    }
    const jobs = [...docJobs.values()].filter((j) => j.parentID === it.id || j.itemID === it.id);
    if (jobs.length) {
      const row = h("div", "display:flex;align-items:center;gap:8px;", tr("整篇翻译进行中（{0}）", jobs.length));
      row.appendChild(act(tr("取消"), async () => { for (const j of jobs) cancelJob(j); }));
      wrap.appendChild(row);
    }
    const kids = it.isRegularItem() ? it.getAttachments().map((id) => Zotero.Items.get(id)) : [];
    const pdfs = kids.filter((a) => isTranslationAttachment(a));
    if (pdfs.length) {
      wrap.appendChild(label(tr("双语 PDF")));
      for (const a of pdfs) wrap.appendChild(link(a.getField("title"), () => Zotero.Reader.open(a.id)));
    }
    const notes = it.isRegularItem() ? it.getNotes().map((id) => Zotero.Items.get(id)).filter((n) => !n.deleted && isVersoNoteTitle(n.getNoteTitle())) : [];
    if (notes.length) {
      wrap.appendChild(label(tr("Verso 笔记")));
      for (const n of notes) wrap.appendChild(link(n.getNoteTitle(), () => { try { Zotero.getActiveZoteroPane().selectItem(n.id); } catch (e) { LOG(e); } }));
    }
    const btns = h("div", "display:flex;flex-wrap:wrap;margin-top:2px;");
    btns.append(
      act(tr("一键速读"), () => summarizePaper(it)),
      act(tr("翻译标题和摘要"), () => translateMetadata([it])),
      act(tr("提取术语"), () => suggestTerms(it, win)),
      act(tr("翻译全部高亮"), () => translateAllAnnotations(it)),
      act(tr("整篇翻译"), () => translateDocument(it, win, lastEngine(it))),
    );
    wrap.appendChild(btns);
    body.appendChild(wrap);
  }
  function registerItemPane() {
    if (paneKey || !Zotero.ItemPaneManager || !Zotero.ItemPaneManager.registerSection) return;
    try {
      const icon = env.rootURI + "content/icons/icon.svg";
      paneKey = Zotero.ItemPaneManager.registerSection({
        paneID: "verso", pluginID: env.pluginID,
        header: { l10nID: "verso-pane-header", icon },
        sidenav: { l10nID: "verso-pane-sidenav", icon },
        onItemChange: ({ item, setEnabled }) => setEnabled(!!paneItem(item)),
        onRender: ({ doc, body, item }) => { try { renderPane(doc, body, item); } catch (e) { LOG("pane render failed", e); } },
      }) || null;
    } catch (e) { LOG("item pane section failed", e); }
  }
  function unregisterItemPane() {
    if (!paneKey) return;
    try { Zotero.ItemPaneManager.unregisterSection(paneKey); } catch (e) {}
    paneKey = null;
  }
