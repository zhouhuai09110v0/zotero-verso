/* Verso — preference pane script (runs in the settings window) */
(function () {
  let tries = 0;
  function init() {
    const out = document.getElementById("clitrans-test-out");
    const gl = document.getElementById("clitrans-glossary");
    if (!out || !gl) {
      if (tries++ < 50) setTimeout(init, 100);
      return;
    }
    if (gl.dataset.clitransReady) return;
    gl.dataset.clitransReady = "1";
    const api = Zotero.CLITrans;
    if (!api) { out.textContent = "插件尚未加载完成，请重新打开设置。 · The plugin has not finished loading. Please reopen the settings."; return; }
    const tr = api.tr || ((s) => s);
    try { api.localizeTree && api.localizeTree(document.getElementById("clitrans-prefs")); } catch (e) { Zotero.logError(e); }

    // ---- first-run guide: pick a default engine among the ones this computer has, try one sentence
    const welcome = document.getElementById("clitrans-welcome");
    if (welcome && Zotero.Prefs.get("clitrans.welcomeDone") !== true && api.detectEngines) {
      welcome.hidden = false;
      const box = document.getElementById("clitrans-welcome-engines");
      const wout = document.getElementById("clitrans-welcome-out");
      const engines = api.detectEngines();
      const paintDefault = () => {
        const cur = Zotero.Prefs.get("clitrans.defaultEngine") || "google";
        for (const b of box.querySelectorAll("button")) b.setAttribute("label", (b.dataset.engine === cur ? "✓ " : "") + b.dataset.label);
      };
      for (const e of engines) {
        const b = document.createXULElement("button");
        b.dataset.engine = e.engine;
        b.dataset.label = e.label + (e.ok ? "" : " ✗");
        b.setAttribute("tooltiptext", e.ok ? tr("设为默认引擎") : e.hint);
        b.disabled = !e.ok;
        b.addEventListener("command", () => { Zotero.Prefs.set("clitrans.defaultEngine", e.engine); paintDefault(); });
        box.appendChild(b);
      }
      paintDefault();
      const notReady = engines.filter((e) => !e.ok).map((e) => "· " + e.label + "：" + e.hint);
      if (notReady.length) { wout.hidden = false; wout.textContent = tr("还不能用的引擎（以后也可以在「引擎」页配置）：") + "\n" + notReady.join("\n"); }
      document.getElementById("clitrans-welcome-test").addEventListener("command", async () => {
        const eng = Zotero.Prefs.get("clitrans.defaultEngine") || "google";
        wout.hidden = false;
        wout.textContent = tr("{0} 测试中…", api.ENGINES[eng].label);
        try { wout.textContent = await api.selfTest(eng); } catch (e) { wout.textContent = "⚠️ " + ((e && e.message) || e); }
      });
      document.getElementById("clitrans-welcome-done").addEventListener("command", () => {
        Zotero.Prefs.set("clitrans.welcomeDone", true);
        welcome.hidden = true;
      });
    }

    // ---- tabs: reopen on the tab used last
    const tabbox = document.getElementById("clitrans-tabbox");
    try {
      const last = Number(Zotero.Prefs.get("clitrans.prefsTab")) || 0;
      if (tabbox && last > 0 && last < tabbox.tabs.itemCount) tabbox.selectedIndex = last;
      tabbox.addEventListener("select", () => Zotero.Prefs.set("clitrans.prefsTab", tabbox.selectedIndex));
    } catch (e) { Zotero.logError(e); }

    // glossary textarea is bound manually
    gl.value = Zotero.Prefs.get("clitrans.glossary") || "";
    gl.addEventListener("input", () => Zotero.Prefs.set("clitrans.glossary", gl.value));

    // ---- version & update
    const ver = document.getElementById("clitrans-ver");
    const updOut = document.getElementById("clitrans-upd-out");
    const updBtn = document.getElementById("clitrans-upd-check");
    const insBtn = document.getElementById("clitrans-upd-install");
    ver.textContent = "Verso " + (api.version || "");
    const say = (t) => { updOut.hidden = false; updOut.textContent = t; };
    let found = null;
    updBtn.addEventListener("command", async () => {
      updBtn.disabled = true; insBtn.hidden = true; found = null;
      say(tr("正在检查更新…"));
      try {
        const info = await api.checkForUpdate();
        if (info.available) {
          found = info;
          insBtn.hidden = false;
          say(tr("发现新版本 {0}（当前 {1}，来源：{2}）。\n点「立即更新」直接覆盖安装，不用卸载。\n更新内容：{3}", info.latest, info.current, info.source, info.notes));
        } else {
          say(tr("已是最新版本 {0}（来源：{1}）。", info.current, info.source));
        }
      } catch (e) { say("⚠️ " + ((e && e.message) || e)); }
      finally { updBtn.disabled = false; }
    });
    insBtn.addEventListener("command", async () => {
      if (!found) return;
      insBtn.disabled = true; updBtn.disabled = true;
      say(tr("正在下载 {0}…", found.latest));
      try {
        const r = await api.installUpdate(found, (src, f) => say(tr("正在从 {0} 下载 {1}… {2}%", src, found.latest, Math.round(f * 100))));
        insBtn.hidden = true;
        say(tr("✓ 已更新到 {0}（来源：{1}）。新版本已生效；关闭并重新打开设置页即可看到新的选项。", r.version, r.source));
      } catch (e) { say("⚠️ " + ((e && e.message) || e)); insBtn.disabled = false; }
      finally { updBtn.disabled = false; }
    });

    const showSetup = () => {
      const s = api.describeSetup();
      document.getElementById("clitrans-mcp-cmds").textContent =
        "# Claude Code\n" + s.claudeMcpCmd + "\n\n# Codex\n" + s.codexMcpCmd + "\n\n" + tr("MCP 地址：") + s.mcp;
      return s;
    };
    showSetup();

    const test = (engine) => async () => {
      out.textContent = tr("{0} 测试中…", api.ENGINES[engine].label);
      try { out.textContent = await api.selfTest(engine); }
      catch (e) { out.textContent = "⚠️ " + ((e && e.message) || e); }
    };
    document.getElementById("clitrans-test-google").addEventListener("command", test("google"));
    document.getElementById("clitrans-test-codex").addEventListener("command", test("codex"));
    document.getElementById("clitrans-test-claude").addEventListener("command", test("claude"));
    document.getElementById("clitrans-test-gemini").addEventListener("command", test("gemini"));
    document.getElementById("clitrans-test-deepseek").addEventListener("command", test("deepseek"));
    document.getElementById("clitrans-test-openai").addEventListener("command", test("openai"));
    // custom engine: a provider fills in its address (and a name), the user picks a model
    const preset = document.getElementById("clitrans-openai-preset");
    preset.addEventListener("command", () => {
      const p = api.OPENAI_PRESETS && api.OPENAI_PRESETS[preset.value];
      if (!p) return;
      const base = document.getElementById("clitrans-openai-base");
      base.value = p.base;
      Zotero.Prefs.set("clitrans.openaiBaseURL", p.base);
      out.textContent = tr("已填入 {0} 的接口地址。", tr(p.name)) + (p.local ? tr("本机模型不需要 API Key，点「读取可用模型」选择已下载的模型。")
        : tr("到 {0} 申请 API Key 填在下面，再点「读取可用模型」。", p.site));
    });
    // ---- diagnostics for bug reports
    document.getElementById("clitrans-diag").addEventListener("command", async () => {
      const btn = document.getElementById("clitrans-diag");
      btn.disabled = true;
      updOut.hidden = false;
      updOut.textContent = tr("正在收集诊断信息…");
      try {
        const text = await api.diagnostics();
        Zotero.Utilities.Internal.copyTextToClipboard(text);
        updOut.textContent = tr("✓ 已复制到剪贴板，可以直接粘贴给作者：") + "\n\n" + text;
      } catch (e) { updOut.textContent = "⚠️ " + ((e && e.message) || e); }
      finally { btn.disabled = false; }
    });
    // ---- API keys live in the login manager, not in prefs: bound by hand
    for (const [id, name] of [["clitrans-gemini-key", "geminiApiKey"], ["clitrans-deepseek-key", "deepseekApiKey"], ["clitrans-openai-key", "openaiApiKey"]]) {
      const input = document.getElementById(id);
      if (!input) continue;
      input.value = api.getSecret(name);
      let timer = null;
      const save = () => { clearTimeout(timer); timer = null; api.setSecret(name, input.value).catch((e) => { out.textContent = tr("⚠️ API Key 保存失败：") + ((e && e.message) || e); }); };
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(save, 500); });
      input.addEventListener("change", save);
      window.addEventListener("unload", () => { if (timer) save(); });
    }

    // ---- model lists from the engine itself
    const fillModels = (engine, title, load) => async () => {
      out.textContent = tr("读取 {0} 模型列表…", title);
      try {
        const models = await load();
        const ml = document.getElementById("clitrans-" + engine + "-model");
        const popup = document.getElementById("clitrans-" + engine + "-model-popup");
        const keep = ml.value;
        popup.replaceChildren();
        for (const m of models) {
          const it = document.createXULElement("menuitem");
          it.setAttribute("label", m.id);
          it.setAttribute("value", m.id);
          if (m.description) it.setAttribute("description", m.description);
          popup.append(it);
        }
        ml.value = keep;
        out.textContent = tr("你的 {0} 可用模型（点模型框右侧箭头选择）：\n", title) +
          models.map((m) => "• " + m.id + (m.description ? " — " + m.description : "")).join("\n");
      } catch (e) { out.textContent = "⚠️ " + ((e && e.message) || e); }
    };
    // ---- ChatGPT accounts (one CODEX_HOME each)
    const fillAccounts = (list) => {
      const ml = document.getElementById("clitrans-codex-account");
      const popup = document.getElementById("clitrans-codex-account-popup");
      const keep = Zotero.Prefs.get("extensions.zotero.clitrans.codexAccount", true) || "auto";
      while (popup.children.length > 1) popup.lastChild.remove();
      for (const a of list) {
        const it = document.createXULElement("menuitem");
        it.setAttribute("label", tr("只用：{0}", a.name));
        it.setAttribute("value", a.id);
        it.setAttribute("description", a.home ? a.home.replace(/^\/Users\/[^/]+/, "~") : "~/.codex");
        popup.append(it);
      }
      ml.value = list.some((a) => a.id === keep) ? keep : "auto";
    };
    const detectAccounts = async (report) => {
      try {
        const list = await api.detectCodexAccounts();
        fillAccounts(list);
        if (report) out.textContent = tr("找到 {0} 个已登录的 GPT 账号：\n", list.length) +
          list.map((a) => "• " + a.name + " — " + (a.home || "~/.codex")).join("\n") +
          (list.length < 2 ? "\n\n" + tr("只有一个账号时无法自动切换。在其他目录登录 Codex 后，把目录填到「其他账号目录」，再点「检测账号」。") : "");
      } catch (e) { if (report) out.textContent = "⚠️ " + ((e && e.message) || e); }
    };
    fillAccounts(api.codexAccounts());
    if (!Zotero.Prefs.get("extensions.zotero.clitrans.codexAccounts", true)) detectAccounts(false);
    document.getElementById("clitrans-codex-accounts").addEventListener("command", () => detectAccounts(true));
    const addBtn = document.getElementById("clitrans-codex-add");
    let loggingIn = false;
    addBtn.addEventListener("command", async () => {
      if (loggingIn) { api.cancelCodexLogin(); return; }
      const v = { value: "" };
      if (!Services.prompt.prompt(window, "Verso", tr("给这个 ChatGPT 账号起个名字（例如「工作账号」）："), v, null, {})) return;
      loggingIn = true;
      addBtn.setAttribute("label", tr("取消登录"));
      out.textContent = tr("正在打开登录网页：请在浏览器里登录另一个 ChatGPT 账号，完成后回到这里。");
      try {
        const acct = await api.loginCodexAccount(v.value, {
          onURL: (url) => {
            out.textContent = tr("正在打开登录网页：请在浏览器里登录另一个 ChatGPT 账号，完成后回到这里。") + "\n\n" +
              tr("浏览器里已经登录了别的账号？把下面的网址复制到无痕窗口里打开：") + "\n" + url;
          },
        });
        fillAccounts(api.codexAccounts());
        out.textContent = "✓ " + tr("已添加账号「{0}」。选「自动」时，一个账号满载会自动换到另一个。", acct ? acct.name : v.value);
      } catch (e) { out.textContent = "⚠️ " + ((e && e.message) || e); }
      finally { loggingIn = false; addBtn.setAttribute("label", tr("添加账号…")); }
    });
    document.getElementById("clitrans-codex-remove").addEventListener("command", async () => {
      const id = document.getElementById("clitrans-codex-account").value;
      const a = api.codexAccounts().find((x) => x.id === id);
      if (!a) { out.textContent = tr("先在「GPT 账号」里选中要移除的账号。"); return; }
      if (!a.own) { out.textContent = tr("「{0}」不是在 Verso 里添加的，请在原来的地方管理它。", a.name); return; }
      if (!Services.prompt.confirm(window, "Verso", tr("移除账号「{0}」？这会删除 Verso 为它保存的登录信息，之后需要重新登录才能再用。", a.name))) return;
      try { fillAccounts(await api.removeCodexAccount(id)); out.textContent = "✓ " + tr("已移除账号「{0}」", a.name); }
      catch (e) { out.textContent = "⚠️ " + ((e && e.message) || e); }
    });
    document.getElementById("clitrans-codex-models").addEventListener("command", fillModels("codex", "Codex", () => api.listCodexModels()));
    document.getElementById("clitrans-gemini-models").addEventListener("command", fillModels("gemini", "Gemini API", () => api.listApiModels("gemini")));
    document.getElementById("clitrans-deepseek-models").addEventListener("command", fillModels("deepseek", "DeepSeek", () => api.listApiModels("deepseek")));
    document.getElementById("clitrans-openai-models").addEventListener("command", fillModels("openai", tr("自定义模型"), () => api.listApiModels("openai")));
    const envOut = document.getElementById("clitrans-env-out");
    let busy = false;
    document.getElementById("clitrans-env-check").addEventListener("command", async () => {
      if (busy) return;
      envOut.textContent = tr("检测中…");
      try { envOut.textContent = await api.checkEnvironment(); }
      catch (e) { envOut.textContent = "⚠️ " + ((e && e.message) || e); }
    });
    document.getElementById("clitrans-env-setup").addEventListener("command", async () => {
      if (busy) return;
      busy = true;
      const btn = document.getElementById("clitrans-env-setup");
      btn.disabled = true;
      let text = "";
      const log = (s) => {
        text = (text + "\n" + s).slice(-8000);
        envOut.textContent = text.trim();
        envOut.scrollTop = envOut.scrollHeight;
      };
      try {
        await api.setupEnvironment(log);
        log("\n" + await api.checkEnvironment());
      } catch (e) {
        const msg = String((e && e.message) || e);
        log(tr("\n⚠️ 配置中断：{0}\n可以再点一次「一键配置翻译环境」继续（已装好的部分会跳过）。", msg) +
          (/代理/.test(msg) ? "" : tr("网络慢时勾选「使用国内镜像」。")));
      } finally { busy = false; btn.disabled = false; }
    });
    document.getElementById("clitrans-detect").addEventListener("command", () => {
      const s = showSetup();
      out.textContent =
        "Codex: " + (s.codex || tr("未找到")) + "\nClaude Code: " + (s.claude || tr("未找到")) +
        "\nGemini: " + (s.gemini || tr("未配置（填 API Key 或安装 Gemini CLI）")) +
        "\nDeepSeek: " + (s.deepseek || tr("未配置（填 DeepSeek API Key）")) +
        "\n" + tr("自定义模型") + ": " + (s.openai || tr("未配置（可选）")) +
        "\npdf2zh_next: " + (s.pdf2zh || tr("未找到")) + "\n" + tr("本地接口：") + s.bridge;
    });
  }
  init();
})();
