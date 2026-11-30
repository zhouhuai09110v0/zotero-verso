/* Verso (formerly 智译 CLI Translate) — Zotero 7+ bootstrap */
var CLITrans, popupHandler, toolbarHandler, prefPaneID;
const MENU_IDS = ["clitrans-sep", "clitrans-doc-translate", "clitrans-doc-layout", "clitrans-doc-cancel", "clitrans-summary", "clitrans-annotations", "clitrans-metadata", "clitrans-terms"];

function log(m) { try { Zotero.debug("[CLITrans] " + m); } catch (e) {} }

function install() {}

async function startup({ id, version, rootURI }) {
  await Zotero.initializationPromise;
  const scope = {};
  Services.scriptloader.loadSubScript(rootURI + "content/clitrans.js", scope);
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  Services.scriptloader.loadSubScript(rootURI + "content/i18n.js", scope);
  CLITrans = scope.createCLITrans({ Zotero, Subprocess, setTimeout, clearTimeout, Services, rootURI, pluginID: id, version, i18n: scope.VERSO_EN });
  Zotero.CLITrans = CLITrans;

  // a fresh install has no bridge token yet: show the welcome guide once; earlier users never see it
  const freshInstall = !Zotero.Prefs.get("clitrans.bridgeToken");
  if (!freshInstall && !Zotero.Prefs.get("clitrans.welcomeDone")) Zotero.Prefs.set("clitrans.welcomeDone", true);
  CLITrans.ensureTokens();
  CLITrans.migrateSecrets().catch((e) => Zotero.logError(e));
  try { CLITrans.registerEndpoints(); } catch (e) { log("endpoint register failed: " + e); }

  popupHandler = (event) => {
    try { CLITrans.buildPopup(event); } catch (e) { log("popup error: " + e); }
  };
  Zotero.Reader.registerEventListener("renderTextSelectionPopup", popupHandler, id);
  // toolbar: 排版 button; also hooks "modifier + click = translate this paragraph" into each new reader
  toolbarHandler = (event) => {
    try { CLITrans.buildToolbar(event); } catch (e) { log("toolbar error: " + e); }
  };
  Zotero.Reader.registerEventListener("renderToolbar", toolbarHandler, id);
  CLITrans.attachAllReaders(); // readers that were already open

  prefPaneID = await Zotero.PreferencePanes.register({
    pluginID: id,
    src: rootURI + "content/preferences.xhtml",
    scripts: [rootURI + "content/preferences.js"],
    label: "Verso",
    image: rootURI + "content/icons/icon96.png",
  });
  if (freshInstall) {
    Zotero.Prefs.set("clitrans.prefsTab", 0);
    setTimeout(() => { try { Zotero.Utilities.Internal.openPreferences(prefPaneID); } catch (e) { log("welcome: " + e); } }, 1500);
  }

  for (const win of Zotero.getMainWindows()) addToWindow(win);
  try { CLITrans.startAnnotationTranslation(); } catch (e) { log("annotation observer failed: " + e); }
  CLITrans.registerTitleColumn().catch((e) => log("title column failed: " + e));
  CLITrans.registerItemPane();
  try {
    CLITrans.startUpdateTimer(() => {
      const win = Zotero.getMainWindow();
      if (win && win.Zotero_Preferences) return;
      Zotero.Utilities.Internal.openPreferences(prefPaneID);
    });
  } catch (e) { log("update timer failed: " + e); }
  log("started " + version);
}

async function forSelected(window, fn) {
  for (const item of window.ZoteroPane.getSelectedItems()) {
    try {
      await fn(item);
    } catch (err) {
      if (err && err.cancelled) { log("cancelled"); return; } // the user cancelled: no error dialog
      log(err);
      Zotero.alert(window, "Verso", String((err && err.message) || err));
    }
  }
}

