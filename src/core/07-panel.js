  // ------------------------------------------------- translate panel (shared UI)
  const UI = { ink: "#1C1B19", red: "#D8432E", teal: "#0F6E6E", tealSoft: "#E4F1EE", tealText: "#0B4A4A" };
  const THEMES = {
    dark: { fg: "#FFFFFF", sub: "rgba(255,255,255,.62)", line: "rgba(255,255,255,.26)", onBg: "#FFFFFF", onFg: UI.ink, accent: UI.red },
    teal: { fg: UI.tealText, sub: "rgba(11,74,74,.66)", line: "rgba(15,110,110,.34)", onBg: UI.teal, onFg: "#FFFFFF", accent: UI.teal },
  };
  function anim(el, frames, opts) {
    try { return el.animate(frames, opts); } catch (e) { return null; }
  }
  function mkPill(doc, label, onClick) {
    const b = doc.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "font:500 12px/1.4 system-ui,sans-serif;padding:3px 10px;border-radius:999px;border:1px solid transparent;" +
      "background:transparent;color:inherit;cursor:pointer;white-space:nowrap;margin:0;min-width:0;" +
      "appearance:none;-moz-appearance:none;";
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(b); });
    b.addEventListener("mousedown", (e) => e.stopPropagation());
    return b;
  }
  /** Translation text + engine pills + copy / save-to-note. Used by the selection popup ("dark") and the
   *  paragraph card ("teal"). */
  function buildTranslatePanel(doc, { source, attachmentID, pageLabel, engine, auto, theme, onClose, qa, vision, note }) {
    const T = THEMES[theme] || THEMES.dark;
    const root = doc.createElement("div");
    root.style.cssText = "font-family:system-ui,sans-serif;text-align:left;color:" + T.fg + ";";
    const result = doc.createElement("div");
    result.style.cssText =
      "font-size:14.5px;line-height:1.7;max-height:280px;overflow:auto;white-space:pre-wrap;" +
      "word-break:break-word;user-select:text;-moz-user-select:text;cursor:text;";
    const loader = doc.createElement("div");
    loader.style.cssText = "display:none;padding:5px 0 3px;";
    [100, 92, 58].forEach((wd, i) => {
      const bar = doc.createElement("div");
      bar.style.cssText = "height:9px;border-radius:5px;margin-bottom:8px;width:" + wd + "%;background:" + T.line + ";";
      anim(bar, [{ opacity: 0.35 }, { opacity: 1 }, { opacity: 0.35 }], { duration: 1100, iterations: Infinity, delay: i * 160 });
      loader.appendChild(bar);
    });
    const foot = doc.createElement("div");
    foot.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:9px;";
    const status = doc.createElement("span");
    status.style.cssText = "font-size:11.5px;color:" + T.sub + ";margin-right:4px;white-space:nowrap;";
    const acts = doc.createElement("div"); // status + actions wrap to the next line together
    acts.style.cssText = "display:flex;gap:5px;align-items:center;margin-left:auto;";

    let current = { engine: null, text: "" };
    let runSeq = 0; // only the latest click may update the panel
    const engineBtns = {};
    const paint = (eng) => {
      for (const [k, b] of Object.entries(engineBtns)) {
        const on = k === eng;
        b.style.background = on ? T.onBg : "transparent";
        b.style.color = on ? T.onFg : T.fg;
        b.style.borderColor = on ? T.onBg : T.line;
      }
    };
    const run = async (eng) => {
      const seq = ++runSeq;
      paint(eng);
      result.textContent = "";
      loader.style.display = "block";
      status.textContent = tr("{0} 翻译中…", engineLabel(eng)) + (ENGINES[eng].cli ? tr("约需几秒") : "");
      const t0 = Date.now();
      // GPT writes the answer bit by bit: show it as it comes
      let streamed = false;
      const partial = (t) => {
        if (seq !== runSeq || !t) return;
        if (!streamed) { streamed = true; loader.style.display = "none"; status.textContent = tr("{0} 生成中…", engineLabel(eng)); }
        result.textContent = t.replace(/\*\*/g, ""); // bold markers: rendered once the answer is complete
      };
      try {
        // paragraphs with formulas: the extracted text has lost fractions and scripts, so a vision engine
        // translates from a picture of the printed paragraph and writes the math as LaTeX (rendered below)
        let viaImage = false, text = null;
        if (vision && pref("paraVisionFormulas") !== false && visionCapable(eng) && looksMathy(source)) {
          // a memoized answer needs no new snapshot
          const img = memoGet(memoKey("v", eng, source)) !== undefined ? "memo"
            : await vision.snapshot().catch((e) => { LOG("snapshot failed", e); return null; });
          if (img) {
            try {
              text = await memoized(memoKey("v", eng, source), () => callVision(eng, paraVisionPrompt(pref("targetLangName") || "简体中文",
                glossaryForText(parseGlossary(pref("glossary")), source)), "Extracted text (formulas may be garbled — trust the image):\n" + source, [img], { onDelta: partial }));
              viaImage = true;
            } catch (e) { LOG("vision translation failed, falling back to text", e); }
          }
        }
        if (text == null) text = await translate(source, eng, { onPartial: partial });
        if (seq !== runSeq) return;
        const clean = String(text).replace(/<\/?(?:sup|sub|b|i|em|strong|span|p|br)\b[^>]*>/gi, "").trim();
        current = { engine: eng, text: clean };
        loader.style.display = "none";
        result.textContent = "";
        if (viaImage || splitMath(clean).some((x) => x.t !== "text")) result.appendChild(renderAnswer(doc, clean));
        else result.textContent = clean;
        if (!streamed) anim(result, [{ opacity: 0, transform: "translateY(5px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" });
        status.textContent = "Verso · " + engineLabel(eng) + (viaImage ? tr(" · 看图") : "") + " · " + ((Date.now() - t0) / 1000).toFixed(1) + "s" + (note ? " · " + note : "");
      } catch (e) {
        if (seq !== runSeq) { LOG(e); return; }
        loader.style.display = "none";
        status.textContent = "";
        result.textContent = "⚠️ " + (e && e.message ? e.message : e);
        LOG(e);
      }
    };

    for (const k of Object.keys(ENGINES).filter((e) => e !== "openai" || openaiConfigured())) {
      engineBtns[k] = mkPill(doc, ENGINES[k].label, () => run(k));
      foot.appendChild(engineBtns[k]);
    }
    paint(null);
    acts.appendChild(status);
    const copy = mkPill(doc, tr("复制"), (b) => {
      if (!current.text) return;
      try { Zotero.Utilities.Internal.copyTextToClipboard(current.text); b.textContent = tr("已复制 ✓"); } catch (e) {}
    });
    copy.style.borderColor = T.line;
    const save = mkPill(doc, tr("存入笔记"), async (b) => {
      if (!current.text) return;
      try {
        await saveToNote({ attachmentID, source: cleanSelection(source), translation: current.text, engine: current.engine, pageLabel });
        b.textContent = tr("已存入 ✓");
        anim(b, [{ transform: "scale(1)" }, { transform: "scale(1.12)" }, { transform: "scale(1)" }], { duration: 320 });
      } catch (e) { b.textContent = tr("失败"); LOG(e); }
    });
    save.style.background = T.accent;
    save.style.borderColor = T.accent;
    save.style.color = "#FFFFFF";
    if (qa && pref("qaEnabled") !== false) {
      let qp = null;
      const askBtn = mkPill(doc, tr("问 AI"), () => {
        if (!qp) {
          qp = buildQAPanel(doc, { theme, attachmentID, pageLabel,
            ctx: async () => Object.assign({}, await qa.context(), { paragraph: source, translation: current.text }) });
          root.appendChild(qp.root);
          anim(qp.root, [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }], { duration: 200 });
          askBtn.textContent = tr("收起问答");
          qp.focus();
        } else {
          const hide = qp.root.style.display !== "none";
          qp.root.style.display = hide ? "none" : "";
          askBtn.textContent = hide ? tr("问 AI") : tr("收起问答");
          if (!hide) qp.focus();
        }
      });
      askBtn.title = tr("就这一段向大模型提问（GPT / Claude / Gemini / DeepSeek）");
      askBtn.style.borderColor = T.accent;
      askBtn.style.color = T.accent;
      askBtn.style.fontWeight = "600";
      acts.appendChild(askBtn);
    }
    acts.append(copy, save);
    foot.appendChild(acts);
    if (onClose) {
      const x = mkPill(doc, "✕", onClose);
      x.title = tr("收起");
      x.style.padding = "3px 7px";
      acts.appendChild(x);
    }

    root.append(result, loader, foot);
    if (auto) run(ENGINES[engine] ? engine : defaultEngine());
    return { root, run };
  }

  // ------------------------------------------------------- reader popup
  function buildPopup(event) {
    const { reader, doc, params, append } = event;
    const source = params && params.annotation && params.annotation.text;
    if (!source || !source.trim()) return;
    const panel = buildTranslatePanel(doc, {
      source, attachmentID: reader.itemID, pageLabel: params.annotation.pageLabel,
      engine: defaultEngine(), auto: !!pref("autoTranslate"), theme: "dark",
    });
    panel.root.style.cssText +=
      "box-sizing:border-box;width:360px;max-width:360px;padding:13px 15px 11px;margin:6px 0 2px;" +
      "border-radius:12px;background:" + UI.ink + ";box-shadow:0 8px 22px rgba(0,0,0,.30);";
    append(panel.root);
    anim(panel.root, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
  }

