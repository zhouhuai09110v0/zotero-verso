  // -------------------------------------------------------------- google
  function parseGoogleResponse(json) {
    if (!Array.isArray(json) || !Array.isArray(json[0])) throw new Error("Google 返回格式无法识别");
    return json[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : "")).join("");
  }
  function chunkText(text, max) {
    const chunks = [];
    let rest = String(text);
    while (rest.length > max) {
      let cut = Math.max(rest.lastIndexOf(". ", max), rest.lastIndexOf("。", max), rest.lastIndexOf("\n", max));
      if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
      if (cut <= 0) cut = max;
      chunks.push(rest.slice(0, cut + 1));
      rest = rest.slice(cut + 1);
    }
    if (rest) chunks.push(rest);
    return chunks;
  }
  const POS_ABBR = { noun: "n.", verb: "v.", adjective: "adj.", adverb: "adv.", preposition: "prep.", conjunction: "conj.",
    pronoun: "pron.", interjection: "int.", exclamation: "int.", determiner: "det.", article: "art.", numeral: "num.",
    abbreviation: "abbr.", prefix: "pref.", suffix: "suf.", "auxiliary verb": "aux.", phrase: "phr." };
  /** Pure: Google's dictionary block (dt=bd) as lines "n. 恢复力；韧性；弹性", or "" when it has none. */
  function parseGoogleDict(json) {
    const bd = Array.isArray(json) && Array.isArray(json[1]) ? json[1] : [];
    return bd.filter((e) => Array.isArray(e) && typeof e[0] === "string" && Array.isArray(e[1]) && e[1].length)
      .slice(0, 4)
      .map((e) => (POS_ABBR[e[0].toLowerCase()] || e[0] + ".") + " " + e[1].slice(0, 4).join("；"))
      .join("\n");
  }
  async function translateGoogle(text, tl, { dict } = {}) {
    const parts = [];
    for (const chunk of chunkText(text, 4000)) {
      const url = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&hl=en&tl=" +
        encodeURIComponent(tl) + "&dt=t" + (dict ? "&dt=bd" : "");
      // Google answers a rate-limited network with a redirect to its "sorry" captcha page (HTTP 429).
      // Zotero would retry that for a long time, which looked like "nothing happens": fail fast instead.
      const blocked = () => new Error("Google 暂时拒绝了当前网络的请求（触发了人机验证）。过一会儿再试，或直接点 GPT / Claude / Gemini。");
      let xhr;
      try {
        xhr = await Zotero.HTTP.request("POST", url, {
          body: "q=" + encodeURIComponent(chunk),
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          responseType: "json",
          timeout: 10000,
          errorDelayIntervals: [],
          errorDelayMax: 0,
        });
      } catch (e) {
        const st = e && (e.status || (e.xmlhttp && e.xmlhttp.status));
        const at = (e && e.xmlhttp && e.xmlhttp.responseURL) || "";
        if (st === 429 || st === 403 || /\/sorry\//.test(at)) throw blocked();
        if (/timed? ?out|timeout/i.test(String((e && e.message) || e))) throw new Error("Google 翻译超时（10 秒没有响应）。检查网络，或直接点 GPT / Claude / Gemini。");
        throw e;
      }
      let data = xhr.response;
      if (typeof data === "string") { try { data = JSON.parse(data); } catch (e) { throw blocked(); } }
      if (!Array.isArray(data)) throw blocked();
      if (dict) { const d = parseGoogleDict(data); if (d) return d; }
      parts.push(parseGoogleResponse(data));
    }
    return parts.join("");
  }

  // --------------------------------------------------------------- gemini
  // Two channels: a Google AI Studio API key (fast, no CLI start-up), or a local Gemini CLI.
  function sleep(ms) { return new Promise((r) => env.setTimeout(r, ms)); }
  function geminiModel() { return (pref("geminiModel") || "gemini-3.5-flash-lite").trim(); }
  function parseGeminiResponse(d) {
    if (typeof d === "string") d = JSON.parse(d);
    const cand = d && Array.isArray(d.candidates) ? d.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    const text = parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("").trim();
    if (text) return text;
    const why = (cand && cand.finishReason) || (d && d.promptFeedback && d.promptFeedback.blockReason) || "";
    throw new Error("Gemini 没有返回内容" + (why ? "（" + why + "）" : ""));
  }
  let geminiActive = 0;
  async function callGeminiAPI(system, user, images, opts) {
    const key = secret("geminiApiKey");
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(geminiModel()) + ":generateContent";
    const parts = [];
    for (const img of images || []) parts.push({ inlineData: { mimeType: "image/png", data: await fileBase64(img) } });
    parts.push({ text: user });
    const body = { contents: [{ role: "user", parts }], generationConfig: { temperature: 0.2 } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    while (geminiActive >= 4) await sleep(50);
    geminiActive++;
    try {
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        let x;
        try {
          x = await Zotero.HTTP.request("POST", url, {
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            responseType: "json", timeout: (opts && opts.timeoutMs) || 120000,
          });
        } catch (e) {
          lastErr = e;
          const status = e && e.status;
          if (status === 429 || status >= 500) { await sleep(1500 * 2 ** attempt); continue; }
          let detail = "";
          try { const r = e.xmlhttp && e.xmlhttp.response; detail = (r && r.error && r.error.message) || ""; } catch (e2) {}
          throw new Error("Gemini 调用失败" + (status ? "（" + status + "）" : "") + "：" +
            (detail || (e && e.message) || e).toString().slice(0, 300));
        }
        return parseGeminiResponse(x.response);
      }
      throw new Error("Gemini 暂时不可用（限流或服务端错误）：" + ((lastErr && (lastErr.status || lastErr.message)) || lastErr));
    } finally { geminiActive--; }
  }
  // ------------------------------------------------------------- deepseek
  // OpenAI-compatible chat API (api.deepseek.com), reachable from mainland China without a VPN.
  // Thinking mode is on by default there; translation does not need it, so it is switched off (faster,
  // cheaper). deepseek-flash also reads images (formulas / figures); deepseek-v4-pro does not.
  function deepseekModel() { return (pref("deepseekModel") || "deepseek-flash").trim(); }
  function deepseekBase() { return (pref("deepseekBaseURL") || "https://api.deepseek.com").trim().replace(/\/+$/, ""); }
  function deepseekCanSee() { return /flash/i.test(deepseekModel()); }
  /** Pure: request body for a chat completion with optional base64 PNGs. */
  function buildDeepSeekBody(model, system, user, imagesB64) {
    const messages = [];
    if (system) messages.push({ role: "system", content: system });
    const content = imagesB64 && imagesB64.length
      ? [{ type: "text", text: user }].concat(imagesB64.map((b) => ({ type: "image_url", image_url: { url: "data:image/png;base64," + b } })))
      : user;
    messages.push({ role: "user", content });
    return { model, messages, thinking: { type: "disabled" }, temperature: 0.2, stream: false };
  }
  /** Pure: the answer text, or a readable error. */
  function parseDeepSeekResponse(d) {
    if (typeof d === "string") d = JSON.parse(d);
    const ch = d && Array.isArray(d.choices) ? d.choices[0] : null;
    const text = ch && ch.message && typeof ch.message.content === "string" ? ch.message.content.trim() : "";
    if (text) return text;
    throw new Error("DeepSeek 没有返回内容" + (ch && ch.finish_reason ? "（" + ch.finish_reason + "）" : ""));
  }
  /** Pure: DeepSeek's HTTP status → what the user should do. */
  function deepseekErrorText(status, detail) {
    const why = { 400: "请求格式不被接受", 401: "API Key 无效，请检查设置里的 DeepSeek API Key",
      402: "账户余额不足，请到 platform.deepseek.com 充值", 422: "参数不被接受（检查模型名是否正确）",
      429: "请求太频繁，已达到限速", 500: "DeepSeek 服务器内部错误", 503: "DeepSeek 服务器繁忙" }[status];
    return "DeepSeek 调用失败" + (status ? "（" + status + "）" : "") + "：" + (why || "") + (detail ? (why ? " · " : "") + String(detail).slice(0, 200) : "");
  }
  let deepseekActive = 0;
  async function callDeepSeek(system, user, images, opts) {
    const key = secret("deepseekApiKey");
    if (!key) throw new Error("DeepSeek 未配置：请在 Zotero 设置 → Verso 里填写 DeepSeek API Key（在 platform.deepseek.com 申请）");
    const b64 = [];
    for (const img of images || []) b64.push(await fileBase64(img));
    const body = buildDeepSeekBody(deepseekModel(), system, user, b64);
    while (deepseekActive >= 8) await sleep(50);
    deepseekActive++;
    try {
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        let x;
        try {
          x = await Zotero.HTTP.request("POST", deepseekBase() + "/chat/completions", {
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
            responseType: "json", timeout: (opts && opts.timeoutMs) || 180000, errorDelayIntervals: [], errorDelayMax: 0,
          });
        } catch (e) {
          lastErr = e;
          const status = e && e.status;
          if (status === 429 || status === 500 || status === 503) { await sleep(1500 * 2 ** attempt); continue; }
          let detail = "";
          try { const r = e.xmlhttp && e.xmlhttp.response; detail = (r && r.error && r.error.message) || ""; } catch (e2) {}
          if (!status) throw new Error("DeepSeek 连接失败：" + String((e && e.message) || e).slice(0, 160) + "。请检查网络（DeepSeek 在国内可直连，不需要 VPN）。");
          throw new Error(deepseekErrorText(status, detail));
        }
        return parseDeepSeekResponse(x.response);
      }
      throw new Error(deepseekErrorText(lastErr && lastErr.status, "重试多次仍失败，请稍后再试"));
    } finally { deepseekActive--; }
  }

  // ------------------------------------------------- custom engine: any OpenAI-compatible API
  // Qwen, Kimi, Zhipu GLM, SiliconFlow, Volcano Ark, OpenRouter… or a model running on this computer
  // (Ollama, LM Studio). Presets only fill in the address; "List models" shows what the key can use.
  const OPENAI_PRESETS = {
    qwen: { name: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", site: "bailian.console.aliyun.com" },
    kimi: { name: "Kimi", base: "https://api.moonshot.cn/v1", site: "platform.moonshot.cn" },
    glm: { name: "智谱 GLM", base: "https://open.bigmodel.cn/api/paas/v4", site: "open.bigmodel.cn" },
    siliconflow: { name: "硅基流动", base: "https://api.siliconflow.cn/v1", site: "cloud.siliconflow.cn" },
    ark: { name: "火山方舟", base: "https://ark.cn-beijing.volces.com/api/v3", site: "console.volcengine.com/ark" },
    openrouter: { name: "OpenRouter", base: "https://openrouter.ai/api/v1", site: "openrouter.ai" },
    ollama: { name: "Ollama", base: "http://localhost:11434/v1", local: true },
    lmstudio: { name: "LM Studio", base: "http://localhost:1234/v1", local: true },
  };
  function openaiBase() { return String(pref("openaiBaseURL") || "").trim().replace(/\/+$/, "").replace(/\/chat\/completions$/, ""); }
  function openaiModel() { return String(pref("openaiModel") || "").trim(); }
  function openaiLabel() {
    const own = String(pref("openaiName") || "").trim();
    const preset = OPENAI_PRESETS[pref("openaiPreset")];
    return own || (preset ? tr(preset.name) : tr("自定义"));
  }
  function openaiConfigured() { return !!(openaiBase() && openaiModel()); }
  /** Pure: a local server (Ollama, LM Studio) needs no key. */
  function isLocalURL(url) { return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(url || "")); }
  /** Pure: OpenAI chat-completions body, optional base64 PNGs; `extra` adds provider switches. */
  function buildChatBody(model, system, user, imagesB64, extra) {
    const messages = [];
    if (system) messages.push({ role: "system", content: system });
    const content = imagesB64 && imagesB64.length
      ? [{ type: "text", text: user }].concat(imagesB64.map((b) => ({ type: "image_url", image_url: { url: "data:image/png;base64," + b } })))
      : user;
    messages.push({ role: "user", content });
    return Object.assign({ model, messages, temperature: 0.2, stream: false }, extra || {});
  }
  /** Pure: what an HTTP error from an OpenAI-compatible API means for the user. */
  function openaiErrorText(name, status, detail) {
    const why = { 400: "请求格式不被接受（检查模型名）", 401: "API Key 无效", 403: "没有权限使用这个模型", 404: "接口地址或模型名不对",
      402: "账户余额不足", 422: "参数不被接受（检查模型名）", 429: "请求太频繁或额度用完", 500: "服务器内部错误", 502: "服务器暂时不可用",
      503: "服务器繁忙" }[status];
    return tr("{0} 调用失败", name) + (status ? "（" + status + "）" : "") + "：" + (why ? tr(why) : "") + (detail ? (why ? " · " : "") + String(detail).slice(0, 200) : "");
  }
  let openaiActive = 0;
  async function callOpenAI(system, user, images, opts) {
    const base = openaiBase(), model = openaiModel(), name = openaiLabel();
    if (!base || !model) throw new Error(tr("自定义模型未配置：请在 Zotero 设置 → Verso →「引擎」里填写接口地址和模型名"));
    const key = secret("openaiApiKey");
    if (!key && !isLocalURL(base)) throw new Error(tr("{0} 需要 API Key：请在 Zotero 设置 → Verso →「引擎」里填写", name));
    const b64 = [];
    for (const img of images || []) b64.push(await fileBase64(img));
    const body = buildChatBody(model, system, user, b64);
    const headers = { "Content-Type": "application/json" };
    if (key) headers.Authorization = "Bearer " + key;
    while (openaiActive >= 4) await sleep(50);
    openaiActive++;
    try {
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        let x;
        try {
          x = await Zotero.HTTP.request("POST", base + "/chat/completions", {
            body: JSON.stringify(body), headers, responseType: "json", timeout: (opts && opts.timeoutMs) || 180000, errorDelayIntervals: [], errorDelayMax: 0,
          });
        } catch (e) {
          lastErr = e;
          const status = e && e.status;
          if (status === 429 || status === 500 || status === 502 || status === 503) { await sleep(1500 * 2 ** attempt); continue; }
          let detail = "";
          try { const r = e.xmlhttp && e.xmlhttp.response; detail = (r && r.error && (r.error.message || r.error)) || ""; } catch (e2) {}
          if (!status) throw new Error(tr("{0} 连接失败：", name) + String((e && e.message) || e).slice(0, 160) +
            (isLocalURL(base) ? tr("。请确认本机的模型程序（Ollama / LM Studio）正在运行。") : tr("。请检查网络和接口地址。")));
          throw new Error(openaiErrorText(name, status, typeof detail === "string" ? detail : JSON.stringify(detail)));
        }
        return parseOpenAIResponse(x.response, name);
      }
      throw new Error(openaiErrorText(name, lastErr && lastErr.status, tr("重试多次仍失败，请稍后再试")));
    } finally { openaiActive--; }
  }
  /** Pure: the answer of a chat completion (reasoning models may wrap thoughts in <think>…</think>). */
  function parseOpenAIResponse(d, name) {
    if (typeof d === "string") d = JSON.parse(d);
    const ch = d && Array.isArray(d.choices) ? d.choices[0] : null;
    let text = ch && ch.message && typeof ch.message.content === "string" ? ch.message.content : "";
    text = text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, "").trim();
    if (text) return text;
    throw new Error(tr("{0} 没有返回内容", name || "API") + (ch && ch.finish_reason ? "（" + ch.finish_reason + "）" : ""));
  }

  /** Pure: [{id, description}] from DeepSeek's /models or Gemini's models.list response. */
  function parseModelList(engine, d) {
    if (typeof d === "string") d = JSON.parse(d);
    if (engine === "deepseek" || engine === "openai")
      return (d && Array.isArray(d.data) ? d.data : []).filter((m) => m && m.id).map((m) => ({ id: String(m.id), description: m.owned_by || "" }));
    return (d && Array.isArray(d.models) ? d.models : [])
      .filter((m) => m && m.name && (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent")))
      .map((m) => ({ id: String(m.name).replace(/^models\//, ""), description: m.displayName || "" }))
      .filter((m) => /gemini/i.test(m.id) && !/embedding|aqa|imagen|veo|tts|live|image-generation/i.test(m.id));
  }
  /** Models the API key can use (DeepSeek, the Gemini API or the custom engine). */
  async function listApiModels(engine) {
    const key = secret(engine === "deepseek" ? "deepseekApiKey" : engine === "openai" ? "openaiApiKey" : "geminiApiKey");
    const label = engine === "deepseek" ? "DeepSeek" : engine === "openai" ? openaiLabel() : "Gemini";
    if (engine === "openai" && !openaiBase()) throw new Error(tr("请先填写接口地址"));
    if (!key && !(engine === "openai" && isLocalURL(openaiBase()))) throw new Error(tr("请先填写 {0} API Key", label));
    const url = engine === "deepseek" ? deepseekBase() + "/models" : engine === "openai" ? openaiBase() + "/models"
      : "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000";
    const headers = engine === "gemini" ? { "x-goog-api-key": key } : key ? { Authorization: "Bearer " + key } : {};
    let x;
    try {
      x = await Zotero.HTTP.request("GET", url, { headers, responseType: "json", timeout: 20000, errorDelayIntervals: [], errorDelayMax: 0 });
    } catch (e) {
      const st = e && e.status;
      if (engine === "deepseek" && st) throw new Error(deepseekErrorText(st));
      throw new Error(label + " 模型列表读取失败" + (st ? "（" + st + "）" : "") + "：" +
        (st === 400 || st === 401 || st === 403 ? "API Key 无效或没有权限" : String((e && e.message) || e).slice(0, 160)));
    }
    const models = parseModelList(engine, x.response);
    if (!models.length) throw new Error(label + " 没有返回可用的模型");
    return models.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  function buildGeminiArgs(dropped) {
    const a = [];
    const model = geminiModel();
    if (model) a.push("-m", model);
    if (!dropped.has("-o")) a.push("-o", "text");
    // -p forces non-interactive mode; its text is appended to what we pipe on stdin
    a.push("-p", "Follow the instructions above exactly and output only the result.");
    return a;
  }
  async function callGeminiCLI(system, user, opts) {
    const bin = resolveTool("gemini");
    if (!bin) throw new Error("Gemini 未配置：请登录 Antigravity（自带 agy 命令行），或在设置里填写 Gemini API Key");
    return withCliSlot(async () => {
      const stdin = (system ? system + "\n\n----- INPUT -----\n" : "") + user + "\n";
      const r = await runWithFlagFallback(
        bin, (d) => buildGeminiArgs(d), ["-o"],
        { stdin, workdir: tmpDir(), timeoutMs: (opts && opts.timeoutMs) || (Number(pref("cliTimeoutSec")) || 180) * 1000, proxy: true },
      );
      if (r.exitCode !== 0) throw new Error("Gemini CLI 调用失败：" + errText(r) + await netHint(r.stderr + r.stdout + errText(r), "Gemini（Google）"));
      return r.stdout.trim();
    });
  }
  // Antigravity CLI ("agy"): Google's CLI for personal accounts (Gemini CLI's free tier moved there).
  function agyModel() { return (pref("agyModel") || "gemini-3.8-flash-low").trim(); }
  function buildAgyArgs(prompt) {
    const a = ["-p=" + prompt, "--disable-slash-commands", "--sandbox", "--output-format", "text"];
    const model = agyModel();
    if (model) a.push("--model", model);
    const t = Number(pref("cliTimeoutSec")) || 180;
    a.push("--print-timeout", t + "s");
    return a;
  }
  async function callAgy(system, user, images, opts) {
    const bin = resolveTool("agy");
    if (!bin) throw new Error("找不到 Antigravity CLI（agy）");
    return withCliSlot(async () => {
      let pics = "";
      const dirs = new Set();
      if (images && images.length) {
        // agy's print mode takes no inline images: its agent opens the PNG files itself
        pics = "\n\nThe images, in order (open EVERY one with your file viewing tool before answering; " +
          "do not guess from the extracted text):\n" + images.map((p, i) => "[" + (i + 1) + "] " + p).join("\n");
        for (const p of images) dirs.add(String(p).replace(/[\\/][^\\/]*$/, ""));
      }
      let prompt = (system ? system + pics + "\n\n----- INPUT -----\n" : pics) + user;
      let promptFile = null;
      if (IS_WIN) {
        // Windows: the prompt carries text from the PDF, and agy may only be startable through cmd.exe, which
        // re-parses its command line (quotes + & | ^ % in a crafted PDF could run commands — "BatBadBut").
        // So the prompt never goes on the command line there: agy reads it from a file. (This also avoids
        // Windows' ~32k command-line limit.)
        promptFile = joinPath(tmpDir(), "clitrans-agy-" + uid() + ".txt");
        await Zotero.File.putContentsAsync(promptFile, prompt);
        dirs.add(tmpDir());
        prompt = "Read the file " + promptFile + " with your file viewing tool. It contains your complete instructions " +
          "and input. Follow those instructions exactly and output only the result they ask for.";
      }
      const args = buildAgyArgs(prompt);
      for (const d of dirs) args.push("--add-dir", d);
      const r = await runProcess(bin, args, {
        workdir: tmpDir(), timeoutMs: (opts && opts.timeoutMs) || ((Number(pref("cliTimeoutSec")) || 180) + 15) * 1000, proxy: true,
      });
      if (promptFile) { try { await IOUtils.remove(promptFile); } catch (e) {} }
      const out = String(r.stdout || "").trim();
      if (r.exitCode !== 0 || !out) throw new Error("Gemini（agy）调用失败：" + errText(r) + await netHint(r.stderr + r.stdout + errText(r), "Gemini（Google）"));
      return out;
    });
  }
  /** Which Gemini channel is in use: API key > Antigravity CLI > Gemini CLI. */
  function geminiChannel() {
    if (secret("geminiApiKey")) return "api";
    if (resolveTool("agy")) return "agy";
    if (resolveTool("gemini")) return "cli";
    return null;
  }
  function callGemini(system, user, images, opts) {
    const ch = geminiChannel();
    if (ch === "api") return callGeminiAPI(system, user, images, opts);
    if (ch === "agy") return callAgy(system, user, images, opts);
    if (images && images.length) throw new Error("Gemini CLI 渠道不支持看图，请改用 Antigravity（agy）或 API Key");
    return callGeminiCLI(system, user, opts);
  }
  /** PNG bytes → base64 (for Claude / Gemini image input). */
  async function fileBase64(path) {
    const bytes = await IOUtils.read(path);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const b64 = typeof btoa === "function" ? btoa : Zotero.getMainWindow().btoa.bind(Zotero.getMainWindow());
    return b64(bin);
  }