function addToWindow(window) {
  const doc = window.document;
  try { window.MozXULElement.insertFTLIfNeeded("verso.ftl"); } catch (e) { log("ftl: " + e); }
  const menu = doc.getElementById("zotero-itemmenu");
  if (!menu || doc.getElementById("clitrans-doc-translate")) return;
  const sep = doc.createXULElement("menuseparator");
  sep.id = "clitrans-sep";

  // ---- 整篇翻译: pick an engine; uses the layout chosen under 「Verso：排版」
  const mi = doc.createXULElement("menu");
  mi.id = "clitrans-doc-translate";
  mi.setAttribute("label", CLITrans.tr("Verso：整篇翻译（保留排版）"));
  const popup = doc.createXULElement("menupopup");
  popup.addEventListener("popupshowing", (ev) => {
    if (ev.target !== popup) return;
    popup.replaceChildren();
    const head = doc.createXULElement("menuitem");
    head.setAttribute("label", CLITrans.tr("当前排版：{0}", CLITrans.tr(CLITrans.LAYOUTS[CLITrans.docLayout()].label)));
    head.setAttribute("disabled", "true");
    popup.append(head, doc.createXULElement("menuseparator"));
    for (const engine of Object.keys(CLITrans.ENGINES)) {
      const e = CLITrans.ENGINES[engine];
      const it = doc.createXULElement("menuitem");
      it.setAttribute("label", CLITrans.engineLabel(engine) + CLITrans.tr(e.free ? " · 免费" : e.cli ? " · 用订阅额度" : " · 用 API/CLI 额度"));
      // all selected papers go into the queue at once; each shows its place in line
      it.addEventListener("command", () => {
        for (const item of window.ZoteroPane.getSelectedItems()) {
          CLITrans.translateDocument(item, window, engine).catch((err) => {
            if (err && err.cancelled) return;
            log(err);
            Zotero.alert(window, "Verso", String((err && err.message) || err));
          });
        }
      });
      popup.append(it);
    }
  });
  mi.append(popup);

  // ---- 排版: choose the default layout, or rebuild a layout from an existing translation
  const ml = doc.createXULElement("menu");
  ml.id = "clitrans-doc-layout";
  ml.setAttribute("label", CLITrans.tr("Verso：排版"));
  const lpopup = doc.createXULElement("menupopup");
  lpopup.addEventListener("popupshowing", (ev) => {
    if (ev.target !== lpopup) return;
    lpopup.replaceChildren();
    const cur = CLITrans.docLayout();
    for (const [k, l] of Object.entries(CLITrans.LAYOUTS)) {
      const it = doc.createXULElement("menuitem");
      it.setAttribute("type", "radio");
      it.setAttribute("label", CLITrans.tr(l.label));
      if (k === cur) it.setAttribute("checked", "true");
      it.addEventListener("command", () => Zotero.Prefs.set("clitrans.docLayout", k));
      lpopup.append(it);
    }
    lpopup.append(doc.createXULElement("menuseparator"));
    const re = doc.createXULElement("menuitem");
    re.setAttribute("label", CLITrans.tr("按当前排版重新生成（已译段落不重复翻译）"));
    re.addEventListener("command", () => forSelected(window, (item) => CLITrans.relayoutDocument(item, window)));
    lpopup.append(re);
  });
  ml.append(lpopup);

  // ---- 取消整篇翻译: only shown while one is running
  const mc = doc.createXULElement("menuitem");
  mc.id = "clitrans-doc-cancel";
  mc.setAttribute("label", CLITrans.tr("Verso：取消整篇翻译"));
  mc.hidden = true;
  mc.addEventListener("command", () => {
    const jobs = CLITrans.runningDocJobs();
    if (!jobs.length) return;
    const names = jobs.map((j) => "· " + j.title).join("\n");
    if (Services.prompt.confirm(window, "Verso", CLITrans.tr("取消正在进行的整篇翻译？\n{0}\n\n已经翻译好的段落会保存在本地缓存里，下次重新翻译不会重复消耗额度。", names))) CLITrans.cancelDocJobs();
  });
  menu.addEventListener("popupshowing", (ev) => {
    if (ev.target !== menu) return;
    const n = CLITrans ? CLITrans.runningDocJobs().length : 0;
    mc.hidden = !n;
    mc.setAttribute("label", n > 1 ? CLITrans.tr("Verso：取消整篇翻译（{0} 个）", n) : CLITrans.tr("Verso：取消整篇翻译"));
  });

  // ---- 一键速读 and 高亮翻译
  const ms = doc.createXULElement("menuitem");
  ms.id = "clitrans-summary";
  ms.setAttribute("label", CLITrans.tr("Verso：一键速读（生成阅读笔记）"));
  ms.addEventListener("command", () => forSelected(window, (item) => CLITrans.summarizePaper(item)));
  const ma = doc.createXULElement("menuitem");
  ma.id = "clitrans-annotations";
  ma.setAttribute("label", CLITrans.tr("Verso：翻译全部高亮（写进批注评论）"));
  ma.addEventListener("command", () => forSelected(window, (item) => CLITrans.translateAllAnnotations(item)));

  // ---- titles & abstracts of all selected items at once; glossary terms from one paper
  const mm = doc.createXULElement("menuitem");
  mm.id = "clitrans-metadata";
  mm.setAttribute("label", CLITrans.tr("Verso：翻译标题和摘要"));
  mm.addEventListener("command", async () => {
    try { await CLITrans.translateMetadata(window.ZoteroPane.getSelectedItems()); }
    catch (err) { log(err); Zotero.alert(window, "Verso", String((err && err.message) || err)); }
  });
  const mt = doc.createXULElement("menuitem");
  mt.id = "clitrans-terms";
  mt.setAttribute("label", CLITrans.tr("Verso：从这篇提取术语（加入术语表）"));
  mt.addEventListener("command", () => forSelected(window, (item) => CLITrans.suggestTerms(item, window)));

  menu.append(sep, mi, ml, mc, ms, ma, mm, mt);
}

function removeFromWindow(window) {
  try { const l = window.document.querySelector('[href="verso.ftl"]'); if (l) l.remove(); } catch (e) {}
  for (const id of MENU_IDS) {
    const el = window.document.getElementById(id);
    if (el) el.remove();
  }
}

function onMainWindowLoad({ window }) { addToWindow(window); }
function onMainWindowUnload({ window }) { removeFromWindow(window); }

function shutdown() {
  try { Zotero.Reader.unregisterEventListener("renderTextSelectionPopup", popupHandler); } catch (e) {}
  try { Zotero.Reader.unregisterEventListener("renderToolbar", toolbarHandler); } catch (e) {}
  try { CLITrans && CLITrans.detachAllReaders(); } catch (e) {}
  try { CLITrans && CLITrans.stopUpdateTimer(); } catch (e) {}
  try { CLITrans && CLITrans.killAllProcesses(); } catch (e) {}
  try { CLITrans && CLITrans.stopAnnotationTranslation(); } catch (e) {}
  try { CLITrans && CLITrans.unregisterTitleColumn(); } catch (e) {}
  try { CLITrans && CLITrans.unregisterItemPane(); } catch (e) {}
  try { CLITrans && CLITrans.unregisterEndpoints(); } catch (e) {}
  try { if (prefPaneID) Zotero.PreferencePanes.unregister(prefPaneID); } catch (e) {}
  for (const win of Zotero.getMainWindows()) removeFromWindow(win);
  delete Zotero.CLITrans;
  CLITrans = null;
}

function uninstall() {}
