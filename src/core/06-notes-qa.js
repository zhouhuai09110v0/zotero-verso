  // ---------------------------------------------------------------- notes
  function escapeHTML(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }
  function noteBlockHTML({ source, translation, engineLabel, pageLabel }) {
    const meta = [engineLabel, pageLabel ? "p. " + pageLabel : ""].filter(Boolean).join(" · ");
    return "<blockquote><p>" + escapeHTML(source) + "</p></blockquote>" +
      "<p>" + escapeHTML(translation).replace(/\n/g, "<br/>") + "</p>" +
      (meta ? '<p><span style="color:#888">— ' + escapeHTML(meta) + "</span></p>" : "") + "<hr/>";
  }
  async function saveToNote({ attachmentID, source, translation, engine, pageLabel }) {
    return appendNoteBlock(attachmentID, noteBlockHTML({ source, translation, engineLabel: engineLabel(engine), pageLabel }));
  }
  /** Pure: one Q&A exchange about a paragraph, as note HTML. */
  function qaNoteBlockHTML({ source, question, answer, engineLabel, pageLabel }) {
    const meta = [tr("AI 问答"), engineLabel, pageLabel ? "p. " + pageLabel : ""].filter(Boolean).join(" · ");
    return "<blockquote><p>" + escapeHTML(source) + "</p></blockquote>" +
      "<p><strong>" + tr("问：") + "</strong>" + escapeHTML(question) + "</p>" +
      "<p><strong>" + tr("答：") + "</strong>" + escapeHTML(answer).replace(/\n/g, "<br/>") + "</p>" +
      '<p><span style="color:#888">— ' + escapeHTML(meta) + "</span></p><hr/>";
  }
  async function saveQAToNote({ attachmentID, source, question, answer, engine, pageLabel }) {
    return appendNoteBlock(attachmentID, qaNoteBlockHTML({ source, question, answer, engineLabel: engineLabel(engine), pageLabel }));
  }
  async function appendNoteBlock(attachmentID, block) {
    const att = Zotero.Items.get(attachmentID);
    const parent = att && att.parentItem;
    const title = pref("noteTitle") || "划词翻译笔记";
    let note = null;
    if (parent) {
      for (const id of parent.getNotes()) {
        const n = Zotero.Items.get(id);
        if (n && n.getNoteTitle() === title) { note = n; break; }
      }
    }
    if (note) {
      const html = note.getNote();
      const merged = html.includes("</div>")
        ? html.replace(/<\/div>\s*$/, block + "</div>")
        : html + block;
      note.setNote(merged);
    } else {
      note = new Zotero.Item("note");
      note.libraryID = att ? att.libraryID : Zotero.Libraries.userLibraryID;
      if (parent) note.parentID = parent.id;
      note.setNote('<div data-schema-version="9"><h1>' + escapeHTML(title) + "</h1>" + block + "</div>");
    }
    await note.saveTx();
    return note;
  }

  // ------------------------------------------------- paragraph Q&A (ask an LLM about this paragraph)
  // Borrowed from llm-for-zotero: quick-action prompts, answers grounded in the paper (title, abstract,
  // the page around the paragraph), follow-up questions, saving an exchange to the item's note.
  const QA_ENGINES = ["codex", "claude", "gemini", "deepseek", "openai"];
  const QA_QUICK = [
    ["解释这一段", "请解释这一段在说什么，抓住核心观点和论证逻辑。"],
    ["公式 / 符号", "这一段里的公式、符号或变量分别是什么意思？逐个说明，并解释公式表达的含义。", "para"],
    ["图表解读", "请解读这一页上的图或表：它展示了什么、关键数字或趋势是什么、和这一段的论点有什么关系。", "page"],
    ["说得通俗点", "请用通俗易懂的话，把这一段讲给非本专业的人听。"],
    ["在全文的作用", "这一段在整篇论文里起什么作用？和前后文是什么关系？"],
    ["局限与疑问", "这一段的方法、假设或结论可能有哪些局限？读者可以追问什么？"],
  ];
  function qaEngine() {
    for (const e of [pref("qaEngine"), pref("paraEngine"), pref("defaultEngine")]) if (QA_ENGINES.includes(e)) return e;
    return secret("deepseekApiKey") ? "deepseek" : "codex";
  }
  /** Pure */
  function qaSystemPrompt(langName) {
    return "You are a careful research assistant helping a reader understand one paragraph of an academic paper. " +
      "Answer in " + (langName || "简体中文") + ". Base the answer on the paper context provided; when you add general " +
      "knowledge that is not in the paper, say so in a few words. If the context cannot answer the question, say that " +
      "plainly instead of guessing. Be concise (about 200 words unless the reader asks for more). Formatting: write every " +
      "formula, variable and symbol in LaTeX — inline as $…$, an important equation on its own line as $$…$$; to explain " +
      "symbols use a bullet list like \"- $c_1$：meaning\"; for numbers from a table or figure you may use a small Markdown " +
      "table. Use short paragraphs or bullet lists; no headings, no preamble, no closing pleasantries. If an image is " +
      "attached, it shows the text exactly as printed: trust it over the extracted text for formulas, symbols, figures and tables.";
  }
  /** Pure: the user message for one question, with the paper context and the conversation so far. */
  function buildQAPrompt({ title, abstract, pageText, paragraph, translation, history, question, imageNote }) {
    const cut = (s, n) => { s = String(s || "").trim(); return s.length > n ? s.slice(0, n) + " …" : s; };
    const parts = [];
    if (title) parts.push("Paper title: " + cut(title, 300));
    if (abstract) parts.push("Abstract:\n" + cut(abstract, 1800));
    if (pageText) parts.push("Text of the page that contains the paragraph (extracted from the PDF, may be imperfect):\n" + cut(pageText, 6000));
    parts.push("The paragraph the reader is asking about:\n\"\"\"\n" + cut(paragraph, 4000) + "\n\"\"\"");
    if (translation) parts.push("Its translation:\n" + cut(translation, 3000));
    const turns = (history || []).slice(-6);
    if (turns.length) parts.push("Conversation so far:\n" + turns.map((t) => "Q: " + cut(t.q, 800) + "\nA: " + cut(t.a, 1500)).join("\n\n"));
    if (imageNote) parts.push(imageNote);
    parts.push("Reader's question: " + String(question || "").trim());
    return parts.join("\n\n");
  }
  /** Pure: does extracted paragraph text carry formulas whose layout the text has probably lost? */
  function looksMathy(t) {
    t = String(t || "");
    const sym = (t.match(/[=<>≤≥≠≈∑∏∫∂√±×÷∈∉⊂∀∃∞λμσαβγδεθπρτφωΛΔΣΩ∗′^_]/g) || []).length;
    const vars = (t.match(/(?:^|[\s(])[A-Za-z](?:\s?[0-9]|\b)(?=[\s),.;:<>=+\-])/g) || []).length;
    return sym >= 2 || (sym >= 1 && vars >= 2) || vars >= 6;
  }
  /** PNG of a paragraph (pdf rect, padded) or of the whole page, cut from what pdf.js has drawn. */
  async function snapshotPage(view, rect, w) {
    const canvas = view && (view.canvas || (view.div && view.div.querySelector("canvas")));
    if (!canvas || !canvas.width) return null;
    const sx = canvas.width / view.viewport.width, sy = canvas.height / view.viewport.height;
    let x = 0, y = 0, cw = canvas.width, ch = canvas.height;
    if (rect) {
      const [a, b, c, d, e, f] = Array.from(view.viewport.transform, Number);
      const p1 = [a * rect[0] + c * rect[1] + e, b * rect[0] + d * rect[1] + f], p2 = [a * rect[2] + c * rect[3] + e, b * rect[2] + d * rect[3] + f];
      const pad = 10;
      x = Math.max(0, (Math.min(p1[0], p2[0]) - pad) * sx); y = Math.max(0, (Math.min(p1[1], p2[1]) - pad) * sy);
      cw = Math.min(canvas.width - x, (Math.abs(p2[0] - p1[0]) + 2 * pad) * sx); ch = Math.min(canvas.height - y, (Math.abs(p2[1] - p1[1]) + 2 * pad) * sy);
    }
    const out = canvas.ownerDocument.createElement("canvas");
    const k = Math.min(1, 1600 / Math.max(cw, ch)); // keep images small: faster, cheaper
    out.width = Math.max(1, Math.round(cw * k)); out.height = Math.max(1, Math.round(ch * k));
    const g = out.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, out.width, out.height);
    g.drawImage(canvas, x, y, cw, ch, 0, 0, out.width, out.height);
    const blob = await new Promise((res) => out.toBlob(res, "image/png"));
    if (!blob) return null;
    const path = joinPath(tmpDir(), "verso-qa-" + uid() + ".png");
    await IOUtils.write(path, new Uint8Array(await blob.arrayBuffer()));
    return path;
  }
  /** Pure-ish: plain text of a page from Zotero's char list (for context). */
  function pageTextOf(chars) {
    let t = "";
    for (const c of chars || []) { t += c.c == null ? "" : c.c; if (c.lineBreakAfter) t += "\n"; else if (c.spaceAfter) t += " "; }
    return t.replace(/-\n(?=[a-z])/g, "").replace(/\n(?!\n)/g, " ").replace(/[ \t]+/g, " ").trim();
  }
  // LaTeX → MathML with KaTeX (MIT, content/lib). Firefox draws MathML natively, so no fonts or CSS are needed.
  let katexLib = null;
  function katex() {
    if (katexLib === null) {
      try {
        const scope = { module: { exports: {} }, exports: {} };
        env.Services.scriptloader.loadSubScript(env.rootURI + "content/lib/katex.min.js", scope);
        katexLib = scope.module.exports && scope.module.exports.renderToString ? scope.module.exports : false;
      } catch (e) { LOG("KaTeX load failed", e); katexLib = false; }
    }
    return katexLib || null;
  }
  /** Pure: split text into [{t:"text"|"math"|"dmath", v}] — $…$, \(…\), $$…$$, \[…\]. money stays text (see the regex). */
  function splitMath(text) {
    const out = [], re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g; // money stays text: "$5 and $10", "$5$10"
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
      if (m[1] != null || m[2] != null) out.push({ t: "dmath", v: (m[1] != null ? m[1] : m[2]).trim() });
      else out.push({ t: "math", v: (m[3] != null ? m[3] : m[4]).trim() });
      last = re.lastIndex;
    }
    if (last < text.length) out.push({ t: "text", v: text.slice(last) });
    return out;
  }
  function mathNode(doc, tex, display) {
    const k = katex();
    if (k) {
      try {
        const html = k.renderToString(tex, { output: "mathml", displayMode: !!display, throwOnError: false, strict: "ignore" });
        const parsed = new doc.defaultView.DOMParser().parseFromString("<body>" + html + "</body>", "text/html");
        const math = parsed.querySelector("math");
        if (math && !parsed.querySelector(".katex-error")) {
          const node = doc.importNode(math, true);
          node.style.cssText = display ? "display:block;margin:6px 0;font-size:1.08em;overflow-x:auto;" : "font-size:1.05em;";
          return node;
        }
      } catch (e) { LOG("KaTeX render failed", e); }
    }
    const c = doc.createElement("code"); // fallback: show the LaTeX, without the dollar signs
    c.textContent = tex;
    c.style.cssText = "font-size:.92em;padding:0 3px;border-radius:3px;background:rgba(15,110,110,.10);";
    return c;
  }
  /** Minimal Markdown → DOM: paragraphs, lists, tables, **bold**, `code`, LaTeX math; never innerHTML of model text. */
  function renderAnswer(doc, text) {
    const frag = doc.createDocumentFragment();
    const inline = (el, s) => {
      for (const seg of splitMath(String(s))) {
        if (seg.t !== "text") { el.appendChild(mathNode(doc, seg.v, seg.t === "dmath")); continue; }
        inlineText(el, seg.v);
      }
    };
    const inlineText = (el, s) => {
      for (const tok of String(s).split(/(\*\*[^*]+\*\*|`[^`]+`)/g)) {
        if (!tok) continue;
        if (/^\*\*[^*]+\*\*$/.test(tok)) { const b = doc.createElement("strong"); inline(b, tok.slice(2, -2)); el.appendChild(b); }
        else if (/^`[^`]+`$/.test(tok)) { const c = doc.createElement("code"); c.textContent = tok.slice(1, -1); c.style.cssText = "font-size:.92em;padding:0 3px;border-radius:3px;background:rgba(15,110,110,.10);"; el.appendChild(c); }
        else el.appendChild(doc.createTextNode(tok));
      }
    };
    // $$ … $$ blocks may span lines: put each on a line of its own first
    const src = String(text || "").replace(/\r/g, "")
      .replace(/\$\$([\s\S]+?)\$\$/g, (m0, b) => "\n$$" + b.replace(/\n/g, " ") + "$$\n")
      .replace(/\\\[([\s\S]+?)\\\]/g, (m0, b) => "\n$$" + b.replace(/\n/g, " ") + "$$\n");
    const lines = src.split("\n");
    let list = null;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].replace(/^#{1,6}\s+/, "");
      // Markdown table: consecutive lines that start with "|"
      if (/^\s*\|.*\|\s*$/.test(line)) {
        const rows = [];
        while (li < lines.length && /^\s*\|.*\|\s*$/.test(lines[li])) rows.push(lines[li++]);
        li--;
        const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const body = rows.filter((r) => !/^[\s|:-]+$/.test(r)); // drop the |---|---| separator row
        const table = doc.createElement("table");
        table.style.cssText = "border-collapse:collapse;margin:4px 0 8px;font-size:12.8px;width:100%;";
        body.forEach((r, ri) => {
          const tr = doc.createElement("tr");
          for (const c of cells(r)) {
            const td = doc.createElement(ri === 0 ? "th" : "td");
            td.style.cssText = "border:1px solid rgba(15,110,110,.25);padding:3px 6px;text-align:left;vertical-align:top;" + (ri === 0 ? "background:rgba(15,110,110,.08);font-weight:600;" : "");
            inline(td, c);
            tr.appendChild(td);
          }
          table.appendChild(tr);
        });
        frag.appendChild(table);
        list = null;
        continue;
      }
      // a line that is only display math
      const dm = line.trim().match(/^\$\$([\s\S]+)\$\$$/);
      if (dm) { list = null; frag.appendChild(mathNode(doc, dm[1].trim(), true)); continue; }
      const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (m) {
        if (!list) { list = doc.createElement(/^\s*\d/.test(line) ? "ol" : "ul"); list.style.cssText = "margin:2px 0 6px;padding-left:20px;"; frag.appendChild(list); }
        const li = doc.createElement("li"); inline(li, m[1]); list.appendChild(li);
        continue;
      }
      list = null;
      if (!line.trim()) continue;
      const p = doc.createElement("div"); p.style.cssText = "margin:0 0 6px;"; inline(p, line); frag.appendChild(p);
    }
    return frag;
  }
  /** The Q&A area of a paragraph card. ctx() → {title, abstract, pageText, paragraph, translation}. */
  function buildQAPanel(doc, { theme, ctx, attachmentID, pageLabel }) {
    const T = THEMES[theme] || THEMES.teal;
    const root = doc.createElement("div");
    root.style.cssText = "margin-top:10px;padding-top:9px;border-top:1px dashed " + T.line + ";font-family:system-ui,sans-serif;";
    const quick = doc.createElement("div");
    quick.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px;";
    const log = doc.createElement("div");
    log.style.cssText = "max-height:340px;overflow:auto;display:flex;flex-direction:column;gap:8px;";
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;gap:6px;align-items:flex-end;margin-top:8px;";
    const input = doc.createElement("textarea");
    input.rows = 1;
    input.placeholder = tr("就这一段提问…（Enter 发送，Shift+Enter 换行）");
    input.style.cssText = "flex:1;min-width:0;resize:none;box-sizing:border-box;font:13.5px/1.5 system-ui,sans-serif;padding:6px 9px;" +
      "border-radius:8px;border:1px solid " + T.line + ";background:#FFFFFF;color:#1C1B19;max-height:120px;outline:none;";
    const send = mkPill(doc, tr("发送"), () => ask(input.value));
    send.style.background = T.onBg; send.style.color = T.onFg; send.style.borderColor = T.onBg;
    const meta = doc.createElement("div");
    meta.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:7px;font-size:11.5px;color:" + T.sub + ";";
    const engLbl = doc.createElement("span");
    engLbl.textContent = tr("回答引擎：");
    meta.appendChild(engLbl);
    let engine = qaEngine();
    const engBtns = {};
    const paintEng = () => {
      for (const [k, b] of Object.entries(engBtns)) {
        const on = k === engine;
        b.style.background = on ? T.onBg : "transparent"; b.style.color = on ? T.onFg : T.fg; b.style.borderColor = on ? T.onBg : T.line;
      }
    };
    for (const k of QA_ENGINES.filter((e) => e !== "openai" || openaiConfigured())) {
      engBtns[k] = mkPill(doc, ENGINES[k].label, () => { engine = k; paintEng(); });
      engBtns[k].style.fontSize = "11.5px"; engBtns[k].style.padding = "2px 9px";
      meta.appendChild(engBtns[k]);
    }
    paintEng();
    for (const [label, q, pic] of QA_QUICK) {
      const b = mkPill(doc, tr(label), () => ask(tr(q), tr(label), pic));
      b.style.borderColor = T.line;
      quick.appendChild(b);
    }
    // pdf.js / the reader react to single keys (n, p, arrows…): keep typing inside the box
    for (const type of ["keydown", "keyup", "keypress"]) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
    });
    input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(120, input.scrollHeight + 2) + "px"; });

    const history = [];
    let busy = false;
    const bubble = (who, text) => {
      const b = doc.createElement("div");
      b.style.cssText = who === "q"
        ? "align-self:flex-end;max-width:88%;padding:6px 10px;border-radius:10px 10px 2px 10px;font-size:13.5px;line-height:1.55;" +
          "background:" + T.onBg + ";color:" + T.onFg + ";white-space:pre-wrap;word-break:break-word;"
        : "align-self:stretch;padding:8px 11px;border-radius:2px 10px 10px 10px;font-size:13.8px;line-height:1.65;" +
          "background:rgba(255,255,255,.78);color:#1C1B19;word-break:break-word;user-select:text;-moz-user-select:text;cursor:text;";
      if (text != null) b.textContent = text;
      log.appendChild(b);
      log.scrollTop = log.scrollHeight;
      return b;
    };
    async function ask(question, shown, pic) {
      question = String(question || "").trim();
      if (!question || busy) return;
      busy = true; input.value = ""; input.style.height = "auto"; send.textContent = "…";
      bubble("q", shown || question);
      const a = bubble("a", null);
      const st = doc.createElement("div");
      st.style.cssText = "font-size:12px;color:#7A746A;";
      st.textContent = tr("{0} 思考中…", engineLabel(engine)) + (ENGINES[engine].cli ? tr("约需几秒到十几秒") : "");
      a.appendChild(st);
      anim(st, [{ opacity: 0.4 }, { opacity: 1 }, { opacity: 0.4 }], { duration: 1200, iterations: Infinity });
      const t0 = Date.now(), eng = engine;
      try {
        const c = await ctx();
        // formulas and figures: let a vision engine look at the printed paragraph / page
        const want = pic || (c.mathy ? "para" : "");
        let images = [], imageNote = "", noVision = "";
        if (want && pref("qaVision") !== false && c.snapshot) {
          if (visionCapable(eng)) {
            const img = await c.snapshot(want).catch((e) => { LOG("snapshot failed", e); return null; });
            if (img) {
              images = [img];
              imageNote = want === "page" ? "Attached image: the whole PDF page as printed (read its figures and tables from it)."
                : "Attached image: the paragraph exactly as printed in the PDF (read formulas and symbols from it).";
            }
          } else noVision = tr("{0} 不能看图，本次只根据提取的文字回答", engineLabel(eng));
        }
        if (noVision) st.textContent += "（" + noVision + "）";
        const sys = qaSystemPrompt(pref("targetLangName") || "简体中文");
        const user = buildQAPrompt(Object.assign({}, c, { history, question, imageNote }));
        const onDelta = (t) => { if (t) a.textContent = t.replace(/\*\*/g, ""); }; // GPT: the answer as it is written
        const text = String(images.length ? await callVision(eng, sys, user, images, { onDelta }) : await callLLM(eng, sys, user, { onDelta })).trim();
        history.push({ q: question, a: text });
        a.textContent = "";
        a.appendChild(renderAnswer(doc, text));
        const foot = doc.createElement("div");
        foot.style.cssText = "display:flex;gap:5px;align-items:center;margin-top:4px;font-size:11px;color:#7A746A;";
        const lbl = doc.createElement("span");
        lbl.textContent = engineLabel(eng) + (images.length ? tr(" · 看图") : "") + " · " + ((Date.now() - t0) / 1000).toFixed(1) + "s";
        lbl.style.marginRight = "auto";
        const cp = mkPill(doc, tr("复制"), (b) => { try { Zotero.Utilities.Internal.copyTextToClipboard(text); b.textContent = tr("已复制 ✓"); } catch (e) {} });
        const sv = mkPill(doc, tr("存入笔记"), async (b) => {
          try {
            await saveQAToNote({ attachmentID, source: cleanSelection(c.paragraph), question, answer: text, engine: eng, pageLabel });
            b.textContent = tr("已存入 ✓");
          } catch (e) { b.textContent = tr("失败"); LOG(e); }
        });
        for (const b of [cp, sv]) { b.style.fontSize = "11px"; b.style.padding = "1px 8px"; b.style.borderColor = "rgba(0,0,0,.18)"; b.style.color = "#1C1B19"; }
        foot.append(lbl, cp, sv);
        a.appendChild(foot);
        anim(a, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" });
      } catch (e) {
        a.textContent = "⚠️ " + ((e && e.message) || e);
        LOG(e);
      } finally {
        busy = false; send.textContent = tr("发送");
        log.scrollTop = log.scrollHeight;
        try { input.focus(); } catch (e) {}
      }
    }
    row.append(input, send);
    root.append(quick, log, row, meta);
    return { root, ask, focus: () => { try { input.focus(); } catch (e) {} } };
  }

