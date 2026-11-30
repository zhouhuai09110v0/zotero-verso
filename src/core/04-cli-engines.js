  // ---- Codex app-server: one Codex process kept running, which streams the answer as it is written.
  // `codex exec` starts a new process for every call (~1.5 s) and only prints the finished answer. The
  // app-server is started on first use, stops after 10 idle minutes or when the plugin shuts down, and each
  // call runs in its own throw-away (ephemeral) thread. If it cannot be used, calls go through `codex exec`.
  const CODEX_IDLE_MS = 10 * 60 * 1000;
  let codexSrv = null;          // { proc, rpc, threads, active, stderr, dead, idleTimer, ready }
  let codexSrvFailures = 0;     // after two failed starts this session, use `codex exec` only

  /** Pure: names of the MCP servers a Codex config.toml defines ([mcp_servers.NAME]), for switching them off. */
  function codexMcpServerNames(toml) {
    const out = new Set();
    for (const m of String(toml || "").matchAll(/^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*([A-Za-z0-9_-]+)[ \t]*\]/gm)) out.add(m[1]);
    return [...out];
  }
  /** Pure: newline-delimited JSON-RPC over a pipe. `write` sends a string; feed() takes what the pipe gave. */
  function createRpc(write, { onNotification, onServerRequest } = {}) {
    let nextId = 0, buf = "";
    const pending = new Map();
    const handle = (m) => {
      if (m && m.id != null && !m.method && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (p.timer) env.clearTimeout(p.timer);
        if (m.error) { const e = new Error((m.error && m.error.message) || "JSON-RPC error"); e.rpc = m.error; p.reject(e); } else p.resolve(m.result);
      } else if (m && m.id != null && m.method) {
        // the server asks us something (approvals, user input): a translator never grants anything
        const reply = onServerRequest ? onServerRequest(m) : null;
        write(JSON.stringify(reply ? { id: m.id, result: reply } : { id: m.id, error: { code: -32601, message: "not supported by Verso" } }) + "\n");
      } else if (m && m.method && onNotification) onNotification(m);
    };
    return {
      request(method, params, timeoutMs) {
        const id = ++nextId;
        return new Promise((resolve, reject) => {
          const p = { resolve, reject, timer: null };
          if (timeoutMs) p.timer = env.setTimeout(() => { pending.delete(id); reject(new Error(method + " 没有响应（" + Math.round(timeoutMs / 1000) + " 秒）")); }, timeoutMs);
          pending.set(id, p);
          write(JSON.stringify(params === undefined ? { id, method } : { id, method, params }) + "\n");
        });
      },
      notify(method, params) { write(JSON.stringify(params === undefined ? { method } : { method, params }) + "\n"); },
      feed(chunk) {
        buf += chunk;
        let k;
        while ((k = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, k).trim();
          buf = buf.slice(k + 1);
          if (!line) continue;
          let m;
          try { m = JSON.parse(line); } catch (e) { LOG("app-server sent a non-JSON line", line.slice(0, 120)); continue; }
          handle(m);
        }
      },
      failAll(err) {
        for (const p of pending.values()) { if (p.timer) env.clearTimeout(p.timer); p.reject(err); }
        pending.clear();
      },
      get pending() { return pending.size; },
    };
  }
  /** Pure: follows one turn's notifications; done(text) / fail(error) when the turn ends. */
  function codexTurnTracker(threadId, { onDelta, done, fail }) {
    let item = null, text = "", final = null, errMsg = "";
    return (m) => {
      const p = m.params || {};
      if (p.threadId !== threadId) return;
      if (m.method === "item/agentMessage/delta") {
        if (p.itemId !== item) { item = p.itemId; text = ""; } // a new message replaces the one shown
        text += p.delta || "";
        if (onDelta) { try { onDelta(text); } catch (e) { LOG(e); } }
      } else if (m.method === "item/completed" && p.item && p.item.type === "agentMessage") {
        final = String(p.item.text || "");
      } else if (m.method === "error" && p.error && !p.willRetry) {
        errMsg = String(p.error.message || "");
      } else if (m.method === "turn/completed") {
        const turn = p.turn || {};
        if (turn.status === "completed") done(String(final != null ? final : text).trim());
        else fail(new Error((turn.error && turn.error.message) || errMsg || "Codex 没有完成这次回答（" + (turn.status || "未知状态") + "）"));
      }
    };
  }
  async function readCodexConfig() {
    const home = envVar("CODEX_HOME") || joinPath(homeDir(), ".codex");
    try { return String(await Zotero.File.getContentsAsync(joinPath(home, "config.toml"))); } catch (e) { return ""; }
  }
  function codexIdleCheck(srv) {
    if (srv.idleTimer) { env.clearTimeout(srv.idleTimer); srv.idleTimer = null; }
    if (srv.active === 0 && !srv.dead) srv.idleTimer = env.setTimeout(() => { if (srv.active === 0) stopCodexServer(srv); }, CODEX_IDLE_MS);
  }
  function stopCodexServer(srv = codexSrv) {
    if (!srv) return;
    srv.dead = true;
    if (srv.idleTimer) { env.clearTimeout(srv.idleTimer); srv.idleTimer = null; }
    try { srv.proc && srv.proc.kill(); } catch (e) {}
    if (srv.proc) liveProcs.delete(srv.proc);
    if (codexSrv === srv) codexSrv = null;
  }
  async function startCodexServer() {
    const codex = resolveTool("codex");
    if (!codex) throw new Error("找不到 Codex CLI，请在设置中填写路径");
    const spec = await launchSpec(codex);
    const dropped = new Set();
    const mcpOff = pref("codexLite") ? codexMcpServerNames(await readCodexConfig()) : [];
    for (let attempt = 0; attempt < 6; attempt++) {
      const args = ["app-server"];
      for (const f of CODEX_DISABLE) if (!dropped.has(f)) args.push("--disable", f);
      for (const n of mcpOff) args.push("-c", "mcp_servers." + n + ".enabled=false");
      const proc = await env.Subprocess.call({
        command: spec.command,
        arguments: spec.prefix.concat(args),
        environment: Object.assign({ PATH: searchPATH(), NO_COLOR: "1" }, await aiProxyEnv()),
        environmentAppend: true,
        workdir: tmpDir(),
        stderr: "pipe",
      });
      liveProcs.add(proc);
      const srv = { proc, threads: new Map(), active: 0, stderr: "", dead: false, idleTimer: null };
      srv.rpc = createRpc((s) => { proc.stdin.write(s).catch((e) => LOG("app-server write failed", e)); }, {
        onNotification: (m) => { for (const h of srv.threads.values()) h(m); },
      });
      const pump = async (pipe, sink) => {
        const dec = new TextDecoder("utf-8");
        try {
          for (;;) {
            const b = await pipe.read();
            const u8 = b instanceof Uint8Array ? b : new Uint8Array(b || 0);
            if (!u8.length) break;
            sink(dec.decode(u8, { stream: true }));
          }
        } catch (e) {}
      };
      pump(proc.stderr, (s) => { srv.stderr = (srv.stderr + s).slice(-4000); });
      pump(proc.stdout, (s) => srv.rpc.feed(s)).then(() => {
        const tail = srv.stderr.trim().split("\n").slice(-3).join("\n");
        srv.dead = true;
        liveProcs.delete(proc);
        if (codexSrv === srv) codexSrv = null;
        const err = new Error("Codex 后台服务已退出" + (tail ? "：\n" + tail : ""));
        srv.rpc.failAll(err);
        for (const h of srv.threads.values()) h({ method: "verso/exit", params: {}, error: err });
      });
      try {
        await srv.rpc.request("initialize", { clientInfo: { name: "verso", title: "Verso", version: env.version || "0" } }, 30000);
        srv.rpc.notify("initialized");
        LOG("Codex app-server ready", args.length, "args");
        return srv;
      } catch (e) {
        stopCodexServer(srv);
        await sleep(200);
        const fm = srv.stderr.match(/Unknown feature flag:\s*([\w-]+)/i) || srv.stderr.match(/unknown feature[^\w]+([\w-]+)/i);
        if (fm && CODEX_DISABLE.includes(fm[1]) && !dropped.has(fm[1])) { dropped.add(fm[1]); continue; }
        throw new Error("Codex 后台服务启动失败：" + ((e && e.message) || e) + (srv.stderr.trim() ? "\n" + srv.stderr.trim().slice(-600) : ""));
      }
    }
    throw new Error("Codex 后台服务启动失败");
  }
  async function codexServer() {
    if (codexSrv && !codexSrv.dead) return codexSrv.ready;
    const srv = { dead: false };
    codexSrv = srv;
    srv.ready = startCodexServer().then((real) => {
      if (codexSrv === srv) codexSrv = real; else stopCodexServer(real); // stopped while starting
      real.ready = Promise.resolve(real);
      return real;
    }, (e) => { if (codexSrv === srv) codexSrv = null; throw e; });
    return srv.ready;
  }
  /** One question to the warm app-server. Errors before the turn started carry `beforeTurn`. */
  async function codexTurn(system, user, images, { onDelta, timeoutMs } = {}) {
    let written = 0; // characters the model has written so far: a timeout then means "too slow", not "unreachable"
    const listen = onDelta;
    onDelta = (s) => { written = s.length; if (listen) listen(s); };
    let srv, tid = null, started = false, timer = null;
    try {
      srv = await codexServer();
    } catch (e) { e.beforeTurn = true; throw e; }
    srv.active++;
    codexIdleCheck(srv);
    try {
      const model = (pref("codexModel") || "").trim();
      const th = await srv.rpc.request("thread/start", Object.assign({
        cwd: tmpDir(), sandbox: "read-only", approvalPolicy: "never", ephemeral: true,
        baseInstructions: system || "You are a helpful assistant.",
      }, model ? { model } : {}), 30000);
      tid = th && th.thread && th.thread.id;
      if (!tid) throw new Error("app-server 没有返回 thread id");
      const result = new Promise((done, fail) => {
        const track = codexTurnTracker(tid, { onDelta, done, fail });
        srv.threads.set(tid, (m) => (m.error ? fail(m.error) : track(m)));
      });
      const input = (images || []).map((path) => ({ type: "localImage", path })).concat([{ type: "text", text: String(user || "") }]);
      const effort = (pref("codexEffort") || "").trim();
      const ts = await srv.rpc.request("turn/start", Object.assign({ threadId: tid, input }, effort ? { effort } : {}), 30000);
      started = true;
      const turnId = ts && ts.turn && ts.turn.id;
      const limit = new Promise((_, fail) => {
        timer = env.setTimeout(() => {
          srv.rpc.request("turn/interrupt", { threadId: tid, turnId }, 10000).catch(() => {});
          const e = new Error(written
            ? tr("模型在 {0} 秒内没有写完（已写 {1} 字）", Math.round((timeoutMs || 180000) / 1000), written)
            : "超时被终止（" + Math.round((timeoutMs || 180000) / 1000) + " 秒）");
          e.slow = !!written;
          fail(e);
        }, timeoutMs || 180000);
      });
      return await Promise.race([result, limit]);
    } catch (e) {
      if (!started) e.beforeTurn = true;
      throw e;
    } finally {
      if (timer) env.clearTimeout(timer);
      if (tid) { srv.threads.delete(tid); if (!srv.dead) srv.rpc.request("thread/unsubscribe", { threadId: tid }, 10000).catch(() => {}); }
      srv.active--;
      codexIdleCheck(srv);
    }
  }

  /** Timeout of one CLI call: the caller's (long tasks such as a summary), else the "单次超时" setting. */
  function cliTimeoutMs(opts) { return (opts && opts.timeoutMs) || (Number(pref("cliTimeoutSec")) || 180) * 1000; }
  function slowHint() {
    return "\n\n" + tr("模型已经在写，只是写得慢（网络或服务端较慢）。可以稍后重试，换用 DeepSeek / Claude，或在设置 →「引擎」里调大「单次超时」。");
  }
  async function callCodex(system, user, images, opts = {}) {
    const { onDelta } = opts || {};
    const codex = resolveTool("codex");
    if (!codex) throw new Error("找不到 Codex CLI，请在设置中填写路径");
    const timeoutMs = cliTimeoutMs(opts);
    if (pref("codexAppServer") !== false && codexSrvFailures < 2) {
      try {
        return await withCliSlot(() => codexTurn(system, user, images, { onDelta, timeoutMs }));
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (!e.beforeTurn) throw new Error("Codex 调用失败：" + msg + (e.slow ? slowHint() : await netHint(msg, "Codex（OpenAI）")));
        codexSrvFailures++;
        LOG("Codex app-server not usable, using codex exec:", msg);
      }
    }
    return withCliSlot(async () => {
      const work = tmpDir();
      const id = uid();
      const outFile = joinPath(work, "clitrans-codex-" + id + ".txt");
      const insFile = joinPath(work, "clitrans-codex-" + id + ".md");
      await Zotero.File.putContentsAsync(insFile, system || "You are a helpful assistant.");
      let r;
      try {
        r = await runWithFlagFallback(
          codex, (d) => buildCodexArgs(outFile, work, d, insFile, null, images),
          ["--ephemeral", "--color", "--ignore-user-config"],
          { stdin: user, workdir: work, timeoutMs: cliTimeoutMs(opts), proxy: true },
        );
      } finally { try { await IOUtils.remove(insFile); } catch (e) {} }
      let text = "";
      try { text = await Zotero.File.getContentsAsync(outFile); } catch (e) {}
      try { await IOUtils.remove(outFile); } catch (e) {}
      if (r.exitCode !== 0 && !text.trim()) throw new Error("Codex 调用失败：" + errText(r) + await netHint(r.stderr + r.stdout + errText(r), "Codex（OpenAI）"));
      return String(text || r.stdout).trim();
    });
  }
  /** Models the user's Codex account can use, from `codex debug models`. */
  async function listCodexModels() {
    const codex = resolveTool("codex");
    if (!codex) throw new Error("找不到 Codex CLI");
    const r = await runProcess(codex, ["debug", "models"], { workdir: tmpDir(), timeoutMs: 60000, proxy: true });
    const d = JSON.parse(r.stdout);
    return (d.models || []).filter((m) => m.visibility !== "hide")
      .map((m) => ({ id: m.slug, name: m.display_name || m.slug, description: m.description || "" }));
  }

  function buildClaudeArgs(system, dropped) {
    const a = ["-p", "--output-format", "text"];
    const opt = (flag, ...rest) => { if (!dropped.has(flag)) a.push(flag, ...rest); };
    opt("--tools", "");
    opt("--no-session-persistence");
    opt("--strict-mcp-config");
    opt("--setting-sources", "project");
    opt("--disable-slash-commands");
    if (system) a.push("--system-prompt", system);
    const model = (pref("claudeModel") || "").trim();
    if (model) a.push("--model", model);
    return a;
  }
  /** Pure: follows Claude Code's --output-format stream-json; onDelta(textSoFar) as the answer is written. */
  function claudeStreamParser(onDelta) {
    let buf = "", text = "", result = null;
    const handle = (d) => {
      if (d && d.type === "stream_event" && d.event) {
        if (d.event.type === "message_start") text = "";
        else if (d.event.type === "content_block_delta" && d.event.delta && d.event.delta.type === "text_delta") {
          text += d.event.delta.text || "";
          if (onDelta) { try { onDelta(text); } catch (e) { LOG(e); } }
        }
      } else if (d && d.type === "result") result = d;
    };
    return {
      feed(chunk) {
        buf += chunk;
        let k;
        while ((k = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, k).trim();
          buf = buf.slice(k + 1);
          if (line) { try { handle(JSON.parse(line)); } catch (e) {} }
        }
      },
      get text() { return text; },
      get result() { return result; },
    };
  }
  const CLAUDE_OPTIONAL = ["--tools", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "--disable-slash-commands", "--include-partial-messages"];
  async function callClaude(system, user, opts = {}) {
    const { onDelta } = opts || {};
    const claude = resolveTool("claude");
    if (!claude) throw new Error("找不到 Claude Code CLI，请在设置中填写路径");
    if (onDelta && pref("claudeStream") !== false) {
      // stream the answer: JSON events on stdout, the final text in the "result" event
      return withCliSlot(async () => {
        const parser = claudeStreamParser(onDelta);
        const r = await runWithFlagFallback(
          claude, (d) => {
            const a = buildClaudeArgs(system, d);
            a.splice(a.indexOf("--output-format"), 2, "--output-format", "stream-json", "--verbose");
            if (!d.has("--include-partial-messages")) a.push("--include-partial-messages");
            return a;
          },
          CLAUDE_OPTIONAL,
          { stdin: user, workdir: tmpDir(), timeoutMs: cliTimeoutMs(opts), proxy: true, onOutput: (s) => parser.feed(s) },
        );
        parser.feed("\n");
        const res = parser.result;
        if (res && !res.is_error && res.result) return String(res.result).trim();
        if (r.exitCode === 0 && parser.text.trim()) return parser.text.trim();
        throw new Error("Claude Code 调用失败：" + ((res && res.result) || errText(r)) + await netHint(r.stderr + r.stdout + errText(r), "Claude Code（Anthropic）"));
      });
    }
    return withCliSlot(async () => {
      const r = await runWithFlagFallback(
        claude, (d) => buildClaudeArgs(system, d),
        ["--tools", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "--disable-slash-commands"],
        { stdin: user, workdir: tmpDir(), timeoutMs: cliTimeoutMs(opts), proxy: true },
      );
      if (r.exitCode !== 0) throw new Error("Claude Code 调用失败：" + errText(r) + await netHint(r.stderr + r.stdout + errText(r), "Claude Code（Anthropic）"));
      return r.stdout.trim();
    });
  }

  async function callClaudeVision(system, user, images, { onDelta } = {}) {
    const claude = resolveTool("claude");
    if (!claude) throw new Error("找不到 Claude Code CLI，请在设置中填写路径");
    const content = [];
    for (const img of images) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: await fileBase64(img) } });
    content.push({ type: "text", text: user });
    const stdin = JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
    return withCliSlot(async () => {
      const r = await runWithFlagFallback(
        claude, (d) => {
          const a = buildClaudeArgs(system, d);
          a.splice(a.indexOf("--output-format"), 2, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose");
          if (onDelta && !d.has("--include-partial-messages")) a.push("--include-partial-messages");
          return a;
        },
        CLAUDE_OPTIONAL,
        { stdin, workdir: tmpDir(), timeoutMs: (Number(pref("cliTimeoutSec")) || 180) * 1000, proxy: true,
          onOutput: onDelta ? ((p) => (s) => p.feed(s))(claudeStreamParser(onDelta)) : undefined },
      );
      let res = null;
      for (const line of String(r.stdout || "").split("\n")) {
        try { const d = JSON.parse(line); if (d && d.type === "result") res = d; } catch (e) {}
      }
      if (!res || res.is_error || !res.result) throw new Error("Claude Code 看图调用失败：" + ((res && res.result) || errText(r)));
      return String(res.result).trim();
    });
  }
  /** Engines that can read a picture (formulas, figures). */
  function visionCapable(engine) {
    if (engine === "codex" || engine === "claude") return true;
    if (engine === "gemini") { const ch = geminiChannel(); return ch === "api" || ch === "agy"; }
    if (engine === "deepseek") return deepseekCanSee();
    if (engine === "openai") return openaiConfigured() && pref("openaiVision") === true;
    return false;
  }
  function callVision(engine, system, user, images, opts) {
    if (engine === "claude") return callClaudeVision(system, user, images, opts);
    if (engine === "gemini") return callGemini(system, user, images);
    if (engine === "deepseek") return callDeepSeek(system, user, images);
    if (engine === "openai") return callOpenAI(system, user, images);
    return callCodex(system, user, images, opts);
  }

  const ENGINES = {
    google: { label: "Google", free: true, llm: false },
    codex: { label: "GPT", free: false, llm: true, cli: true },
    claude: { label: "Claude", free: false, llm: true, cli: true },
    gemini: { label: "Gemini", free: false, llm: true },
    deepseek: { label: "DeepSeek", free: false, llm: true },
    openai: { get label() { return openaiLabel(); }, free: false, llm: true, custom: true },
  };
  function engineLabel(engine) {
    const e = ENGINES[engine];
    if (!e) return engine;
    if (engine === "codex") return e.label + "（" + (pref("codexModel") || "默认") + "）";
    if (engine === "claude") return e.label + "（" + (pref("claudeModel") || "默认") + "）";
    if (engine === "gemini") return e.label + "（" + (geminiChannel() === "agy" ? agyModel() : geminiModel()) + "）";
    if (engine === "deepseek") return e.label + "（" + deepseekModel() + "）";
    if (engine === "openai") return e.label + "（" + (openaiModel() || "?") + "）";
    return e.label;
  }
  /** Engines removed in 0.3.0 (microsoft, siliconflow) may still be stored in prefs. */
  function defaultEngine() {
    const e = pref("defaultEngine");
    return ENGINES[e] ? e : "google";
  }
  /** opts.onDelta(textSoFar): the answer as it is being written (GPT through the app-server). */
  async function callLLM(engine, system, user, opts) {
    if (engine === "codex") return callCodex(system, user, null, opts);
    if (engine === "claude") return callClaude(system, user, opts);
    if (engine === "gemini") return callGemini(system, user, null, opts);
    if (engine === "deepseek") return callDeepSeek(system, user, null, opts);
    if (engine === "openai") return callOpenAI(system, user, null, opts);
    throw new Error("未知引擎：" + engine);
  }

