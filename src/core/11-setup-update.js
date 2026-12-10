  // ------------------------------------------------------------ one-click setup (macOS / Windows / Linux)
  const PYPI_MIRROR = "https://pypi.tuna.tsinghua.edu.cn/simple";
  const PY_MIRROR = "https://registry.npmmirror.com/-/binary/python-build-standalone";
  function setupEnv(withPythonMirror) {
    const e = {};
    if (pref("useMirror")) {
      e.UV_DEFAULT_INDEX = PYPI_MIRROR;
      e.UV_INDEX_URL = PYPI_MIRROR;  // older uv
      if (withPythonMirror) e.UV_PYTHON_INSTALL_MIRROR = PY_MIRROR;
    }
    return e;
  }
  // A proxy that is configured but not running (Clash / v2rayN / an accelerator was closed while the system
  // proxy or HTTP(S)_PROXY stayed set) refuses every connection: uv says "tunnel error … os error 10061",
  // Python says "ProxyError". Setup then retries the download without any proxy.
  const PROXY_FAIL = new RegExp([
    "tunnel error", "ProxyError", "proxy error", "Unable to connect to proxy", "Cannot connect to proxy",
    "Tunnel connection failed", "os error 10061", "WinError 10061", "积极拒绝", "actively refused",
    "Failed to connect to (127\\.0\\.0\\.1|localhost) port",
    "\\[Errno (61|111)\\] Connection refused", // httpx (BabelDOC font / model download) on macOS / Linux
  ].join("|"), "i");
  function isProxyFailure(text) { return PROXY_FAIL.test(String(text || "")); }
  // NO_PROXY=* also covers the Windows system proxy (registry) that uv / Python would otherwise pick up
  const NO_PROXY_ENV = { NO_PROXY: "*", no_proxy: "*", HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "",
    http_proxy: "", https_proxy: "", all_proxy: "" };
  let bypassProxy = false; // true once a download only worked without the proxy; reset at every setup
  const PROXY_DETECTED = "检测到代理连接失败：系统代理或环境变量里设置了代理，但对应的软件（如 Clash、v2rayN、加速器）没有在运行。改为不经代理、直接连接重试…";
  const PROXY_HELP = "不经代理直接连接也失败了。\n· 如果你的网络必须走代理才能上网：请先打开代理软件，再重试；\n" +
    "· 如果不需要代理：" + (IS_WIN ? "Windows 设置 → 网络和 Internet → 代理，关闭「使用代理服务器」" : "关闭系统设置里的网络代理") +
    "，并删除环境变量 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY，然后重启 Zotero。";
  function withNoProxy(opts) { return Object.assign({}, opts, { env: Object.assign({}, opts.env, NO_PROXY_ENV) }); }
  /** One setup command; on a dead proxy it is retried once without any proxy (opts.directArgs replace args). */
  async function runStep(cmd, args, log, opts = {}) {
    if (bypassProxy) return runStepOnce(cmd, opts.directArgs || args, log, withNoProxy(opts));
    try { return await runStepOnce(cmd, args, log, opts); } catch (e) {
      if (!isProxyFailure(e && e.message)) throw e;
      log("\n" + PROXY_DETECTED);
      bypassProxy = true;
      try { return await runStepOnce(cmd, opts.directArgs || args, log, withNoProxy(opts)); } catch (e2) {
        throw new Error(((e2 && e2.message) || e2) + "\n\n" + PROXY_HELP);
      }
    }
  }
  async function runStepOnce(cmd, args, log, opts = {}) {
    log("\n$ " + String(cmd).split(/[\\/]/).pop() + " " + args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" "));
    let last = 0;
    const r = await runProcess(cmd, args, Object.assign({
      workdir: tmpDir(), timeoutMs: 45 * 60 * 1000,
      onOutput: (s) => {  // uv/pip progress bars redraw constantly: show at most a few lines per second
        const now = Date.now();
        const lines = String(s).split(/\r|\n/).map((x) => x.trim()).filter(Boolean);
        if (lines.length && now - last > 300) { last = now; log(lines[lines.length - 1].slice(0, 200)); }
      },
    }, opts));
    if (r.exitCode !== 0) throw new Error(String(cmd).split(/[\\/]/).pop() + " 失败：" + errText(r));
    return r;
  }
  async function installUv(log) {
    if (IS_WIN) {
      const ps = joinPath(envVar("SystemRoot") || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const cmd = (direct) => ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
        (direct ? "[System.Net.WebRequest]::DefaultWebProxy = $null; " : "") + "irm https://astral.sh/uv/install.ps1 | iex"];
      await runStep(ps, cmd(false), log, { directArgs: cmd(true) });
    } else {
      await runStep("/bin/sh", ["-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"], log);
    }
    launchCache.clear();
    const uv = resolveTool("uv");
    if (!uv) throw new Error("uv 安装后仍未找到。请手动安装 uv（https://docs.astral.sh/uv/）后重试。");
    return uv;
  }
  /** Run setup_check.py with the environment's Python; returns its JSON report. */
  async function checkPython(python, warmup, log) {
    const dir = joinPath(tmpDir(), "clitrans-setup");
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const src = await readPackaged("content/setup_check.py");
    const script = joinPath(dir, "setup_check.py");
    await Zotero.File.putContentsAsync(script, src);
    const run = (direct) => runProcess(python, [script].concat(warmup ? ["--warmup"] : []), {
      workdir: dir, timeoutMs: (warmup ? 30 : 2) * 60 * 1000, env: direct ? NO_PROXY_ENV : undefined,
      onOutput: log ? (s) => { const l = String(s).trim().split("\n").pop(); if (l && !l.startsWith("@@S")) log(l.slice(0, 200)); } : undefined,
    });
    const parse = (r) => { const m = String(r.stdout).match(/^@@S (.+)$/m); return m ? JSON.parse(m[1]) : null; };
    let r = await run(bypassProxy), st = parse(r);
    if (warmup && !bypassProxy && isProxyFailure((st && st.asset_error) || errText(r))) {
      if (log) log("\n" + PROXY_DETECTED);
      bypassProxy = true;
      r = await run(true); st = parse(r);
      if (st && st.asset_error && isProxyFailure(st.asset_error)) st.asset_error += "\n" + PROXY_HELP;
    }
    if (!st) throw new Error("环境检查失败：" + errText(r));
    return st;
  }
  /** Everything 整篇翻译 needs: uv → pdf2zh_next (Python 3.12) → extras → font + layout model. */
  async function setupEnvironment(log) {
    log = log || (() => {});
    const t0 = Date.now();
    bypassProxy = false;
    log("== 1/4 安装工具 uv" + (pref("useMirror") ? "（使用国内镜像）" : ""));
    let uv = resolveTool("uv");
    if (uv) log("已安装：" + uv);
    else uv = await installUv(log);

    log("\n== 2/4 安装翻译引擎 pdf2zh_next / BabelDOC（首次约 5–15 分钟）");
    let python = await findPython();
    if (python) log("已安装：" + python);
    else {
      const args = ["tool", "install", "--python", "3.12", "pdf2zh_next"];
      try { await runStep(uv, args, log, { env: setupEnv(true) }); } catch (e) {
        if (!pref("useMirror")) throw e;
        log("镜像安装 Python 失败，改用官方源重试…");
        await runStep(uv, args, log, { env: setupEnv(false) });
      }
      python = await findPython();
      if (!python) throw new Error("pdf2zh_next 已安装，但找不到它的 Python。请在设置里手动填写 Python 路径。");
    }

    log("\n== 3/4 安装公式排版、模糊匹配与文字识别组件");
    await runStep(uv, ["pip", "install", "--python", python, "matplotlib", "rapidfuzz"], log, { env: setupEnv(false) });
    // RapidOCR reads figure text on Windows/Linux (macOS uses Vision); --no-deps keeps opencv single
    await runStep(uv, ["pip", "install", "--python", python, "--no-deps", "rapidocr_onnxruntime", "pyclipper", "shapely", "six", "pyyaml"],
      log, { env: setupEnv(false) });

    log("\n== 4/4 下载中文字体与版面识别模型");
    const st = await checkPython(python, true, log);
    if (bypassProxy) log("\n注意：本次配置绕过了一个没有在运行的代理。之后整篇翻译不受影响；如果不再使用该代理软件，建议关闭系统代理。");
    log("\n" + formatEnvReport(st) + "\n\n全部完成，用时 " + fmtDuration(Date.now() - t0) + "。现在可以在条目右键菜单里使用「Verso：整篇翻译」。");
    return st;
  }
  function formatEnvReport(st) {
    const ok = (b) => (b ? "✓" : "✗");
    return [
      "Python " + st.version + "：" + st.python,
      ok(st.pymupdf && st.babeldoc) + " PDF 解析与版面识别（PyMuPDF / BabelDOC）",
      ok(st.matplotlib) + " 公式排版（matplotlib）",
      ok(st.rapidfuzz) + " 图中文字匹配（rapidfuzz）",
      ok(!!st.ocr) + " 图片文字识别（" + (st.ocr === "vision" ? "macOS 系统 OCR" : st.ocr === "rapidocr" ? "RapidOCR" : "未安装") + "）",
      ok(st.font) + " 中文字体（思源宋体）",
      ok(st.model) + " 版面识别模型",
    ].concat(st.asset_error && !(st.font && st.model) ? ["  原因：" + st.asset_error] : []).join("\n");
  }
  // ------------------------------------------------------------ self-update
  // Zotero itself reads update.json about once a day, but raw.githubusercontent.com is often unreachable
  // from mainland China, so updates silently never arrive. 「检查更新」 and the daily background check
  // read the same update.json from GitHub first and jsDelivr (a CDN mirror of the repo) second, and
  // install the new .xpi in place: settings, glossary and translation cache are kept, no reinstall.
  const REPO = "zhouhuai09110v0/zotero-verso";
  const UPDATE_SOURCES = [
    { name: "GitHub", base: "https://raw.githubusercontent.com/" + REPO + "/main/" },
    { name: "jsDelivr", base: "https://cdn.jsdelivr.net/gh/" + REPO + "@main/" },
  ];
  const RELEASE_NOTES_URL = "https://github.com/" + REPO + "#更新日志";
  /** Pure: compares dotted versions ("0.7.10" > "0.7.9"); negative when a < b. */
  function cmpVersion(a, b) {
    const pa = String(a || "0").split(/[.-]/).map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "0").split(/[.-]/).map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d < 0 ? -1 : 1;
    }
    return 0;
  }
  /** Pure: the newest entry of an update.json "updates" list. */
  function latestUpdate(list) {
    return (Array.isArray(list) ? list : []).filter((u) => u && u.version)
      .sort((x, y) => cmpVersion(y.version, x.version))[0] || null;
  }
  async function fetchUpdateManifest(sources = UPDATE_SOURCES) {
    const errors = [];
    for (const src of sources) {
      try {
        const xhr = await Zotero.HTTP.request("GET", src.base + "update.json?t=" + Date.now(), {
          responseType: "json", timeout: 12000, errorDelayIntervals: [], errorDelayMax: 0,
          headers: { "Cache-Control": "no-cache" },
        });
        let d = xhr.response;
        if (typeof d === "string") d = JSON.parse(d);
        const entry = d && d.addons && d.addons[env.pluginID];
        if (!entry || !Array.isArray(entry.updates) || !entry.updates.length) throw new Error("更新清单格式不对");
        return { src, list: entry.updates };
      } catch (e) {
        errors.push(src.name + "：" + String((e && (e.status ? "HTTP " + e.status : e.message)) || e).slice(0, 80));
      }
    }
    throw new Error("连不上更新服务器（" + errors.join("；") + "）。请检查网络后重试。");
  }
  /** { current, latest, available, file, hash, source } — never installs anything. */
  async function checkForUpdate(sources) {
    const { src, list } = await fetchUpdateManifest(sources);
    const latest = latestUpdate(list);
    const current = env.version || "0";
    setPref("lastUpdateCheck", String(Date.now()));
    return {
      current, latest: latest ? latest.version : current,
      available: !!latest && cmpVersion(latest.version, current) > 0,
      file: latest ? String(latest.update_link || "").split("/").pop() : "",
      hash: latest ? latest.update_hash || "" : "", source: src.name, notes: RELEASE_NOTES_URL,
    };
  }
  /** Downloads the .xpi (GitHub, then jsDelivr), checks its sha256 against update.json and installs it
   *  over the current version. Zotero restarts the plugin by itself; nothing to uninstall. */
  async function installUpdate(info, onProgress) {
    if (!info || !info.available || !info.file) throw new Error("没有可安装的新版本。");
    // update.json is fetched over plain HTTPS with no signature of its own: without a sha256 hash to
    // check the downloaded .xpi against, a compromised mirror could serve a malicious build undetected.
    if (!/^sha256:[0-9a-f]{64}$/i.test(String(info.hash || ""))) {
      throw new Error("更新清单缺少有效的文件校验哈希（sha256），为安全起见已拒绝安装。请到 GitHub 手动下载 " + info.file + " 后覆盖安装。");
    }
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const errors = [];
    for (const src of UPDATE_SOURCES) {
      const url = src.base + info.file;
      try {
        const install = await AddonManager.getInstallForURL(url, {
          hash: info.hash || undefined, name: "Verso", version: info.latest,
          telemetryInfo: { source: "plugin" },
        });
        await new Promise((resolve, reject) => {
          install.addListener({
            onDownloadProgress: () => { if (onProgress && install.maxProgress > 0) onProgress(src.name, install.progress / install.maxProgress); },
            // AddonManager.ERROR_INCORRECT_HASH = -2, ERROR_CORRUPT_FILE = -3
            onDownloadFailed: () => reject(new Error(install.error === -2 ? "文件校验不通过（与 update.json 记录的 sha256 不一致），已拒绝安装"
              : install.error === -3 ? "下载的文件已损坏" : "下载失败（网络连接问题）")),
            onInstallFailed: () => reject(new Error("安装失败（文件校验未通过或被拒绝）")),
            onDownloadCancelled: () => reject(new Error("下载被取消")),
            onInstallCancelled: () => reject(new Error("安装被取消")),
            onInstallEnded: () => resolve(),
          });
          install.install();
        });
        return { version: info.latest, source: src.name };
      } catch (e) { errors.push(src.name + "：" + ((e && e.message) || e)); }
    }
    throw new Error("更新失败（" + errors.join("；") + "）。也可以到 GitHub 下载 " + info.file + " 手动安装，直接覆盖即可，不用卸载。");
  }
  // Background check: once a day, 20 s after Zotero starts; only tells the user, never installs by itself.
  let updateTimer = null;
  function startUpdateTimer(openSettings) {
    stopUpdateTimer();
    updateTimer = env.setTimeout(async () => {
      updateTimer = null;
      try {
        if (pref("autoCheckUpdate") === false) return;
        if (Date.now() - (Number(pref("lastUpdateCheck")) || 0) < 20 * 3600 * 1000) return;
        const info = await checkForUpdate();
        if (!info.available || pref("skipUpdateVersion") === info.latest) return;
        const pw = new Zotero.ProgressWindow({ closeOnClick: true });
        pw.changeHeadline(tr("Verso 有新版本 {0}", info.latest));
        pw.addDescription(tr("当前 {0}。点这里打开设置，按「检查更新」即可一键更新，不用卸载重装。", info.current));
        pw.show();
        if (openSettings) onProgressWindow(tr("Verso 有新版本 {0}", info.latest), (w) => {
          w.document.documentElement.style.cursor = "pointer";
          w.document.addEventListener("click", () => { try { openSettings(); } catch (e) {} }, { once: true });
        });
        pw.startCloseTimer(15000);
      } catch (e) { LOG("background update check failed", e); }
    }, 20000);
  }
  function stopUpdateTimer() { if (updateTimer) { try { env.clearTimeout(updateTimer); } catch (e) {} updateTimer = null; } }

  /** Status of everything, for the settings page. */
  async function checkEnvironment() {
    const lines = [];
    const uv = resolveTool("uv");
    const python = await findPython();
    lines.push("系统：" + (IS_WIN ? "Windows" : IS_MAC ? "macOS" : "Linux"));
    lines.push((uv ? "✓ uv：" + uv : "✗ uv 未安装（点「一键配置翻译环境」自动安装）"));
    if (python) {
      try { lines.push(formatEnvReport(await checkPython(python, false))); } catch (e) { lines.push("✗ Python 环境异常：" + e.message); }
    } else {
      lines.push("✗ 整篇翻译环境未安装（点「一键配置翻译环境」，只需一次）");
    }
    lines.push("", "翻译引擎：", "✓ Google（免费，无需配置）");
    const tool = (k, label, hint) => {
      const p = resolveTool(k);
      lines.push(p ? "✓ " + label + "：" + p : "✗ " + label + " 未找到 — " + hint);
    };
    tool("codex", "GPT（Codex CLI）", IS_WIN || !IS_MAC
      ? "安装 Node.js 后运行  npm install -g @openai/codex ，再运行  codex login  用 ChatGPT 账号登录"
      : "安装 ChatGPT 桌面版（自带 Codex），或  npm install -g @openai/codex  后  codex login");
    tool("claude", "Claude（Claude Code）", IS_WIN
      ? "先安装 Git for Windows，再在 PowerShell 运行  irm https://claude.ai/install.ps1 | iex ，然后运行  claude  登录"
      : "终端运行  curl -fsSL https://claude.ai/install.sh | bash ，再运行  claude  登录");
    const ch = geminiChannel();
    lines.push(ch === "api" ? "✓ Gemini：API Key" : ch === "agy" ? "✓ Gemini：Antigravity（" + resolveTool("agy") + "）"
      : ch === "cli" ? "✓ Gemini：Gemini CLI（不支持看图）"
        : "✗ Gemini 未配置 — 安装并登录 Antigravity，或在下方填写 Gemini API Key");
    lines.push(secret("deepseekApiKey") ? "✓ DeepSeek：API Key（" + deepseekModel() + "）"
      : "✗ DeepSeek 未配置 — 在 platform.deepseek.com 申请 API Key 后填在下方（国内可直连）");
    lines.push(openaiConfigured() ? "✓ " + openaiLabel() + "：" + openaiModel() + " @ " + openaiBase()
      : "– " + tr("自定义模型未配置（可选：通义千问、Kimi、智谱、硅基流动、本机 Ollama 等）"));
    return lines.join("\n");
  }

  // ---- "copy diagnostics": what a bug report needs, without keys, tokens or the user's name
  /** Pure: hides secrets and the home folder in a diagnostics text. */
  function redact(text, home) {
    let s = String(text || "");
    if (home && home.length > 3) s = s.split(home).join("~");
    return s.replace(/\b(sk-|zt-|gho_|ghp_|AIza|Bearer\s+)[\w.-]{6,}/g, "$1***");
  }
  const DIAG_PREFS = ["defaultEngine", "paraEngine", "qaEngine", "docLayout", "targetLang", "uiLanguage", "codexModel", "codexEffort",
    "codexLite", "codexAppServer", "claudeModel", "agyModel", "geminiModel", "deepseekModel", "openaiPreset", "openaiBaseURL",
    "openaiModel", "openaiVision", "cliUseSystemProxy", "useMirror", "translateFigures", "paraAcrossColumns", "paraVisionFormulas",
    "mcpEnabled", "maxParallelCli", "cliTimeoutSec"];
  async function diagnostics() {
    const S = env.Services || {};
    const lines = [];
    let os = IS_WIN ? "Windows" : IS_MAC ? "macOS" : "Linux";
    try { os += " " + S.sysinfo.getProperty("version") + " " + S.sysinfo.getProperty("arch"); } catch (e) {}
    lines.push("Verso " + (env.version || "?") + " · Zotero " + (Zotero.version || "?") + " · " + os + " · locale " + (Zotero.locale || "?") + " · UI " + uiLang());
    lines.push("Prefs: " + DIAG_PREFS.map((k) => k + "=" + JSON.stringify(pref(k) === undefined ? null : pref(k))).join(", "));
    lines.push("Keys: " + SECRET_NAMES.map((k) => k + (secret(k) ? " ✓" : " –")).join(", ") + " · MCP token " + ((pref("mcpToken") || "").trim() ? "✓" : "–"));
    try { lines.push("Proxy: " + ((await proxyLabel()) || "none")); } catch (e) { lines.push("Proxy: ?"); }
    lines.push("Codex app-server: " + ([...codexServers.values()].filter((x) => !x.dead).length || "not") + " running, failed starts " + codexSrvFailures +
      " · GPT accounts " + codexAccounts().length + (codexLastAccount ? " (last answered: " + codexLastAccount.name + ")" : "") +
      " · running processes " + liveProcs.size + " · document jobs " + docJobs.size);
    try {
      const envText = await Promise.race([checkEnvironment(), sleep(20000).then(() => "(environment check timed out)")]);
      lines.push("", "Environment:", envText);
    } catch (e) { lines.push("", "Environment: " + ((e && e.message) || e)); }
    lines.push("", "Recent errors (" + recentErrors.length + "):", ...(recentErrors.length ? recentErrors : ["none"]));
    return redact(lines.join("\n"), homeDir());
  }

  // ---- first-run guide: which engines are ready on this computer
  function detectEngines() {
    const ch = geminiChannel();
    return [
      { engine: "google", ok: true, hint: tr("免费，无需配置") },
      { engine: "codex", ok: !!resolveTool("codex"), hint: tr("需要本机已登录的 Codex CLI（ChatGPT 订阅）") },
      { engine: "claude", ok: !!resolveTool("claude"), hint: tr("需要本机已登录的 Claude Code") },
      { engine: "gemini", ok: !!ch, hint: tr("需要 Antigravity 或 Gemini API Key") },
      { engine: "deepseek", ok: !!secret("deepseekApiKey"), hint: tr("需要在「引擎」页填写 DeepSeek API Key") },
      { engine: "openai", ok: openaiConfigured(), hint: tr("需要在「引擎」页配置自定义模型") },
    ].map((e) => Object.assign(e, { label: ENGINES[e.engine].label }));
  }

