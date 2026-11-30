  // ------------------------------------------------ whole-document translation
  // 逐段对照 is built by interleave.py straight from the original PDF (originals are cropped, never
  // re-typeset). The other layouts use pdf2zh_next's in-place translated ("mono") PDF, composed with
  // the original by p2z_runner.py, so switching between them does not re-translate.
  const LAYOUTS = {
    interleave: { label: "逐段对照（每段原文下方紧接译文，推荐）", title: "逐段对照", suffix: "interleave" },
    side: { label: "左右对照（左原文·右译文）", title: "双语对照（左右）", suffix: "side" },
    alternate: { label: "交替页（一页原文·一页译文）", title: "双语对照（交替页）", suffix: "alt" },
    mono: { label: "仅译文", title: "译文", suffix: "mono" },
  };
  function docLayout(l) {
    l = l || pref("docLayout");
    if (l === "stacked") l = "interleave"; // 0.3.0's page-level "上下对照" was replaced by 逐段对照
    return LAYOUTS[l] ? l : "interleave";
  }
  const TRANSLATED_NAME = /\.(?:mono|dual|side|stacked|alt|interleave)\.pdf$/i; // .mono: 仅译文
  function isTranslationTitle(title, filename) {
    return /^(?:译文|双语对照|逐段对照|翻译)(?:\s*[·（(]|$)/.test(String(title || "")) || TRANSLATED_NAME.test(String(filename || ""));
  }
  function isTranslationAttachment(att) {
    try {
      return !!att && att.isAttachment() && isTranslationTitle(att.getField("title"), att.attachmentFilename);
    } catch (e) { return false; }
  }
  function isPDF(att) { return !!att && att.isAttachment() && att.attachmentContentType === "application/pdf"; }
  function pdfSiblings(item) {
    const parent = item.isAttachment() ? item.parentItem : item;
    if (!parent) return isPDF(item) ? [item] : [];
    return parent.getAttachments().map((id) => Zotero.Items.get(id)).filter(isPDF);
  }
  const byDateAdded = (a, b) => String(a.dateAdded).localeCompare(String(b.dateAdded));
  /** The source PDF of an item — never one of our own translated attachments. */
  async function originalPDF(item) {
    if (isPDF(item) && !isTranslationAttachment(item)) return item;
    const originals = pdfSiblings(item).filter((a) => !isTranslationAttachment(a)).sort(byDateAdded);
    if (originals.length) return originals[0];
    return item.isAttachment() ? null : bestPDF(item);
  }
  function latestMono(item) {
    const monos = pdfSiblings(item).filter((a) =>
      /\.mono\.pdf$/i.test(a.attachmentFilename || "") || /^译文(?:\s*·|$)/.test(a.getField("title") || ""));
    return monos.sort(byDateAdded).pop() || null;
  }

  /** Engine id of the most recent translation attached to an item ("译文 · GPT（…）" → "codex"). */
  function lastEngine(item) {
    const tr = pdfSiblings(item).filter(isTranslationAttachment).sort(byDateAdded).pop();
    const lbl = tr ? engineFromTitle(tr.getField("title")) : "";
    if (/^GPT/i.test(lbl)) return "codex";
    if (/^Claude/i.test(lbl)) return "claude";
    if (/^Gemini/i.test(lbl)) return "gemini";
    if (/^DeepSeek/i.test(lbl)) return "deepseek";
    if (lbl && lbl.startsWith(openaiLabel())) return "openai";
    if (/^Google/i.test(lbl)) return "google";
    return ENGINES[pref("docEngine")] ? pref("docEngine") : "google";
  }

  async function listPDFs(dir) {
    const out = [];
    await Zotero.File.iterateDirectory(dir, async (entry) => {
      if (!entry.isDir && /\.pdf$/i.test(entry.name)) out.push(entry);
    });
    return out;
  }
  function pdf2zhArgs({ input, outDir, engine, pages }) {
    const lang = pref("targetLang") || "zh-CN";
    // Concurrency: many in-flight segments let the plugin batch them into few LLM calls.
    const workers = ENGINES[engine] && ENGINES[engine].llm ? 120 : 12;
    const a = [input, "--output", outDir, "--lang-out", lang, "--watermark-output-mode", "no_watermark",
      "--google", "--qps", String(workers), "--pool-max-workers", String(workers), "--no-dual"];
    if (pref("translateTables") !== false) a.push("--translate-table-text");
    if (pages) a.push("--pages", String(pages));
    return a;
  }
  const STAGE_ZH = {
    "DetectScannedFile": "检测扫描件",
    "Parse PDF and Create Intermediate Representation": "解析 PDF",
    "Parse Page Layout": "识别版面",
    "Parse Paragraphs": "识别段落",
    "Parse Formulas and Styles": "识别公式与样式",
    "Parse Table": "识别表格",
    "Translate table text (experimental)": "翻译表格",
    "Automatic Term Extraction": "提取术语",
    "Translate Paragraphs": "翻译段落",
    "Typesetting": "排版",
    "Add Fonts": "嵌入字体",
    "Subset font": "精简字体",
    "Generate drawing instructions": "生成页面",
    "Save PDF": "保存 PDF",
    "Compose layout": "生成双语排版",
    "Analyze layout": "识别版面",
    "OCR figures": "识别图中文字",
    "Read formulas": "看图识别公式",
    "Prepare OCR": "准备文字识别（仅首次，约 30 秒）",
  };
  function friendlyError(msg) {
    msg = String(msg || "");
    if (isProxyFailure(msg)) return "代理连接失败（" + msg.slice(0, 160) + "）。设置了代理但代理软件没有在运行：请打开它，或关闭系统代理后重启 Zotero。";
    if (/SSLError|CERTIFICATE|ConnectError/i.test(msg)) return "网络连接失败（" + msg.slice(0, 160) + "）。请检查网络；如果使用代理 / VPN，请确认它在运行。";
    if (/401|invalid token/i.test(msg)) return "插件内部令牌不匹配，请重启 Zotero 后重试。";
    return msg.slice(-800);
  }
  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m ? tr("{0}分{1}秒", m, String(s % 60).padStart(2, "0")) : tr("{0}秒", s);
  }
  function formatProgress({ pct, stage, part, parts, cur, tot, elapsedMs }) {
    const parts_ = [Math.floor(pct) + "%"];
    if (stage) {
      let st = STAGE_ZH[stage] ? tr(STAGE_ZH[stage]) : stage;
      if (tot && cur != null && tot > 1) st += " " + cur + "/" + tot;
      if (parts > 1) st += tr("（第 {0}/{1} 部分）", part, parts);
      parts_.push(st);
    }
    parts_.push(tr("已用 {0}", fmtDuration(elapsedMs)));
    if (pct >= 3 && pct < 99) parts_.push(tr("约剩 {0}", fmtDuration(elapsedMs * (100 - pct) / pct)));
    return parts_.join(" · ");
  }
  /** uv's tool folder: $UV_TOOL_DIR, else ~/.local/share/uv/tools (macOS/Linux) or %APPDATA%\uv\tools. */
  function uvToolDirs() {
    const out = [];
    if (envVar("UV_TOOL_DIR")) out.push(envVar("UV_TOOL_DIR"));
    if (IS_WIN) {
      out.push(joinPath(envVar("APPDATA") || joinPath(homeDir(), "AppData", "Roaming"), "uv", "tools"));
      out.push(joinPath(envVar("APPDATA") || joinPath(homeDir(), "AppData", "Roaming"), "uv", "data", "tools"));
    } else {
      out.push(joinPath(envVar("XDG_DATA_HOME") || joinPath(homeDir(), ".local", "share"), "uv", "tools"));
    }
    return out;
  }
  function venvPython(venv) {
    return IS_WIN ? joinPath(venv, "Scripts", "python.exe") : joinPath(venv, "bin", "python");
  }
  /** The Python that has pdf2zh_next / BabelDOC installed (what 整篇翻译 runs on). */
  async function findPython() {
    const configured = (pref("pythonPath") || "").trim();
    if (configured && fileExists(configured)) return configured;
    for (const d of uvToolDirs()) {
      for (const name of ["pdf2zh-next", "pdf2zh_next"]) {
        const c = venvPython(joinPath(d, name));
        if (fileExists(c)) return c;
      }
    }
    const script = resolveTool("pdf2zh");
    if (script && !IS_WIN) {
      try {  // pip/uv entry script: its shebang names the venv's python
        const head = (await Zotero.File.getContentsAsync(script, null, 400)) || "";
        const m = String(head).match(/^#!\s*(\S+python[\d.]*)\s*$/m);
        if (m && fileExists(m[1])) return m[1];
      } catch (e) {}
    }
    if (script && IS_WIN) {  // uv/pip put pdf2zh_next.exe in <venv>\Scripts or a shim next to the venv
      const c = joinPath(script.replace(/[\\/][^\\/]*$/, ""), "python.exe");
      if (fileExists(c)) return c;
    }
    return null;
  }
  /** Read a text file shipped inside the plugin. Zotero 10's Zotero.HTTP rejects jar: URLs
   *  (the installed .xpi), so use the main window's fetch first and keep the old call as fallback. */
  async function readPackaged(rel) {
    const url = env.rootURI + rel;
    try {
      const win = Zotero.getMainWindow();
      const res = await win.fetch(url);
      const text = await res.text();
      if (text) return text;
    } catch (e) { LOG("fetch of packaged file failed, trying Zotero.File", e); }
    return Zotero.File.getContentsFromURLAsync(url);
  }
  async function writeRunner(dir) {
    try {
      for (const f of ["p2z_runner.py", "interleave.py", "ocr.swift", "setup_check.py"]) {
        const src = await readPackaged("content/" + f);
        if (!src) throw new Error("empty " + f);
        await Zotero.File.putContentsAsync(joinPath(dir, f), src);
      }
      return joinPath(dir, "p2z_runner.py");
    } catch (e) { LOG("runner write failed", e); return null; }
  }
  /** Python + runner script for a job directory, or a user-facing error. */
  async function prepareRunner(outDir) {
    const python = await findPython();
    if (!python) throw new Error("整篇翻译的运行环境还没有安装。\n请打开 Zotero 设置 → Verso → 「一键配置翻译环境」，等它装完再试（只需一次，约 5–15 分钟）。");
    const runner = await writeRunner(outDir);
    if (!runner) throw new Error("无法从插件包中读取翻译脚本 p2z_runner.py（插件 " + (env.version || "") + "）。请重新安装 Verso 插件后重试。");
    return { python, runner, interleave: joinPath(outDir, "interleave.py") };
  }
  /** Run the runner, feeding its "@@P {json}" lines to onEvent. */
  function runRunner(python, args, opts, onEvent) {
    let buf = "";
    return runProcess(python, args, Object.assign({}, opts, {
      onOutput: (s) => {
        buf += s;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const l = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (l.startsWith("@@P ")) { try { onEvent(JSON.parse(l.slice(4))); } catch (e) {} }
        }
      },
    }));
  }
  function engineFromTitle(title) {
    const m = String(title || "").match(/·\s*(.+)$/);
    return m ? m[1].trim() : "";
  }

  // ---- running whole-document translations, so they can be cancelled (progress window or item menu)
  const docJobs = new Map();
  let jobSeq = 0;
  function cancelError() { const e = new Error("已取消整篇翻译"); e.cancelled = true; return e; }
  // ---- one whole-document translation at a time (they are CPU- and quota-heavy); the rest wait in line
  const docQueue = [];
  let docRunning = 0;
  function docParallel() { return Math.max(1, Math.min(4, Number(pref("docParallel")) || 1)); }
  function showQueue() {
    docQueue.forEach((w, i) => { try { w.job.line.setText(tr("排队中 · 前面还有 {0} 篇", docRunning + i)); } catch (e) {} });
  }
  function docSlot(job) {
    if (docRunning < docParallel() && !docQueue.length) { docRunning++; return Promise.resolve(); }
    return new Promise((resolve, reject) => { docQueue.push({ job, resolve, reject }); showQueue(); });
  }
  function docSlotDone() {
    docRunning--;
    while (docRunning < docParallel() && docQueue.length) { const w = docQueue.shift(); docRunning++; w.resolve(); }
    showQueue();
  }
  function cancelJob(job) {
    if (!job || job.cancelled) return;
    job.cancelled = true;
    const qi = docQueue.findIndex((w) => w.job === job);
    if (qi >= 0) { docQueue.splice(qi, 1)[0].reject(cancelError()); showQueue(); }
    try { job.line.setText(tr("正在取消…")); } catch (e) {}
    try { job.proc && job.proc.kill(); } catch (e) { LOG("kill failed", e); }
  }
  function runningDocJobs() { return [...docJobs.values()].map((j) => ({ id: j.id, title: j.title, engine: j.engine })); }
  function cancelDocJobs(id) {
    for (const j of docJobs.values()) if (id == null || j.id === id) cancelJob(j);
  }
  /** Calls fn(window) once Zotero's progress popup whose text contains `marker` is open. Zotero keeps the
   *  popup's window private, so it is found among the open progressWindow.xhtml windows. */
  function onProgressWindow(marker, fn) {
    let tries = 0;
    const look = () => {
      try {
        const en = env.Services.wm.getEnumerator(null);
        while (en.hasMoreElements()) {
          const w = en.getNext();
          const doc = w.document;
          if (!doc || !/progressWindow\.xhtml$/.test(doc.documentURI || "") || doc.readyState !== "complete") continue;
          if (w._versoWired || !String(doc.documentElement.textContent || "").includes(marker)) continue;
          w._versoWired = true;
          fn(w);
          return;
        }
      } catch (e) { LOG("progress window lookup failed", e); }
      if (tries++ < 40) env.setTimeout(look, 150);
    };
    look();
  }
  /** Clicking the progress window asks whether to cancel. */
  function wireCancelClick(pw, job) {
    onProgressWindow(job.marker, (w) => {
      const doc = w.document;
      doc.documentElement.style.cursor = "pointer";
      doc.addEventListener("click", () => {
        if (job.cancelled || job.done) return;
        let ok = false;
        try { ok = env.Services.prompt.confirm(w, "Verso", tr("取消这次整篇翻译？\n已经翻译好的段落会保存在本地缓存里，下次重新翻译不会重复消耗额度。")); } catch (e) { ok = true; }
        if (ok) cancelJob(job);
      });
    });
  }

  async function translateDocument(item, window, engineArg, opts = {}) {
    const att = await originalPDF(item);
    if (!isPDF(att)) throw new Error("没找到 PDF 附件");
    const input = await att.getFilePathAsync();
    if (!input) throw new Error("PDF 文件不在本地（可能只在云端）");
    const engine = engineArg || pref("docEngine") || "google";
    if (!ENGINES[engine]) throw new Error("未知引擎：" + engine);
    const layout = docLayout(opts.layout);
    ensureTokens();

    const outDir = joinPath(tmpDir(), "clitrans-doc-" + uid());
    await Zotero.File.createDirectoryIfMissingAsync(outDir);
    const title = att.getField("title") || "PDF";
    const shortTitle = title.length > 40 ? title.slice(0, 38) + "…" : title;
    const pw = new Zotero.ProgressWindow({ closeOnClick: false });
    pw.changeHeadline(tr("整篇翻译 · {0} · {1}", engineLabel(engine), tr(LAYOUTS[layout].title)));
    const line = new pw.ItemProgress(null, shortTitle);
    line.setText(tr("启动 pdf2zh_next…（首次加载模型约 10–30 秒）"));
    const job = { id: ++jobSeq, title: shortTitle, engine, line, pw, proc: null, cancelled: false, done: false, itemID: att.id, parentID: att.parentItemID || null };
    job.marker = tr("点击此窗口可取消（任务 {0}）", job.id);
    pw.addDescription(job.marker + tr("；也可以右键条目 →「Verso：取消整篇翻译」"));
    pw.show();
    docJobs.set(job.id, job);
    wireCancelClick(pw, job);
    let slot = false;
    try {
      await docSlot(job);
      slot = true;
      if (job.cancelled) throw cancelError();
      line.setText(tr("启动 pdf2zh_next…（首次加载模型约 10–30 秒）"));
      return await runDocJob(job, { att, input, engine, layout, outDir, pw, line, opts });
    } catch (e) {
      if (job.cancelled) {
        try { line.setText(tr("已取消 · 已翻译的段落已缓存，重新翻译不会重复消耗额度")); pw.startCloseTimer(5000); } catch (e2) {}
        throw cancelError();
      }
      throw e;
    } finally {
      job.done = true;
      docJobs.delete(job.id);
      if (slot) docSlotDone();
    }
  }
  async function runDocJob(job, { att, input, engine, layout, outDir, pw, line, opts }) {
    const t0 = Date.now();
    const fail = (closeMs) => { if (job.cancelled) return; line.setError(); pw.startCloseTimer(closeMs); };
    // the process may start after the user already pressed cancel
    const onStart = (p) => { job.proc = p; if (job.cancelled) { try { p.kill(); } catch (e) {} } };

    let python, runner, interleave;
    try { ({ python, runner, interleave } = await prepareRunner(outDir)); } catch (e) { fail(6000); throw e; }
    if (job.cancelled) throw cancelError();

    let pct = 0, lastUI = 0, lastError = "", warn = "";
    const update = (ev) => {
      if (ev.p != null) pct = Math.max(pct, Math.min(99, Number(ev.p) || 0));
      const now = Date.now();
      if (now - lastUI < 400) return;
      lastUI = now;
      line.setProgress(pct);
      line.setText(formatProgress({ pct, stage: ev.stage, part: ev.part, parts: ev.parts, cur: ev.cur, tot: ev.tot, elapsedMs: now - t0 }));
    };
    resetDocStats();
    const model = engine === "codex" ? pref("codexModel") : engine === "claude" ? pref("claudeModel") : engine === "gemini" ? (geminiChannel() || "") + "/" + (geminiChannel() === "agy" ? agyModel() : geminiModel()) : engine === "deepseek" ? deepseekModel() : "";
    // every layout is built by interleave.py: the original is never re-typeset (no garbled formulas),
    // translated formulas are typeset, figure/table text is translated. pdf2zh_next's in-place mode
    // remains below only as a fallback (pref "inPlaceLayout").
    if (!pref("inPlaceLayout")) {
      line.setText(tr("启动…（加载版面识别模型约 5 秒）"));
      const stem = String(att.attachmentFilename || "document.pdf").replace(/\.pdf$/i, "");
      const out = joinPath(outDir, stem + "." + (pref("targetLang") || "zh-CN") + "." + LAYOUTS[layout].suffix + ".pdf");
      let done = null;
      const ri = await runRunner(python, [interleave, input, out, "--layout", layout].concat(opts.pages ? ["--pages", String(opts.pages)] : []), {
        workdir: outDir, onStart,
        timeoutMs: 3 * 60 * 60 * 1000,
        env: {
          CLITRANS_TRANSLATE_URL: bridgeBaseURL() + "/translate", CLITRANS_TOKEN: pref("bridgeToken"),
          CLITRANS_ENGINE: engine,
          CLITRANS_VISION: visionCapable(engine) && pref("visionFormulas") !== false ? "1" : "",
          CLITRANS_FIGURES: pref("translateFigures") === false ? "0" : "1",
          CLITRANS_CACHE_KEY: [engine, model, pref("glossary") || "", pref("targetLang") || "zh-CN", "i1",
            pref("skipReferences") !== false ? 1 : 0].join(":"),
        },
      }, (ev) => {
        if (ev.error) { lastError = ev.error; LOG("interleave error", ev.error); }
        else if (ev.done) done = ev;
        else update(ev);
      });
      if (job.cancelled) throw cancelError();
      if (ri.exitCode !== 0 || !done || !fileExists(out)) {
        line.setText(tr("失败"));
        fail(8000);
        throw new Error(LAYOUTS[layout].title + "生成失败（" + engineLabel(engine) + "，插件 " + (env.version || "") + "）：\n" + friendlyError(lastError || errText(ri)));
      }
      const added = await Zotero.Attachments.importFromFile({
        file: out, parentItemID: att.parentItemID || null, libraryID: att.libraryID,
        title: LAYOUTS[layout].title + " · " + engineLabel(engine),
      });
      line.setProgress(100);
      line.setText(tr("完成 · 用时 {0} · 已翻译 {1} 段", fmtDuration(Date.now() - t0), done.translated) +
        (done.errors ? tr(" · {0} 段翻译失败（保留原文）", done.errors) : ""));
      pw.startCloseTimer(done.errors ? 9000 : 4000);
      if (pref("openDualAfter")) { try { await Zotero.Reader.open(added.id); } catch (e) {} }
      return added;
    }
    const r = await runRunner(python, [runner, ...pdf2zhArgs({ input, outDir, engine, pages: opts.pages })], {
      workdir: outDir, onStart,
      timeoutMs: 3 * 60 * 60 * 1000,
      env: {
        CLITRANS_TRANSLATE_URL: bridgeBaseURL() + "/translate", CLITRANS_TOKEN: pref("bridgeToken"),
        CLITRANS_ENGINE: engine, CLITRANS_LAYOUT: layout,
        // translations are cached per text + this key; "g3" = guard rules version
        CLITRANS_CACHE_KEY: [engine, model, (pref("glossary") || "").length, "g3",
          pref("keepFormulaDense") !== false ? 1 : 0, pref("skipReferences") !== false ? 1 : 0].join(":"),
      },
    }, (ev) => {
      if (ev.error) { lastError = ev.error; LOG("pdf2zh error", ev.error, ev.details); }
      else if (ev.warn) { warn = ev.warn; LOG("runner warning", ev.warn); }
      else update(ev);
    });
    if (job.cancelled) throw cancelError();
    const pdfs = (await listPDFs(outDir)).filter((e) => e.path !== input);
    const mono = pdfs.find((e) => /\.mono\.pdf$/i.test(e.name));
    if (r.exitCode !== 0 || !mono) {
      line.setText(tr("失败"));
      fail(8000);
      throw new Error("整篇翻译失败（" + engineLabel(engine) + "，插件 " + (env.version || "") + "）：\n" + friendlyError(lastError || errText(r)));
    }
    const composed = layout === "mono" ? null
      : pdfs.find((e) => e.name.toLowerCase().endsWith("." + LAYOUTS[layout].suffix + ".pdf"));
    const parentItemID = att.parentItemID || null;
    const lbl = engineLabel(engine);
    let shown = null;
    if (composed) {
      shown = await Zotero.Attachments.importFromFile({
        file: composed.path, parentItemID, libraryID: att.libraryID, title: LAYOUTS[layout].title + " · " + lbl,
      });
    }
    const monoAtt = await Zotero.Attachments.importFromFile({
      file: mono.path, parentItemID, libraryID: att.libraryID, title: "译文 · " + lbl,
    });
    shown = shown || monoAtt;
    line.setProgress(100);
    const kept = keptSummary();
    line.setText(tr("完成 · 用时 {0}", fmtDuration(Date.now() - t0)) + (kept ? " · " + kept : "") +
      (layout !== "mono" && !composed ? tr(" · 双语排版生成失败，仅附加译文") + (warn ? "（" + warn.slice(0, 80) + "）" : "") : ""));
    pw.startCloseTimer(kept ? 9000 : 4000);
    if (shown && pref("openDualAfter")) { try { await Zotero.Reader.open(shown.id); } catch (e) {} }
    return shown;
  }

  /** Build another bilingual layout from the original PDF + an existing translated PDF. No translation. */
  async function relayoutDocument(item, window, layoutArg) {
    if (!item) throw new Error("没找到条目");
    const layout = docLayout(layoutArg);
    // every layout is rebuilt from the original; translated paragraphs come from the local cache
    if (!pref("inPlaceLayout")) return translateDocument(item, window, lastEngine(item), { layout });
    const mono = latestMono(item);
    if (!mono) return translateDocument(item, window, lastEngine(item), { layout });
    if (layout === "mono") { await Zotero.Reader.open(mono.id); return mono; }
    const orig = await originalPDF(item);
    if (!isPDF(orig)) throw new Error("没找到原文 PDF");
    const origPath = await orig.getFilePathAsync();
    const monoPath = await mono.getFilePathAsync();
    if (!origPath || !monoPath) throw new Error("原文或译文 PDF 不在本地（可能只在云端）");

    const outDir = joinPath(tmpDir(), "clitrans-doc-" + uid());
    await Zotero.File.createDirectoryIfMissingAsync(outDir);
    const { python, runner } = await prepareRunner(outDir);
    const stem = String(orig.attachmentFilename || "document.pdf").replace(/\.pdf$/i, "");
    const out = joinPath(outDir, stem + "." + (pref("targetLang") || "zh-CN") + "." + LAYOUTS[layout].suffix + ".pdf");
    const pw = new Zotero.ProgressWindow({ closeOnClick: true });
    pw.changeHeadline(tr("重新排版 · {0}", tr(LAYOUTS[layout].title)));
    const line = new pw.ItemProgress(null, tr("用已有译文生成，不重新翻译…"));
    pw.show();
    let lastError = "";
    const r = await runRunner(python, [runner, "--relayout", origPath, monoPath, layout, out],
      { workdir: outDir, timeoutMs: 10 * 60 * 1000 }, (ev) => { if (ev.error) lastError = ev.error; });
    if (r.exitCode !== 0 || !fileExists(out)) {
      line.setError();
      pw.startCloseTimer(6000);
      throw new Error("重新排版失败：" + (lastError || errText(r)).slice(-500));
    }
    const lbl = engineFromTitle(mono.getField("title"));
    const added = await Zotero.Attachments.importFromFile({
      file: out, parentItemID: orig.parentItemID || null, libraryID: orig.libraryID,
      title: LAYOUTS[layout].title + (lbl ? " · " + lbl : ""),
    });
    line.setProgress(100);
    line.setText(tr("完成 · 已附加到条目"));
    pw.startCloseTimer(3000);
    if (pref("openDualAfter")) { try { await Zotero.Reader.open(added.id); } catch (e) {} }
    return added;
  }

