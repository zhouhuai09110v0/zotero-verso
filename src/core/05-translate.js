  // ---- translation memo: selecting the same sentence again, or reopening a paragraph card, reuses the
  // answer instead of calling the engine again (seconds and quota). In memory only, latest 500 entries.
  const memo = new Map();
  const MEMO_MAX = 500;
  /** What makes two translations interchangeable. */
  function memoKey(kind, engine, text) {
    const model = { codex: "codexModel", claude: "claudeModel", deepseek: "deepseekModel", gemini: "geminiModel", openai: "openaiModel" }[engine];
    return [kind, engine, model ? pref(model) || "" : "", engine === "gemini" ? geminiChannel() || "" : engine === "openai" ? openaiBase() : "",
      pref("targetLang") || "", pref("targetLangName") || "", pref("glossary") || "", text].join("\u0001");
  }
  function memoGet(key) {
    if (!memo.has(key)) return undefined;
    const v = memo.get(key); memo.delete(key); memo.set(key, v); // most recently used last
    return v;
  }
  function memoSet(key, v) {
    memo.set(key, v);
    while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value);
  }
  async function memoized(key, fn, fresh) {
    if (!fresh) { const hit = memoGet(key); if (hit !== undefined) return hit; }
    const v = await fn();
    if (v != null && String(v).trim()) memoSet(key, v);
    return v;
  }

  async function translate(text, engine, { raw, fresh, onPartial } = {}) {
    text = raw ? String(text || "") : cleanSelection(text);
    if (!text.trim()) return text;
    engine = engine || defaultEngine();
    const tl = pref("targetLang") || "zh-CN";
    if (!ENGINES[engine]) throw new Error("未知引擎：" + engine);
    return memoized(memoKey("t", engine, text), () => {
      if (engine === "google") return translateGoogle(text, tl);
      const gl = glossaryForText(parseGlossary(pref("glossary")), text);
      return callLLM(engine, translatorSystemPrompt(pref("targetLangName") || "简体中文", gl), text, { onDelta: onPartial });
    }, fresh);
  }

  /** Pure: asks a model for a short dictionary entry of one English word. */
  function wordPrompt(langName) {
    const lang = langName || "简体中文";
    return "You are a concise English–" + lang + " dictionary for researchers. For the word given, list its common parts " +
      "of speech, at most three, one per line: the abbreviation (n. / v. / adj. / adv. / prep. / conj.), a space, then two to " +
      "four short " + lang + " senses separated by \"；\", the most common (and the academic one, if any) first. " +
      "Output only these lines: no phonetics, no examples, no explanations, no Markdown.";
  }
  /** One word: a dictionary entry ("n. 恢复力；韧性") instead of a bare translation. */
  async function translateWord(word, engine, { fresh, onPartial } = {}) {
    word = String(word || "").trim();
    engine = engine || defaultEngine();
    if (!ENGINES[engine]) throw new Error("未知引擎：" + engine);
    return memoized(memoKey("w", engine, word), () => {
      if (engine === "google") return translateGoogle(word, pref("targetLang") || "zh-CN", { dict: true });
      return callLLM(engine, wordPrompt(pref("targetLangName") || "简体中文"), word, { onDelta: onPartial });
    }, fresh);
  }
  /** Pure: [{ pos, text }] from a dictionary entry; lines without a part of speech keep pos "". */
  function parseSenses(text) {
    return String(text || "").split(/\n+/).map((l) => l.replace(/^[\s*•\-]+/, "").replace(/\*\*/g, "").trim()).filter(Boolean).slice(0, 6)
      .map((l) => {
        const m = l.match(/^((?:n|v|vt|vi|adj|adv|prep|conj|pron|int|det|art|num|abbr|aux|phr|pref|suf)\.)\s*(.+)$/i);
        return m ? { pos: m[1].toLowerCase(), text: m[2].trim() } : { pos: "", text: l };
      });
  }

  // ------------------------------------------- batched LLM translation (whole documents)
  function batchSystemPrompt(langName, glossary) {
    return translatorSystemPrompt(langName, glossary) +
      "\n\nThe input is a JSON object mapping ids to text segments from one academic paper. " +
      "Translate every segment independently and return ONLY a JSON object with exactly the same ids " +
      "mapping to the translations — no code fences, no comments. Copy placeholders and markup such as " +
      "{v1}, {{1}}, <b>…</b>, <style id='1'>…</style> unchanged: each one of a segment must appear in its " +
      "translation exactly once, at the place the formula or styled word belongs. " +
      "If a segment needs no translation (formula, code, name, reference), return it unchanged.";
  }
  function parseBatchResult(text) {
    let t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a < 0 || b <= a) throw new Error("模型没有返回 JSON");
    const obj = JSON.parse(t.slice(a, b + 1));
    const out = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === "string") out[String(k)] = v;
    return out;
  }
  const BATCH_LIMITS = {
    codex: { items: 40, chars: 9000 },
    claude: { items: 40, chars: 9000 },
    gemini: { items: 40, chars: 9000 },
    deepseek: { items: 40, chars: 9000 },
    openai: { items: 30, chars: 7000 },
  };
  const queues = {};
  function enqueueBatch(engine, text) {
    const q = queues[engine] || (queues[engine] = { items: [], chars: 0, timer: null });
    return new Promise((resolve, reject) => {
      q.items.push({ text, resolve, reject });
      q.chars += text.length;
      const lim = BATCH_LIMITS[engine];
      if (q.items.length >= lim.items || q.chars >= lim.chars) flushBatch(engine);
      else if (!q.timer) q.timer = env.setTimeout(() => flushBatch(engine), 600);
    });
  }
  function flushBatch(engine) {
    const q = queues[engine];
    if (!q) return;
    if (q.timer) { env.clearTimeout(q.timer); q.timer = null; }
    const items = q.items.splice(0);
    q.chars = 0;
    if (items.length) runBatch(engine, items).catch((e) => LOG("batch error", e));
  }
  async function runBatch(engine, items, depth = 0) {
    const langName = pref("targetLangName") || "简体中文";
    const all = items.map((i) => i.text).join("\n");
    const sys = batchSystemPrompt(langName, glossaryForText(parseGlossary(pref("glossary")), all));
    const input = {};
    items.forEach((it, i) => (input[String(i + 1)] = it.text));
    let result = {};
    try {
      result = parseBatchResult(await callLLM(engine, sys, JSON.stringify(input, null, 1)));
    } catch (e) {
      if (items.length > 1 && depth < 2) {
        const mid = Math.ceil(items.length / 2);
        await Promise.all([runBatch(engine, items.slice(0, mid), depth + 1), runBatch(engine, items.slice(mid), depth + 1)]);
        return;
      }
      items.forEach((it) => it.reject(e));
      return;
    }
    const missing = [];
    items.forEach((it, i) => {
      const v = result[String(i + 1)];
      if (typeof v === "string" && v.trim()) it.resolve(v);
      else missing.push(it);
    });
    if (missing.length) {
      if (depth < 2) await runBatch(engine, missing, depth + 1);
      else missing.forEach((it) => it.resolve(it.text));
    }
  }
  // ---------------------------------------- segment guards (whole-document translation)
  // pdf2zh_next keeps a paragraph's original typesetting when the "translation" equals the source.
  // So for segments that cannot survive translation (formula-heavy proofs, merged reference lists,
  // broken fragments, or output whose placeholders got damaged) we hand the source text back.
  const PH_RE = /\{\s*v\s*\d+\s*\}|<\s*style\s+id\s*=\s*'\s*\d+\s*'\s*>|<\s*\/\s*style\s*>/g;
  const NON_LATIN_RE = /[Ѐ-ӿ぀-ヿ㐀-鿿가-힯]/;
  function normalizePlaceholders(t) {
    return String(t == null ? "" : t)
      .replace(/[｛{]\s*[vV]\s*(\d+)\s*[｝}]/g, "{v$1}")
      .replace(/<\s*style\s+id\s*=\s*["'‘’“”]\s*(\d+)\s*["'‘’“”]\s*>/gi, "<style id='$1'>")
      .replace(/<\s*\/\s*style\s*>/gi, "</style>");
  }
  function placeholderList(text) {
    return (String(text).match(PH_RE) || []).map((p) => p.replace(/\s+/g, "")).sort();
  }
  function placeholdersIntact(src, out) {
    const a = placeholderList(src), b = placeholderList(out);
    return a.length === b.length && a.every((p, i) => p === b[i]);
  }
  function proseWords(text) {
    return String(text).replace(PH_RE, " ").match(/[A-Za-z]{3,}/g) || [];
  }
  /** A proof or derivation: more formulas than words, or sub/superscripts that the PDF parser split off
   *  as loose letters right after a formula ("{v5}t , {v6}b"). Re-typesetting such a paragraph scrambles
   *  the math, so it is better left exactly as printed. */
  function isFormulaDense(text) {
    if (NON_LATIN_RE.test(text)) return false;
    const t = String(text);
    const n = (t.match(/\{\s*v\s*\d+\s*\}/g) || []).length;
    if (n >= 6 && proseWords(t).length < n) return true;
    return (t.match(/\{\s*v\s*\d+\s*\}[b-z] /g) || []).length >= 2;
  }
  /** One bibliography entry, or several merged into one block by the layout parser. */
  function isReferenceLike(text) {
    const t = String(text).trim();
    const years = (t.match(/\((?:19|20)\d{2}[a-z]?\)/g) || []).length +
      (t.match(/,\s*(?:19|20)\d{2}[a-z]?\./g) || []).length;
    const vols = (t.match(/\b\d+\s*\(\d+(?:[\/–-]\d+)?\)\s*[,:]\s*\d+/g) || []).length;
    const marks = (t.match(/\b(?:Working paper|Ph\.D\. thesis|eds?\.|doi\.org|https?:\/\/)/gi) || []).length;
    if (years >= 3 && vols >= 2) return true;
    const startsLikeEntry = /^(?:\[\d+\]\s*)?[A-Z][A-Za-z'’\-]+,?\s+(?:[A-Z]{1,3}\b|[A-Z]\.)/.test(t);
    return startsLikeEntry && t.length < 700 && years >= 1 && (vols >= 1 || marks >= 1);
  }
  /** A stray piece of a line ("ycara", "{v1}S", "(C.1)") — nothing meaningful to translate. */
  function isFragment(text) {
    const t = String(text).replace(PH_RE, "").trim();
    if (NON_LATIN_RE.test(t) || t.length >= 30) return false;
    if (!/[A-Za-z]/.test(t)) return true;                 // "(C.1)", "37(4)"
    if (/^[a-z][^\s]{0,6}$/.test(t)) return true;         // "etail.", "ycara": the tail of a split word
    return !/[A-Za-z]{4,}/.test(t);                       // "{v1}S", "K (2009) Sh"
  }
  /** U+FFFD / private-use glyphs: the PDF has no Unicode mapping for them (often math minus/relations).
   *  Re-typesetting such a paragraph prints "�", so the in-place layouts keep it as printed. */
  const GARBLED_RE = /[\uFFFD\uE000-\uF8FF]/;
  function segmentGuard(text) {
    if (GARBLED_RE.test(String(text).replace(PH_RE, ""))) return "garbled";
    if (isFragment(text)) return "fragment";
    if (pref("skipReferences") !== false && isReferenceLike(text)) return "refs";
    if (pref("keepFormulaDense") !== false && isFormulaDense(text)) return "formula";
    return null;
  }
  function strictPlaceholderPrompt(langName, glossary) {
    return translatorSystemPrompt(langName, glossary) +
      "\nThe text contains placeholders: {v1}, {v2}… stand for formulas and <style id='1'>…</style> wraps " +
      "formatted words. Every placeholder of the input must appear in your output exactly once and " +
      "unchanged — never add, drop, renumber, merge or translate one. Put each where the formula belongs " +
      "in the translated sentence.";
  }

  const docStats = { total: 0, formula: 0, refs: 0, fragment: 0, broken: 0, garbled: 0 };
  function resetDocStats() { for (const k of Object.keys(docStats)) docStats[k] = 0; }
  function keptSummary() {
    const kept = docStats.formula + docStats.refs + docStats.fragment + docStats.broken + docStats.garbled;
    if (!kept) return "";
    const parts = [];
    if (docStats.formula) parts.push("公式密集 " + docStats.formula);
    if (docStats.refs) parts.push("参考文献 " + docStats.refs);
    if (docStats.broken) parts.push("占位符损坏 " + docStats.broken);
    if (docStats.garbled) parts.push("含无法识别字符 " + docStats.garbled);
    if (docStats.fragment) parts.push("碎片 " + docStats.fragment);
    return "保留原文 " + kept + " 段（" + parts.join("、") + "）";
  }

  const freeLimits = { google: 6 };
  const freeActive = {};
  async function translateSegmentRaw(text, engine) {
    if (engine === "google") {
      const max = freeLimits[engine];
      while ((freeActive[engine] || 0) >= max) await sleep(50);
      freeActive[engine] = (freeActive[engine] || 0) + 1;
      try {
        for (let attempt = 0; ; attempt++) {
          try { return await translate(text, engine, { raw: true, fresh: true }); }
          catch (e) {
            if (attempt >= 2) throw e;
            await sleep(1000 * 2 ** attempt);
          }
        }
      } finally { freeActive[engine]--; }
    }
    if (!BATCH_LIMITS[engine]) throw new Error("未知引擎：" + engine);
    return enqueueBatch(engine, text);
  }
  // ------------------------- vision: paragraph images → translation with LaTeX formulas (GPT / Claude / Gemini)
  // Rebuilding fractions and scripts from PDF glyph positions is guesswork; a multimodal model reads
  // the formula from the picture of the paragraph and writes it as LaTeX, which interleave.py typesets.
  function visionPrompt(langName, glossary) {
    let p =
      "You are a professional academic translator. You are given images of paragraphs from one academic " +
      "paper, labelled [1], [2], … in the order the images are attached. Translate each paragraph into " +
      langName + ". Rules:\n" +
      "- Write EVERY mathematical expression (variables, sub/superscripts, fractions, equations, sets) in LaTeX " +
      "inside $...$, exactly as printed in the image, e.g. $V_i^{FG}=\\frac{\\beta_i}{16}\\left(\\alpha-\\frac{c}{\\beta_i}\\right)^2$. " +
      "A displayed equation on its own line goes inside $$...$$ (with its number, e.g. $$x=y \\qquad (3)$$) and stays at the " +
      "same place in the sentence as in the image: the translated words before it, then the equation, then the words after it " +
      "(e.g. \"…，满足 $$…$$ 其中…\"). Never move an equation to the end or drop it.\n" +
      "- Use only standard math LaTeX (\\frac, ^, _, \\left( \\right), Greek letters, \\max, \\arg\\max, \\overset, \\mathbb, \\mathrm). No \\begin environments.\n" +
      "- Keep citations, numbers and labels such as (i), (ii), Lemma 2 unchanged. Translate only what is in the image.\n" +
      "- Plain text only: no Markdown (no *, **, #, bullet lists), no notes or explanations.\n" +
      "- Output format, nothing else: for each paragraph a line \"@@@ N\" (N = its label number) followed by its translation.";
    if (glossary && glossary.length) {
      p += "\nUse this glossary strictly (source → target):\n" + glossary.map(([a, b]) => "- " + a + " → " + b).join("\n");
    }
    return p;
  }
  function figurePrompt(langName, glossary) {
    let p =
      "You are given the image of a figure from an academic paper. List every distinct piece of text in it " +
      "that a reader needs: panel titles, axis titles, legend entries, labels and annotations. Skip pure numbers " +
      "(axis ticks) and list text that repeats only once. For each, output exactly one line:\n" +
      "<text as printed> => <translation into " + langName + ">\n" +
      "Write every mathematical symbol or expression in LaTeX inside $...$ on BOTH sides, exactly as printed " +
      "(e.g. $K/\\alpha_t$, $\\Gamma_b^*$, $d_t^*$). Output nothing else.";
    if (glossary && glossary.length) {
      p += "\nUse this glossary strictly (source → target):\n" + glossary.map(([a, b]) => "- " + a + " → " + b).join("\n");
    }
    return p;
  }
  function parseVisionResult(text) {
    const out = {};
    const parts = String(text || "").split(/^\s*@@@\s*(\d+)\s*$/m);
    for (let i = 1; i + 1 < parts.length; i += 2) {
      const v = parts[i + 1].trim();
      if (v) out[parts[i]] = v;
    }
    return out;
  }
  const visionQueues = {};  // engine -> { items, timer }
  function enqueueVision(image, text, engine) {
    engine = engine || "codex";
    const q = visionQueues[engine] || (visionQueues[engine] = { items: [], timer: null });
    return new Promise((resolve, reject) => {
      q.items.push({ image, text, resolve, reject });
      if (q.items.length >= 4) flushVision(engine);
      else if (!q.timer) q.timer = env.setTimeout(() => flushVision(engine), 800);
    });
  }
  function flushVision(engine) {
    const q = visionQueues[engine];
    if (!q) return;
    if (q.timer) { env.clearTimeout(q.timer); q.timer = null; }
    const items = q.items.splice(0);
    if (items.length) runVisionBatch(items, 0, engine).catch((e) => LOG("vision batch error", e));
  }
  async function runVisionBatch(items, depth = 0, engine = "codex") {
    const all = items.map((i) => i.text).join("\n");
    const sys = visionPrompt(pref("targetLangName") || "简体中文", glossaryForText(parseGlossary(pref("glossary")), all));
    const user = items.map((it, i) => "[" + (i + 1) + "] (text extracted from the PDF, formulas may be garbled — trust the image): " +
      String(it.text || "").slice(0, 3000)).join("\n\n");
    let result;
    try {
      result = parseVisionResult(await callVision(engine, sys, user, items.map((i) => i.image)));
    } catch (e) {
      if (items.length > 1 && depth < 1) {
        await Promise.all(items.map((it) => runVisionBatch([it], depth + 1, engine)));
        return;
      }
      items.forEach((it) => it.reject(e));
      return;
    }
    const missing = [];
    items.forEach((it, i) => {
      const v = result[String(i + 1)];
      if (v) it.resolve(v);
      else missing.push(it);
    });
    if (missing.length && depth < 1) await Promise.all(missing.map((it) => runVisionBatch([it], depth + 1, engine)));
    else missing.forEach((it) => it.reject(new Error("模型没有返回这一段")));
  }

  /** Translation entry point used by pdf2zh_next and the 逐段对照 builder (one segment per HTTP request).
   *  mode "interleave": the original stays visible above the translation, so formula-heavy text is
   *  translated too and a translation with imperfect placeholders is still better than none. */
  async function translateSegment(text, engine, mode) {
    if (!text || !text.trim()) return text;
    const inter = mode === "interleave";
    if (!inter) docStats.total++;
    const why = inter
      ? (isFragment(text) ? "fragment" : pref("skipReferences") !== false && isReferenceLike(text) ? "refs" : null)
      : segmentGuard(text);
    if (why) { if (!inter) docStats[why]++; return text; }
    let out = normalizePlaceholders(await translateSegmentRaw(text, engine));
    if (placeholdersIntact(text, out)) return out;
    if (ENGINES[engine] && ENGINES[engine].llm) {
      try {
        const gl = glossaryForText(parseGlossary(pref("glossary")), text);
        out = normalizePlaceholders(await callLLM(engine, strictPlaceholderPrompt(pref("targetLangName") || "简体中文", gl), text));
        if (placeholdersIntact(text, out)) return out;
      } catch (e) { LOG("placeholder retry failed", e); }
    }
    if (inter) return out;
    docStats.broken++;
    return text;
  }

