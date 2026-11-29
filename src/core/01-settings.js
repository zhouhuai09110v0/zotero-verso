  // ---------------------------------------------------------------- prefs
  function pref(name) { return Zotero.Prefs.get(PREF + name); }
  function setPref(name, v) { return Zotero.Prefs.set(PREF + name, v); }

  // ----------------------------------------------------------- interface language
  // The Chinese text is the key; content/i18n.js maps it to English. Missing entries stay Chinese.
  const EN = env.i18n || {};
  function uiLang() {
    const p = pref("uiLanguage");
    if (p === "zh" || p === "en") return p;
    let loc = "";
    try { loc = Zotero.locale || ""; } catch (e) {}
    return !loc || /^zh/i.test(loc) ? "zh" : "en";
  }
  /** Interface text in the chosen language; "{0}", "{1}" are filled with the extra arguments. */
  function tr(text, ...args) {
    let out = uiLang() === "en" && EN[text] != null ? EN[text] : text;
    if (args.length) out = out.replace(/\{(\d+)\}/g, (m, i) => (args[i] != null ? String(args[i]) : m));
    return out;
  }
  /** Translates a DOM subtree (the settings page) in place: text nodes and label-like attributes. */
  function localizeTree(root) {
    if (!root || uiLang() !== "en") return 0;
    let n = 0;
    const doc = root.ownerDocument || root;
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const raw = node.data, key = raw.trim();
      if (key && EN[key] != null) { node.data = raw.replace(key, EN[key]); n++; }
    }
    for (const el of root.querySelectorAll("[label],[placeholder],[description],[tooltiptext],[title]")) {
      for (const a of ["label", "placeholder", "description", "tooltiptext", "title"]) {
        const v = el.getAttribute(a);
        if (v && EN[v] != null) { el.setAttribute(a, EN[v]); n++; }
      }
    }
    return n;
  }

  // ------------------------------------------------------------ API keys
  // Kept in Zotero's login manager (stored encrypted, like Firefox's saved passwords) instead of as plain
  // text in prefs.js. Reads come from an in-memory copy; keys saved by older versions are moved at start-up.
  const SECRET_NAMES = ["deepseekApiKey", "geminiApiKey", "openaiApiKey"];
  const SECRET_HOST = "chrome://verso";
  const secretCache = new Map();
  function loginManager() { try { return (env.Services && env.Services.logins) || null; } catch (e) { return null; } }
  function findLogin(name) {
    const lm = loginManager();
    if (!lm) return null;
    try { return lm.findLogins(SECRET_HOST, null, name)[0] || null; } catch (e) { LOG("login lookup failed", e); return null; }
  }
  function secret(name) {
    if (!secretCache.has(name)) { const l = findLogin(name); secretCache.set(name, l ? l.password : ""); }
    return String(secretCache.get(name) || pref(name) || "").trim(); // the pref: not moved yet, or no login manager
  }
  /** Saves an API key; "logins" when it went to the login manager, "prefs" when that was not usable. */
  async function setSecret(name, value) {
    if (!SECRET_NAMES.includes(name)) throw new Error("unknown key " + name);
    value = String(value || "").trim();
    const lm = loginManager();
    if (lm) {
      try {
        const old = findLogin(name);
        if (old) lm.removeLogin(old);
        if (value) {
          const LoginInfo = Components.Constructor("@mozilla.org/login-manager/loginInfo;1", Components.interfaces.nsILoginInfo, "init");
          const info = new LoginInfo(SECRET_HOST, null, name, "Verso", value, "", "");
          if (lm.addLoginAsync) await lm.addLoginAsync(info); else lm.addLogin(info);
        }
        secretCache.set(name, value);
        if (pref(name)) setPref(name, "");
        return "logins";
      } catch (e) { LOG("login manager not usable, keeping the key in prefs", e); }
    }
    secretCache.set(name, value);
    setPref(name, value);
    return "prefs";
  }
  async function migrateSecrets() {
    const moved = [];
    for (const name of SECRET_NAMES) {
      const v = String(pref(name) || "").trim();
      if (v && (await setSecret(name, v)) === "logins") moved.push(name);
    }
    if (moved.length) LOG("moved to the login manager:", moved.join(", "));
    return moved;
  }

  function randomToken() {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let s = "zt-";
    for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  function ensureTokens() {
    if (!pref("bridgeToken")) setPref("bridgeToken", randomToken());
  }

  // ------------------------------------------------------------ glossary
  /** "source = target" per line; also accepts tab, "→", "," as separators. */
  function parseGlossary(text) {
    const out = [];
    for (let line of String(text || "").split(/\r?\n/)) {
      line = line.trim();
      if (!line || line.startsWith("#")) continue;
      // explicit separators win; a comma only separates when none of them is present,
      // so "trade credit, bank credit = …" keeps its comma in the source term
      const m = line.match(/^(.+?)\s*(?:=|→|->|\t)\s*(.+)$/) || line.match(/^(.+?)\s*(?:,|，)\s*(.+)$/);
      if (m && m[1].trim() && m[2].trim()) out.push([m[1].trim(), m[2].trim()]);
    }
    return out;
  }
  function glossaryForText(entries, text) {
    if (!text) return entries;
    const low = String(text).toLowerCase();
    return entries.filter(([s]) => low.includes(s.toLowerCase()));
  }
  function csvCell(s) {
    s = String(s);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function glossaryToCSV(entries, tgtLang) {
    const rows = ["source,target,tgt_lng"];
    for (const [s, t] of entries) rows.push([s, t, tgtLang].map(csvCell).join(","));
    return rows.join("\n") + "\n";
  }

  // ------------------------------------------------------------- prompts
  /** Pure: translate one paragraph from its printed image, formulas as LaTeX. */
  function paraVisionPrompt(langName, glossary) {
    return translatorSystemPrompt(langName, glossary) +
      "\n\nAn image of the paragraph exactly as printed in the PDF is attached, together with the text extracted from " +
      "it; the extracted text often loses fractions, subscripts, superscripts and symbols. Read the formulas from the " +
      "image. Translate the prose; write every formula, variable and symbol in LaTeX — inline as $…$, a displayed " +
      "equation on its own line as $$…$$. Keep labels such as (A1) or equation numbers. Output only the translation.";
  }
  function translatorSystemPrompt(langName, glossary) {
    let p =
      "You are a professional academic translator. Translate the text the user gives you into " +
      langName +
      ". Keep the meaning exact and natural for academic readers; keep numbers, citations, " +
      "variable names and math unchanged. Output ONLY the translation — no explanations, " +
      "no quotation marks, no preface, no notes.";
    if (glossary && glossary.length) {
      p += "\nUse this glossary strictly (source → target):\n" +
        glossary.map(([s, t]) => "- " + s + " → " + t).join("\n");
    }
    return p;
  }
  function cleanSelection(text) {
    // join hyphenated line breaks and single newlines from PDF extraction
    return String(text || "")
      .replace(/-\n(?=[a-z])/g, "")
      .replace(/\s*\n\s*/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

