  // --------------------------------------------------------- subprocess
  function homeDir() {
    try { return env.Services.dirsvc.get("Home", Components.interfaces.nsIFile).path; } catch (e) { return ""; }
  }
  function joinPath(...p) {
    try { if (typeof PathUtils !== "undefined") return PathUtils.join(...p); } catch (e) {}
    return p.join("/").replace(/\/+/g, "/");
  }
  function fileExists(p) {
    try { return !!p && Zotero.File.pathToFile(p).exists(); } catch (e) { return false; }
  }
  // ---- platform: macOS / Linux / Windows
  const IS_WIN = (() => { try { return !!Zotero.isWin; } catch (e) { return false; } })();
  const IS_MAC = (() => { try { return !!Zotero.isMac; } catch (e) { return false; } })();
  const PATH_SEP = IS_WIN ? ";" : ":";
  function envVar(name) {
    try { return env.Services.env.get(name) || ""; } catch (e) { return ""; }
  }
  function winDirs() {
    const h = homeDir();
    const appdata = envVar("APPDATA") || joinPath(h, "AppData", "Roaming");
    const local = envVar("LOCALAPPDATA") || joinPath(h, "AppData", "Local");
    return [
      joinPath(h, ".local", "bin"), joinPath(appdata, "npm"), joinPath(h, ".cargo", "bin"), joinPath(h, ".bun", "bin"),
      joinPath(local, "Programs", "Antigravity", "bin"), joinPath(local, "Programs", "antigravity", "bin"),
      joinPath(local, "Volta", "bin"), joinPath(local, "pnpm"),
      joinPath(envVar("ProgramFiles") || "C:\\Program Files", "nodejs"),
    ];
  }
  function unixDirs() {
    const h = homeDir();
    return [
      "/opt/homebrew/bin", "/usr/local/bin", h + "/.local/bin", h + "/.npm-global/bin",
      h + "/.bun/bin", h + "/.volta/bin", h + "/.cargo/bin", h + "/.antigravity/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
    ];
  }
  /** PATH for child processes: the user's own PATH plus the usual install folders (Zotero is often
   *  started without the shell's PATH, especially on macOS). */
  function searchPATH() {
    const extra = IS_WIN ? winDirs() : unixDirs();
    const own = envVar("PATH").split(PATH_SEP).filter(Boolean);
    const seen = new Set();
    return (IS_WIN ? own.concat(extra) : extra.concat(own)).filter((d) => !seen.has(d) && seen.add(d)).join(PATH_SEP);
  }
  /** Look a command up in PATH (+ usual folders); on Windows also name.exe / .cmd / .bat. */
  function whichTool(name) {
    const exts = IS_WIN ? [".exe", ".cmd", ".bat", ""] : [""];
    for (const d of searchPATH().split(PATH_SEP)) {
      for (const x of exts) {
        const c = joinPath(d, name + x);
        if (fileExists(c)) return c;
      }
    }
    return null;
  }
  const CANDIDATES = {
    codex: () => IS_WIN ? [] : [
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
      "/Applications/Codex.app/Contents/Resources/codex",
    ],
    claude: () => IS_WIN ? [joinPath(homeDir(), ".local", "bin", "claude.exe")] : [homeDir() + "/.claude/local/claude"],
    agy: () => IS_WIN ? [] : [homeDir() + "/.antigravity/bin/agy"],
    gemini: () => [],
    pdf2zh: () => [],
    uv: () => IS_WIN ? [joinPath(homeDir(), ".local", "bin", "uv.exe"), joinPath(homeDir(), ".cargo", "bin", "uv.exe")] : [],
  };
  const TOOL_NAMES = { codex: ["codex"], claude: ["claude"], agy: ["agy"], gemini: ["gemini"], pdf2zh: ["pdf2zh_next", "pdf2zh"], uv: ["uv"] };
  function resolveTool(kind) {
    const prefName = { codex: "codexPath", claude: "claudePath", gemini: "geminiPath", agy: "agyPath", pdf2zh: "pdf2zhPath" }[kind];
    const configured = prefName ? (pref(prefName) || "").trim() : "";
    if (configured) return fileExists(configured) ? configured : null;
    for (const c of CANDIDATES[kind]()) if (fileExists(c)) return c;
    for (const n of TOOL_NAMES[kind] || [kind]) {
      const w = whichTool(n);
      if (w) return w;
    }
    return null;
  }
  /** How to start a program. Windows cannot start npm's .cmd shims directly (and cmd.exe mangles
   *  long multi-line arguments), so a shim is turned back into "node <script.js>". */
  const launchCache = new Map();
  async function launchSpec(command) {
    if (!IS_WIN || !/\.(cmd|bat)$/i.test(command)) return { command, prefix: [] };
    if (launchCache.has(command)) return launchCache.get(command);
    let spec = null;
    try {
      const text = String(await Zotero.File.getContentsAsync(command));
      const dir = command.replace(/[\\/][^\\/]*$/, "");
      // npm shims: "%~dp0\node_modules\pkg\cli.js" (old) or "%dp0%\node_modules\pkg\cli.js" (new)
      const m = text.match(/"%(?:~dp0|dp0%)\\?([^"%]+?\.(?:js|cjs|mjs))"/i);
      if (m) {
        const script = joinPath(dir, ...m[1].split(/[\\/]/));
        const node = fileExists(joinPath(dir, "node.exe")) ? joinPath(dir, "node.exe") : whichTool("node");
        if (node && fileExists(script)) spec = { command: node, prefix: [script] };
      }
      const e = !spec && [...text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+?\.exe)"/gi)].find((x) => !/(^|\\)node\.exe$/i.test(x[1]));
      if (e) {
        const exe = joinPath(dir, ...e[1].split(/[\\/]/));
        if (fileExists(exe)) spec = { command: exe, prefix: [] };
      }
    } catch (e) { LOG("shim parse failed", command, e); }
    if (!spec) {
      const comspec = envVar("ComSpec") || "C:\\Windows\\System32\\cmd.exe";
      spec = { command: comspec, prefix: ["/d", "/s", "/c", command], viaCmd: true };
    }
    launchCache.set(command, spec);
    return spec;
  }

  // ---------------------------------------------------------------- proxy for AI command-line tools
  // Zotero started from the Dock / Start menu has no HTTPS_PROXY, and Codex / Claude Code / agy do not read
  // the macOS or Windows *system* proxy. Behind Clash & co. (system-proxy mode, not TUN) they then cannot
  // reach their servers ("Reconnecting… 5/5", "Falling back from WebSockets"). Zotero itself does use the
  // system proxy, so ask its proxy service which proxy it would take and hand that to the CLI.
  const PROXY_VARS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  let proxyCache = null;
  /** Pure: environment for a CLI from a Firefox nsIProxyInfo-like {type, host, port}. */
  function proxyEnvFromInfo(pi, isWin = IS_WIN) {
    if (!pi || !pi.host || !(pi.port > 0) || pi.type === "direct") return {};
    const host = /:/.test(pi.host) && !/^\[/.test(pi.host) ? "[" + pi.host + "]" : pi.host;
    const scheme = pi.type === "socks" ? "socks5h" : pi.type === "socks4" ? "socks4" : "http";
    const url = scheme + "://" + host + ":" + pi.port;
    // Windows treats HTTPS_PROXY and https_proxy as the same variable: set each name once there
    const names = isWin ? PROXY_VARS.filter((k) => k === k.toUpperCase()).concat(["NO_PROXY"]) : PROXY_VARS.concat(["NO_PROXY", "no_proxy"]);
    const e = {};
    for (const k of names) e[k] = /^no_proxy$/i.test(k) ? "localhost,127.0.0.1,::1" : url;
    return e;
  }
  async function systemProxyInfo(url) {
    const pps = Components.classes["@mozilla.org/network/protocol-proxy-service;1"]
      .getService(Components.interfaces.nsIProtocolProxyService);
    const ch = env.Services.io.newChannelFromURI(env.Services.io.newURI(url), null,
      env.Services.scriptSecurityManager.getSystemPrincipal(), null,
      Components.interfaces.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL, Components.interfaces.nsIContentPolicy.TYPE_OTHER);
    return new Promise((resolve) => {
      try { pps.asyncResolve(ch, 0, { onProxyAvailable: (req, c, info) => resolve(info) }); } catch (e) { resolve(null); }
      env.setTimeout(() => resolve(null), 3000);
    });
  }
  /** Proxy variables for an AI CLI; {} when the user already exported some, or when there is no proxy. */
  async function aiProxyEnv() {
    if (pref("cliUseSystemProxy") === false) return {};
    if (PROXY_VARS.some((k) => envVar(k))) return {}; // the user's own variables win
    if (proxyCache && Date.now() - proxyCache.at < 60 * 1000) return proxyCache.env;
    let e = {};
    try { e = proxyEnvFromInfo(await systemProxyInfo("https://chatgpt.com/")); } catch (err) { LOG("proxy lookup failed", err); }
    proxyCache = { at: Date.now(), env: e };
    return e;
  }
  /** "127.0.0.1:7897" or "", for messages. */
  async function proxyLabel() {
    const e = await aiProxyEnv();
    if (e.HTTPS_PROXY) return e.HTTPS_PROXY.replace(/^\w+:\/\//, "");
    const own = PROXY_VARS.map(envVar).find(Boolean);
    return own ? own.replace(/^\w+:\/\//, "") + "（环境变量）" : "";
  }
  /** Adds a plain-language hint when a CLI failed because it could not reach its server. */
  async function netHint(text, service) {
    text = String(text || "");
    // login / region problems are not network problems: say so instead of blaming the proxy
    if (/authentication required|not logged in|please log ?in|run '?\w+'? to log ?in|login required|unauthori[sz]ed|\b401\b|invalid api key|OAuth/i.test(text))
      return "\n\n" + service + " 需要重新登录：在终端运行一次它的命令行工具（codex login / claude / agy）完成登录后重试。";
    if (/unsupported (country|region|location)|location is not supported|User location|not available in your (country|region)|不受支持的(国家|地区)|region.{0,20}not supported|\b403\b.{0,80}(region|country)/i.test(text))
      return "\n\n" + service + " 拒绝了当前地区的请求：请把代理节点换到它支持的地区（例如新加坡、日本、美国；Claude 不支持香港）。" +
        (/Gemini/.test(service) ? "如果换了节点仍然不行，可能是你的 Google 账号所在地区不支持 Antigravity：可以在设置里改填 Gemini API Key。" : "");
    if (!/Reconnecting|Falling back from WebSockets|stream disconnected|error sending request|request timed out|timed out|ECONNRESET|ENOTFOUND|getaddrinfo|Connection refused|Network ?Error|fetch failed|超时被终止/i.test(String(text || ""))) return "";
    const p = await proxyLabel();
    return "\n\n看起来 " + service + " 连不上它的服务器。" + (p
      ? "插件已经让它走代理 " + p + "，请确认代理软件正在运行、节点可用。"
      : "插件没有检测到代理：如果你需要通过代理 / VPN 访问 " + service + "，请打开代理软件的「系统代理」或 TUN 模式后重试。");
  }

  /** Pure: bytes → text. CLIs and Python write UTF-8, but cmd.exe and Windows itself answer in the
   *  console code page (GBK on Chinese Windows): "系统找不到指定的路径" used to arrive as mojibake. */
  function decodeOutput(bytes, isWin = IS_WIN) {
    if (!bytes || !bytes.length) return "";
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) {}
    if (isWin) {
      for (const enc of ["gb18030", "big5", "shift_jis", "windows-1252"]) {
        try { return new TextDecoder(enc, { fatal: true }).decode(bytes); } catch (e) {}
      }
    }
    return new TextDecoder("utf-8").decode(bytes);
  }
  function concatBytes(chunks) {
    const n = chunks.reduce((a, c) => a + c.length, 0), out = new Uint8Array(n);
    let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  /** Pure: the first argument cmd.exe would interpret (command chaining, redirection, %VAR% expansion,
   *  escapes, line breaks), or null. Programs started through cmd.exe must not receive such arguments:
   *  cmd.exe does not understand the \\" escaping used for the other arguments, so a quote can end its
   *  quoting and the rest would run as commands. */
  function cmdUnsafeArg(args) {
    for (const a of args || []) if (/[&|<>^%!\r\n]/.test(String(a))) return String(a);
    return null;
  }

  // every child process still running, so the plugin can end them all when it shuts down
  // (Zotero quits, or the plugin is disabled / updated). kill() ends the whole process tree on Windows.
  const liveProcs = new Set();
  function killAllProcesses() {
    let n = 0;
    for (const p of liveProcs) { try { p.kill(); n++; } catch (e) {} }
    liveProcs.clear();
    for (const job of docJobs.values()) job.cancelled = true;
    stopCodexServer(); // every account's server; also clears their idle timers
    return n;
  }

  async function runProcess(command, args, opts = {}) {
    const { Subprocess, setTimeout, clearTimeout } = env;
    const spec = await launchSpec(command);
    if (spec.viaCmd) {
      const bad = cmdUnsafeArg(args);
      if (bad != null) {
        const name = String(command).split(/[\\/]/).pop();
        LOG("refused to pass an argument through cmd.exe", name, bad.slice(0, 80));
        throw new Error("为安全起见没有启动 " + name + "：它在 Windows 上只能通过 cmd.exe 启动，而这次的参数里含有 cmd.exe 会当成命令执行的字符（& | < > ^ % ! 或换行）。" +
          "请在 Verso 设置里把它的路径改成对应的 .exe 文件，或重新安装该命令行工具后再试。");
      }
    }
    const proxyEnv = opts.proxy ? await aiProxyEnv() : {};
    const proc = await Subprocess.call({
      command: spec.command,
      arguments: spec.prefix.concat(args),
      // UTF-8 everywhere: Windows would otherwise give Python a GBK/cp1252 stdout
      environment: Object.assign({ PATH: searchPATH(), NO_COLOR: "1", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" }, proxyEnv, opts.env || {}),
      environmentAppend: true,
      workdir: opts.workdir || undefined,
      stderr: "pipe",
    });
    liveProcs.add(proc);
    try {
      if (opts.onStart) opts.onStart(proc);
      // the CLI may exit early (e.g. rejecting a flag) before reading stdin
      try { if (opts.stdin != null) await proc.stdin.write(opts.stdin); } catch (e) { LOG("stdin write failed", e); }
      try { await proc.stdin.close(); } catch (e) {}
      let killed = false;
      const timer = opts.timeoutMs
        ? setTimeout(() => { killed = true; try { proc.kill(); } catch (e) {} }, opts.timeoutMs)
        : null;
      // raw bytes, decoded once at the end (UTF-8, else the Windows code page); live progress is UTF-8
      const pump = async (pipe) => {
        const chunks = [], live = new TextDecoder("utf-8");
        for (;;) {
          const buf = await pipe.read();
          const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf || 0);
          if (!u8.length) break;
          chunks.push(u8.slice());
          if (opts.onOutput) { const s = live.decode(u8, { stream: true }); if (s) opts.onOutput(s); }
        }
        return decodeOutput(concatBytes(chunks));
      };
      const [stdout, stderr] = await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
      const { exitCode } = await proc.wait();
      if (timer) clearTimeout(timer);
      return { exitCode, stdout, stderr, killed };
    } finally { liveProcs.delete(proc); }
  }

  /** Run a CLI; if it rejects an optional flag (older version), drop it and retry. */
  async function runWithFlagFallback(command, buildArgs, optionalFlags, opts) {
    let dropped = new Set();
    for (let attempt = 0; attempt < 30; attempt++) {
      const args = buildArgs(dropped);
      const r = await runProcess(command, args, opts);
      if (r.exitCode === 0) return r;
      const text = r.stderr + "\n" + r.stdout;
      const fm = text.match(/Unknown feature flag:\s*([\w-]+)/i);
      if (fm && !dropped.has("feature:" + fm[1])) { dropped.add("feature:" + fm[1]); continue; }
      const m = text.match(/(?:unexpected argument|unknown option)\s+'([^']+)'/i);
      const bad = m && optionalFlags.find((f) => m[1] === f || m[1].startsWith(f));
      if (bad && !dropped.has(bad)) { LOG("drop unsupported flag", bad); dropped.add(bad); continue; }
      return r;
    }
    throw new Error("CLI 参数重试次数过多");
  }

  // simple semaphore so we never run too many CLI agents at once
  let active = 0;
  const waiters = [];
  async function withCliSlot(fn) {
    const max = Math.max(1, Number(pref("maxParallelCli")) || 2);
    if (active >= max) await new Promise((r) => waiters.push(r));
    active++;
    try { return await fn(); } finally {
      active--;
      const next = waiters.shift();
      if (next) next();
    }
  }

  function tmpDir() { return Zotero.getTempDirectory().path; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function errText(r) {
    const t = (r.stderr || r.stdout || "").trim().split("\n").filter(Boolean).slice(-6).join("\n");
    return (r.killed ? "超时被终止。" : "退出码 " + r.exitCode + "。") + (t ? "\n" + t : "");
  }

  // Features that only add tool/skill/agent definitions to every request; translation needs none.
  const CODEX_DISABLE = [
    "multi_agent", "apps", "browser_use", "computer_use", "code_mode_host", "plugins", "skill_search",
    "shell_tool", "unified_exec", "image_generation", "view_image", "goals", "tool_suggest",
    "in_app_browser", "sleep_tool", "mentions_v2", "worktrees", "hooks",
  ];
  function buildCodexArgs(outFile, workdir, dropped, instructionsFile, modelOverride, images) {
    const a = ["exec"];
    for (const img of images || []) a.push("-i", img); // before any other flag: -i takes several values
    a.push("--skip-git-repo-check", "--sandbox", "read-only", "-C", workdir, "-o", outFile);
    const opt = (flag, ...rest) => { if (!dropped.has(flag)) a.push(flag, ...rest); };
    opt("--ephemeral");
    opt("--color", "never");
    if (pref("codexLite")) opt("--ignore-user-config");
    for (const f of CODEX_DISABLE) if (!dropped.has("feature:" + f)) a.push("--disable", f);
    if (instructionsFile) a.push("-c", "model_instructions_file=" + JSON.stringify(instructionsFile));
    const model = (modelOverride || pref("codexModel") || "").trim();
    if (model) a.push("-m", model);
    const effort = (pref("codexEffort") || "").trim();
    if (effort) a.push("-c", 'model_reasoning_effort="' + effort + '"');
    a.push("-");
    return a;
  }
