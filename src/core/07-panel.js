  // ------------------------------------------------- translate panel (shared UI)
  const UI = { ink: "#1C1B19", red: "#D8432E", teal: "#0F6E6E", tealSoft: "#E4F1EE", tealText: "#0B4A4A" };
  const THEMES = {
    dark: { fg: "#FFFFFF", sub: "rgba(255,255,255,.62)", line: "rgba(255,255,255,.26)", onBg: "#FFFFFF", onFg: UI.ink, accent: UI.red, mono: "#8FD3C8" },
    teal: { fg: UI.tealText, sub: "rgba(11,74,74,.66)", line: "rgba(15,110,110,.34)", onBg: UI.teal, onFg: "#FFFFFF", accent: UI.teal, mono: UI.teal },
    // the paragraph card when Zotero / the system is in dark mode
    tealDark: { fg: "#D6EFEA", sub: "rgba(214,239,234,.62)", line: "rgba(120,200,190,.32)", onBg: "#3BA89D", onFg: "#0C1F1D", accent: "#3BA89D", card: "#15302D", mono: "#7FD6CB" },
  };
  function prefersDark(doc) {
    try { return !!doc.defaultView.matchMedia("(prefers-color-scheme: dark)").matches; } catch (e) { return false; }
  }
  /** Card text size from the setting: small / normal / large / extra large. */
  function cardFontSize() { return { s: 13, l: 16, xl: 18 }[pref("cardFontSize")] || 14.5; }

  // ---- single words: phonetics and English definitions under the translation (dictionaryapi.dev, free)
  /** Pure */
  function isSingleWord(text) { return /^[A-Za-z][A-Za-z'’-]{1,29}$/.test(String(text || "").trim()); }
  /** Pure: { phonetic, meanings: [{ pos, defs }] } from the Free Dictionary API, or null. */
  function parseDictionary(d) {
    if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { return null; } }
    const entries = Array.isArray(d) ? d : [];
    if (!entries.length) return null;
    const phonetic = entries.map((e) => e.phonetic || ((e.phonetics || []).find((p) => p && p.text) || {}).text).find(Boolean) || "";
    const byPos = new Map();
    for (const e of entries) for (const m of e.meanings || []) {
      if (!m || !m.partOfSpeech) continue;
      const list = byPos.get(m.partOfSpeech) || [];
      for (const x of m.definitions || []) if (x && x.definition && list.length < 2) list.push(String(x.definition).trim());
      byPos.set(m.partOfSpeech, list);
    }
    const meanings = [...byPos].filter(([, defs]) => defs.length).slice(0, 3).map(([pos, defs]) => ({ pos, defs }));
    return meanings.length || phonetic ? { phonetic, meanings } : null;
  }
  const dictCache = new Map();
  async function lookupWord(word) {
    word = String(word).trim().toLowerCase();
    if (dictCache.has(word)) return dictCache.get(word);
    let out = null;
    try {
      const x = await Zotero.HTTP.request("GET", "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word),
        { responseType: "json", timeout: 6000, errorDelayIntervals: [], errorDelayMax: 0 });
      out = parseDictionary(x.response);
    } catch (e) { /* not in the dictionary, or offline: the translation is enough */ }
    dictCache.set(word, out);
    return out;
  }
  const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";
  /** A dictionary entry as rows: the part of speech in the accent colour, then the senses. */
  function renderSenses(doc, text, T) {
    const box = doc.createElement("div");
    for (const { pos, text: t } of parseSenses(text)) {
      const row = doc.createElement("div");
      if (pos) {
        const p = doc.createElement("span");
        p.textContent = pos;
        p.style.cssText = "font-family:" + MONO + ";font-size:.9em;color:" + T.mono + ";margin-right:.5em;";
        row.appendChild(p);
      }
      row.appendChild(doc.createTextNode(t));
      box.appendChild(row);
    }
    return box;
  }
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
      "font-size:" + cardFontSize() + "px;line-height:1.7;max-height:280px;overflow:auto;white-space:pre-wrap;" +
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
    // one English word: a dictionary card — the word and its phonetics, senses by part of speech, an English definition
    const wordMode = pref("wordLookup") !== false && isSingleWord(source);
    const head = doc.createElement("div"), defs = doc.createElement("div");
    if (wordMode) {
      const fs = cardFontSize();
      head.style.cssText = "display:flex;align-items:baseline;flex-wrap:wrap;gap:0 .6em;margin-bottom:5px;";
      const w = doc.createElement("span");
      w.textContent = String(source).trim();
      w.style.cssText = "font-size:" + Math.round(fs * 1.4) + "px;font-weight:700;line-height:1.3;user-select:text;-moz-user-select:text;";
      const ph = doc.createElement("span");
      ph.style.cssText = "font-family:" + MONO + ";font-size:" + Math.round(fs * 0.95) + "px;color:" + T.mono + ";";
      head.append(w, ph);
      defs.style.cssText = "font-family:" + MONO + ";font-size:" + Math.max(11, Math.round(fs * 0.82)) + "px;line-height:1.6;color:" + T.sub + ";margin-top:8px;";
      lookupWord(source).then((dict) => {
        if (!dict) return;
        ph.textContent = dict.phonetic || "";
        const many = dict.meanings.length > 1;
        for (const m of dict.meanings.slice(0, 2)) {
          const d = doc.createElement("div");
          d.textContent = (many ? (POS_ABBR[m.pos] || m.pos) + " " : "") + m.defs[0];
          defs.appendChild(d);
        }
      });
    }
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
        if (text == null) text = wordMode ? await translateWord(source, eng, { onPartial: partial }) : await translate(source, eng, { onPartial: partial });
        if (seq !== runSeq) return;
        const clean = String(text).replace(/<\/?(?:sup|sub|b|i|em|strong|span|p|br)\b[^>]*>/gi, "").trim();
        current = { engine: eng, text: clean };
        loader.style.display = "none";
        result.textContent = "";
        if (wordMode) result.appendChild(renderSenses(doc, clean, T));
        else if (viaImage || splitMath(clean).some((x) => x.t !== "text")) result.appendChild(renderAnswer(doc, clean));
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

    // ---- compare: with 对比 on, another engine's translation is added below instead of replacing
    let compare = false;
    const compared = new Set();
    const compareBox = doc.createElement("div");
    const runCompare = async (eng) => {
      if (eng === current.engine || compared.has(eng)) return;
      compared.add(eng);
      const b = engineBtns[eng];
      if (b) { b.style.borderStyle = "dashed"; b.style.borderColor = T.onBg; }
      const block = doc.createElement("div");
      block.style.cssText = "margin-top:8px;padding-top:7px;border-top:1px dashed " + T.line + ";";
      const head = doc.createElement("div");
      head.style.cssText = "font-size:11.5px;color:" + T.sub + ";margin-bottom:3px;";
      head.textContent = tr("{0} 翻译中…", engineLabel(eng));
      const body = doc.createElement("div");
      body.style.cssText = "font-size:" + cardFontSize() + "px;line-height:1.7;white-space:pre-wrap;word-break:break-word;user-select:text;-moz-user-select:text;";
      block.append(head, body);
      compareBox.appendChild(block);
      const t0 = Date.now();
      try {
        const onPartial = (s) => { body.textContent = s.replace(/\*\*/g, ""); };
        const text = String(await (wordMode ? translateWord(source, eng, { onPartial }) : translate(source, eng, { onPartial }))).trim();
        if (wordMode) { body.textContent = ""; body.appendChild(renderSenses(doc, text, T)); }
        else if (splitMath(text).some((x) => x.t !== "text")) { body.textContent = ""; body.appendChild(renderAnswer(doc, text)); } else body.textContent = text;
        head.textContent = engineLabel(eng) + " · " + ((Date.now() - t0) / 1000).toFixed(1) + "s";
      } catch (e) {
        head.textContent = engineLabel(eng);
        body.textContent = "⚠️ " + ((e && e.message) || e);
      }
    };
    for (const k of Object.keys(ENGINES).filter((e) => e !== "openai" || openaiConfigured())) {
      engineBtns[k] = mkPill(doc, ENGINES[k].label, () => (compare && current.text ? runCompare(k) : run(k)));
      foot.appendChild(engineBtns[k]);
    }
    const cmp = mkPill(doc, tr("对比"), () => {
      compare = !compare;
      cmp.style.background = compare ? T.onBg : "transparent";
      cmp.style.color = compare ? T.onFg : T.sub;
      if (!compare) { compareBox.replaceChildren(); compared.clear(); for (const b of Object.values(engineBtns)) b.style.borderStyle = "solid"; paint(current.engine); }
    });
    cmp.title = tr("打开后，再点其他引擎会把它的译文加在下面，方便比较");
    cmp.style.borderColor = T.line;
    cmp.style.color = T.sub;
    foot.appendChild(cmp);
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

    root.append(...(wordMode ? [head, result, loader, defs] : [result, loader]), compareBox, foot);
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

