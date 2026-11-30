  // ------------------------------------- paragraph translation (modifier key + click)
  /** Pure: the paragraph around a PDF point, from Zotero's per-page char list. */
  function findParagraph(chars, x, y) {
    if (!Array.isArray(chars) || !chars.length) return null;
    let hit = -1, best = Infinity;
    for (let i = 0; i < chars.length; i++) {
      const r = chars[i].rect;
      if (!r) continue;
      const dx = x < r[0] ? r[0] - x : x > r[2] ? x - r[2] : 0;
      const dy = y < r[1] ? r[1] - y : y > r[3] ? y - r[3] : 0;
      const d = dx * dx + dy * dy;
      if (d < best) { best = d; hit = i; if (!d) break; }
    }
    if (hit < 0 || best > 30 * 30) return null;
    // Zotero's paragraphBreakAfter misses breaks between justified paragraphs, so rebuild lines and
    // also break at indents, short last lines and large vertical gaps (PDF space: y grows upward).
    const lines = [];
    let cur = null;
    for (let i = 0; i < chars.length; i++) {
      const r = chars[i].rect;
      if (!cur) cur = { a: i, b: i, r: r ? r.slice() : [Infinity, Infinity, -Infinity, -Infinity] };
      cur.b = i;
      if (r) {
        cur.r[0] = Math.min(cur.r[0], r[0]); cur.r[1] = Math.min(cur.r[1], r[1]);
        cur.r[2] = Math.max(cur.r[2], r[2]); cur.r[3] = Math.max(cur.r[3], r[3]);
      }
      if (chars[i].lineBreakAfter || chars[i].paragraphBreakAfter || i === chars.length - 1) {
        cur.pb = !!chars[i].paragraphBreakAfter;
        lines.push(cur);
        cur = null;
      }
    }
    // pieces printed on one visual row (a stacked fraction, an equation and its number) become one row
    const charH = (l) => {
      const hs = [];
      for (let k = l.a; k <= l.b; k++) { const r = chars[k].rect; if (r && chars[k].c && chars[k].c.trim()) hs.push(r[3] - r[1]); }
      hs.sort((x, y) => x - y);
      return hs.length ? hs[Math.floor(hs.length / 2)] : l.r[3] - l.r[1];
    };
    const rows = [];
    for (const l of lines) {
      const p = rows[rows.length - 1];
      const vo = p ? Math.min(p.r[3], l.r[3]) - Math.max(p.r[1], l.r[1]) : -1; // vertical overlap
      if (p && vo > 0.3 * Math.min(p.r[3] - p.r[1], l.r[3] - l.r[1]) && l.r[0] < p.r[2] + 40 && l.r[2] > p.r[0] - 40) {
        p.b = l.b; p.pb = l.pb;
        p.r = [Math.min(p.r[0], l.r[0]), Math.min(p.r[1], l.r[1]), Math.max(p.r[2], l.r[2]), Math.max(p.r[3], l.r[3])];
        p.fs = Math.max(p.fs, charH(l));
      } else rows.push(Object.assign({}, l, { r: l.r.slice(), fs: charH(l) }));
    }
    const L = rows.findIndex((l) => hit >= l.a && hit <= l.b);
    const h = Math.max(4, rows[L].fs); // font size from the characters: math inflates the row's box
    const W = (l) => l.r[2] - l.r[0];
    const overlapX = (up, down) => Math.min(up.r[2], down.r[2]) - Math.max(up.r[0], down.r[0]) > 0.4 * Math.min(W(up), W(down));
    const gapOf = (up, down) => up.r[1] - down.r[3];
    // the page's usual space between two rows of a paragraph (double-spaced manuscripts leave more than a
    // line height between rows): median of the gaps between consecutive rows of the same column
    const gaps = [];
    for (let k = 0; k + 1 < rows.length; k++) {
      const g = gapOf(rows[k], rows[k + 1]);
      if (overlapX(rows[k], rows[k + 1]) && g > 0 && g < 2.5 * h) gaps.push(g);
    }
    gaps.sort((x, y) => x - y);
    const lead = gaps.length >= 3 ? gaps[Math.floor(gaps.length / 2)] : 0;
    const near = (up, down) => {
      const gap = gapOf(up, down);
      return overlapX(up, down) && gap < Math.max(0.9 * h, 1.45 * lead) && gap > -0.6 * h;
    };
    let lo = L, hi = L;
    while (lo > 0 && near(rows[lo - 1], rows[lo])) lo--;
    while (hi < rows.length - 1 && near(rows[hi], rows[hi + 1])) hi++;
    let left = Infinity, right = -Infinity;
    for (let k = lo; k <= hi; k++) { left = Math.min(left, rows[k].r[0]); right = Math.max(right, rows[k].r[2]); }
    const breaksBetween = (up, down) => {
      const gap = gapOf(up, down);
      if (down.r[0] - left > 0.8 * h) return true;        // indented first line, or a displayed equation
      if (up.r[0] - left > 3 * h) return true;            // after a displayed (centred / indented) equation
      if (right - up.r[2] > 2.2 * h) return true;          // short last line
      if (Math.abs(up.fs - down.fs) > 0.14 * Math.max(up.fs, down.fs)) return true; // header / caption font
      if (lead && gap > 1.3 * lead) return true;           // extra space between paragraphs
      // Zotero sometimes flags a paragraph end inside a justified paragraph (often next to formulas):
      // trust the flag only when the row does not run to the right margin
      return up.pb && right - up.r[2] > 1.0 * h;
    };
    let a = L, b = L;
    while (a > lo && !breaksBetween(rows[a - 1], rows[a])) a--;
    while (b < hi && !breaksBetween(rows[b], rows[b + 1])) b++;
    a = rows[a].a;
    b = rows[b].b;
    let text = "";
    const rect = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = a; i <= b; i++) {
      const c = chars[i];
      text += c.c == null ? "" : c.c;
      if (c.lineBreakAfter) text += "\n";
      else if (c.spaceAfter) text += " ";
      const r = c.rect;
      if (r) {
        rect[0] = Math.min(rect[0], r[0]); rect[1] = Math.min(rect[1], r[1]);
        rect[2] = Math.max(rect[2], r[2]); rect[3] = Math.max(rect[3], r[3]);
      }
    }
    return { text, rect, start: a, end: b, fs: h };
  }
  // ---- a paragraph cut off at the bottom of a column or page continues at the top of the next one
  const TERMINAL_END = /[.!?。！？:：;；]["'”’)\]]*\s*$/;
  const NOT_BODY = /https?:\/\/|www\.|doi\.org|@\w+\.\w|©|Downloaded from|Electronic copy available|All rights reserved/i;
  const pageBandCache = new WeakMap();
  /** [bottom, top] of the text on a page, PDF units. */
  function pageBand(chars) {
    let band = pageBandCache.get(chars);
    if (!band) {
      let lo = Infinity, hi = -Infinity;
      for (const c of chars) if (c.rect && c.c && c.c.trim()) { lo = Math.min(lo, c.rect[1]); hi = Math.max(hi, c.rect[3]); }
      band = [lo, hi];
      pageBandCache.set(chars, band);
    }
    return band;
  }
  /** A running head / foot: one line at the very top or bottom of the page that does not continue a sentence. */
  function isPageMargin(chars, p, text) {
    if (p.rect[3] - p.rect[1] > 1.8 * p.fs || /^[a-z]/.test(text)) return false;
    const [lo, hi] = pageBand(chars);
    return p.rect[3] >= hi - 2.5 * p.fs || p.rect[1] <= lo + 2.5 * p.fs;
  }
  /** The nearest body paragraph from char k walking forward (step 1) or back (-1): skips running heads,
   *  page numbers, footnotes and captions in another size, links and e-mail lines. */
  function bodyParagraphFrom(chars, k, step, ref) {
    for (let tries = 0; tries < 6; tries++) {
      while (k >= 0 && k < chars.length && !(chars[k].rect && chars[k].c && chars[k].c.trim())) k += step;
      if (k < 0 || k >= chars.length) return null;
      const r = chars[k].rect;
      const p = findParagraph(chars, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
      if (!p) return null;
      const t = cleanSelection(p.text);
      if (Math.abs(p.fs - ref.fs) <= 0.14 * Math.max(p.fs, ref.fs) && t.length >= 20 && !NOT_BODY.test(t) && !isPageMargin(chars, p, t)) return p;
      k = step > 0 ? p.end + 1 : p.start - 1;
    }
    return null;
  }
  /** Is there body-size text in the same column below (dir -1) or above (dir 1) the paragraph? The page's
   *  running head / foot band and text in other sizes (footnotes, captions, headings) do not count. */
  function bodyTextBeside(chars, para, dir) {
    const [lo, hi] = pageBand(chars);
    let n = 0;
    for (let i = 0; i < chars.length; i++) {
      if (i >= para.start && i <= para.end) continue;
      const c = chars[i], r = c.rect;
      if (!r || !c.c || !c.c.trim()) continue;
      if (r[2] <= para.rect[0] || r[0] >= para.rect[2]) continue;
      if (Math.abs(r[3] - r[1] - para.fs) > 0.2 * para.fs) continue;
      const cy = (r[1] + r[3]) / 2;
      if (dir < 0 ? cy > para.rect[1] - 0.2 * para.fs || r[1] <= lo + 2.5 * para.fs
        : cy < para.rect[3] + 0.2 * para.fs || r[3] >= hi - 2.5 * para.fs) continue;
      if (++n >= 15) return true;
    }
    return false;
  }
  // a sentence that stops at a comma or on one of these words goes on, whatever the next line starts with
  const UNFINISHED_END = /(?:,|\b(?:the|a|an|of|and|or|in|on|to|by|for|with|from|that|as|at|is|are|be|than|between|under|into|we|our|its|their|this|these))$/;
  /** Pure: { before, after } — the rest of a paragraph the click found only part of, in the previous /
   *  next column of the same page (where: "column") or on the neighbouring page (where: "page").
   *  A paragraph goes on only from the bottom of its column (no body text below it) without closing
   *  punctuation, into the top of the next column (higher up and to the right) or of the next page, and only
   *  when the next part starts in lower case or the sentence visibly stops mid-way. Headings, author lines
   *  and other short lines never continue. */
  function paragraphContinuation(chars, para, { next, prev } = {}) {
    const out = { before: null, after: null };
    // running text, not a heading, caption, author line or formula
    const prose = (t) => t.length >= 40 && !NOT_BODY.test(t) && /[a-z]{3,}\s+[a-z]{2,}\s+[a-z]{2,}/.test(t) &&
      !/^(?:Fig(?:ure)?|Table|Tab|Scheme|Algorithm|Exhibit)\.?\s*\d/i.test(t);
    const text = cleanSelection(para && para.text);
    if (!text || !prose(text)) return out;
    const overlaps = (p) => p.start <= para.end && p.end >= para.start;
    const fits = (p) => Math.abs(p.fs - para.fs) <= 0.14 * Math.max(p.fs, para.fs);
    const w = para.rect[2] - para.rect[0], mid = (r) => (r[0] + r[2]) / 2;
    const joins = (tail, head) => prose(tail) && prose(head) && !TERMINAL_END.test(tail) && (/^[a-z]/.test(head) || UNFINISHED_END.test(tail));
    if (!TERMINAL_END.test(text) && !bodyTextBeside(chars, para, -1)) {
      let p = null, where = null, k = para.end + 1;
      for (let tries = 0; tries < 4 && !p; tries++) {
        const q = bodyParagraphFrom(chars, k, 1, para);
        if (!q) break;
        if (!overlaps(q) && q.rect[3] > para.rect[1] + para.fs && mid(q.rect) > mid(para.rect) + 0.3 * w) { p = q; where = "column"; }
        k = q.end + 1;
      }
      if (!p && !bodyParagraphFrom(chars, para.end + 1, 1, para) && next && next.length) { p = bodyParagraphFrom(next, 0, 1, para); where = "page"; }
      const head = p && fits(p) && cleanSelection(p.text);
      if (head && joins(text, head)) out.after = { where, para: p };
    }
    if (!bodyTextBeside(chars, para, 1)) {
      let p = null, where = null, k = para.start - 1;
      for (let tries = 0; tries < 4 && !p; tries++) {
        const q = bodyParagraphFrom(chars, k, -1, para);
        if (!q) break;
        if (!overlaps(q) && q.rect[1] < para.rect[3] - para.fs && mid(q.rect) < mid(para.rect) - 0.3 * w) { p = q; where = "column"; }
        k = q.start - 1;
      }
      if (!p) {
        const earlier = bodyParagraphFrom(chars, para.start - 1, -1, para);
        if ((!earlier || earlier.rect[1] >= para.rect[3] - para.fs) && prev && prev.length) { p = bodyParagraphFrom(prev, prev.length - 1, -1, para); where = "page"; }
      }
      const tail = p && fits(p) && cleanSelection(p.text);
      if (tail && joins(tail, text)) out.before = { where, para: p };
    }
    return out;
  }
  /** Joins the parts, mending a word hyphenated across the break. */
  function joinParagraphParts(parts) {
    return parts.map((t) => cleanSelection(t)).filter(Boolean)
      .reduce((acc, t) => (!acc ? t : /[a-z]-$/.test(acc) && /^[a-z]/.test(t) ? acc.slice(0, -1) + t : acc + " " + t), "");
  }
  const MODIFIERS = { alt: "altKey", ctrl: "ctrlKey", meta: "metaKey", shift: "shiftKey" };
  function modifierDown(ev) {
    const key = MODIFIERS[pref("paraModifier") || "alt"];
    return !!key && !!ev[key];
  }
  function pageOf(ev) {
    const t = ev.target;
    if (!t || !t.closest || t.closest(".clitrans-para-box")) return null;
    return t.closest(".page[data-page-number]");
  }
  function paraEngine() {
    const e = pref("paraEngine");
    return ENGINES[e] ? e : defaultEngine();
  }
  async function paragraphClick(ev, reader, pv, w) {
    const pageEl = pageOf(ev);
    if (!pageEl) return;
    const idx = Number(pageEl.dataset.pageNumber) - 1;
    const view = w.PDFViewerApplication.pdfViewer.getPageView(idx);
    if (!view || !view.viewport || !view.div) return;
    const host = view.div;
    const hr = host.getBoundingClientRect();
    // pdf.js lives in a content compartment: passing our arrays into its helpers throws
    // "Permission denied", so apply the viewport transform here.
    const [a, b, c, d, e, f] = Array.from(view.viewport.transform, Number);
    const det = a * d - b * c || 1;
    const toPdf = (vx, vy) => [(d * (vx - e) - c * (vy - f)) / det, (a * (vy - f) - b * (vx - e)) / det];
    const toView = (x, y) => [a * x + c * y + e, b * x + d * y + f];
    const [px, py] = toPdf(ev.clientX - hr.left - host.clientLeft, ev.clientY - hr.top - host.clientTop);
    const page = pv._pdfPages && pv._pdfPages[idx];
    const para = findParagraph(page && page.chars, px, py);
    const doc = w.document;
    // The card lives in the scrolling viewer, not in the page: a page clips its children, which used to
    // cut the card off for paragraphs near the bottom edge.
    const layer = host.offsetParent || host.parentNode;
    const toast = (msg) => {
      const tip = doc.createElement("div");
      tip.className = "clitrans-para-mark";
      tip.textContent = msg;
      tip.style.cssText = "position:absolute;z-index:9999;pointer-events:none;padding:5px 12px;border-radius:999px;" +
        "font:500 12px system-ui,sans-serif;background:" + UI.ink + ";color:#fff;white-space:nowrap;" +
        "left:" + (host.offsetLeft + ev.clientX - hr.left + 12) + "px;top:" + (host.offsetTop + ev.clientY - hr.top + 12) + "px;";
      layer.append(tip);
      env.setTimeout(() => { const a = anim(tip, [{ opacity: 1 }, { opacity: 0 }], { duration: 300 }); env.setTimeout(() => tip.remove(), a ? 280 : 0); }, 1500);
    };
    if (!page || !page.chars) { toast(tr("这一页的文字还在加载，稍后再试")); return; }
    if (!para || !cleanSelection(para.text)) { toast(tr("这里没有识别到段落文字")); return; }
    // the rest of a paragraph that runs over into the next column / page (or comes from the previous one)
    let cont = { before: null, after: null };
    try {
      if (pref("paraAcrossColumns") !== false) {
        // the reader only has the text of pages it has shown: fetch the neighbour the paragraph may run into
        const s0 = cleanSelection(para.text);
        const want = [!TERMINAL_END.test(s0) && idx + 1, /^[a-z]/.test(s0) && idx - 1]
          .filter((i) => i !== false && i >= 0 && !(pv._pdfPages && pv._pdfPages[i]));
        if (want.length && typeof pv._ensureBasicPageData === "function") {
          await Promise.race([Promise.all(want.map((i) => pv._ensureBasicPageData(i).catch(() => {}))), sleep(1500)]);
        }
        const nb = (i) => { const pg = pv._pdfPages && pv._pdfPages[i]; return pg && pg.chars; };
        cont = paragraphContinuation(page.chars, para, { next: nb(idx + 1), prev: nb(idx - 1) });
      }
    } catch (e) { LOG("continuation lookup failed", e); }
    const source = joinParagraphParts([cont.before && cont.before.para.text, para.text, cont.after && cont.after.para.text]);
    const contNote = [cont.before && tr(cont.before.where === "page" ? "含上一页" : "含上一栏"),
      cont.after && tr(cont.after.where === "page" ? "含下一页" : "含下一栏")].filter(Boolean).join(tr("、"));
    const id = "clitrans-para-" + idx + "-" + para.start;
    const old = doc.getElementById(id);
    if (old && old._clitransClose) { old._clitransClose(); return; } // click again to close

    const mark = doc.createElement("div");
    mark.className = "clitrans-para-mark";
    mark.style.cssText = "position:absolute;pointer-events:none;z-index:9998;border-radius:6px;" +
      "outline:2px solid " + UI.teal + ";outline-offset:4px;background:rgba(15,110,110,.07);";
    // dashed outlines on the parts in the other column of this page
    const extraMarks = [cont.before, cont.after].filter((c) => c && c.where === "column").map((c) => {
      const m = doc.createElement("div");
      m.className = "clitrans-para-mark";
      m.style.cssText = "position:absolute;pointer-events:none;z-index:9998;border-radius:6px;" +
        "outline:2px dashed " + UI.teal + ";outline-offset:4px;background:rgba(15,110,110,.04);";
      m._rect = c.para.rect;
      return m;
    });
    const dark = prefersDark(doc);
    const box = doc.createElement("div");
    box.id = id;
    box.className = "clitrans-para-box";
    box.style.cssText =
      "position:absolute;z-index:9999;box-sizing:border-box;padding:11px 14px 10px;border-radius:8px;" +
      "background:" + (dark ? THEMES.tealDark.card : UI.tealSoft) + ";border-left:5px solid " + (dark ? THEMES.tealDark.accent : UI.teal) + ";" +
      "box-shadow:0 8px 24px rgba(0,0,0,.20);";
    // positions follow the page: zooming resizes the page div, which re-runs place()
    const drag = { dx: 0, dy: 0 }; // where the user dragged the card, relative to its place under the paragraph
    const place = () => {
      const [a2, b2, c2, d2, e2, f2] = Array.from(view.viewport.transform, Number);
      const tv = (x, y) => [a2 * x + c2 * y + e2, b2 * x + d2 * y + f2];
      const p1 = tv(para.rect[0], para.rect[1]), p2 = tv(para.rect[2], para.rect[3]);
      const ox = host.offsetLeft + host.clientLeft, oy = host.offsetTop + host.clientTop;
      const left = Math.min(p1[0], p2[0]), right = Math.max(p1[0], p2[0]);
      const top = Math.min(p1[1], p2[1]), bottom = Math.max(p1[1], p2[1]);
      mark.style.left = ox + left + "px"; mark.style.top = oy + top + "px";
      mark.style.width = right - left + "px"; mark.style.height = bottom - top + "px";
      for (const m of extraMarks) {
        const q1 = tv(m._rect[0], m._rect[1]), q2 = tv(m._rect[2], m._rect[3]);
        m.style.left = ox + Math.min(q1[0], q2[0]) + "px"; m.style.top = oy + Math.min(q1[1], q2[1]) + "px";
        m.style.width = Math.abs(q2[0] - q1[0]) + "px"; m.style.height = Math.abs(q2[1] - q1[1]) + "px";
      }
      const width = Math.max(right - left + 8, 340);
      box.style.width = width + "px";
      box.style.left = ox + Math.max(4, Math.min(left - 4, host.clientWidth - width - 4)) + drag.dx + "px";
      box.style.top = oy + bottom + 12 + drag.dy + "px";
    };
    // keep the card on screen with the smallest scroll, also when it grows once the translation arrives
    const reveal = () => {
      try {
        const sc = doc.getElementById("viewerContainer") || layer;
        const over = box.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 14;
        if (over > 0) sc.scrollBy({ top: over, behavior: "smooth" });
      } catch (e) {}
    };
    let ro = null;
    const close = () => { try { ro && ro.disconnect(); } catch (e) {} mark.remove(); for (const m of extraMarks) m.remove(); box.remove(); };
    box._clitransClose = close;
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel"]) {
      box.addEventListener(type, (e) => e.stopPropagation());
    }
    const panel = buildTranslatePanel(doc, {
      source, attachmentID: reader.itemID, pageLabel: view.pageLabel || String(idx + 1),
      engine: paraEngine(), auto: true, theme: dark ? "tealDark" : "teal", onClose: close, note: contNote,
      // the picture shows only the clicked part: a paragraph joined across a break is translated from text
      vision: contNote ? null : { snapshot: () => snapshotPage(view, para.rect, w) },
      qa: {
        context: async () => {
          const it = Zotero.Items.get(reader.itemID), parent = it && it.parentItem;
          return {
            title: parent ? parent.getField("title") : "",
            abstract: parent ? parent.getField("abstractNote") : "",
            pageText: pref("qaPageContext") === false ? "" : pageTextOf(page && page.chars),
            mathy: looksMathy(source),
            snapshot: (what) => snapshotPage(view, what === "page" ? null : para.rect, w),
          };
        },
      },
    });
    box.append(panel.root);
    // a grip to drag the card aside; double-click it to put the card back under the paragraph
    const grip = doc.createElement("div");
    grip.textContent = "⠿";
    grip.title = tr("拖动卡片（双击复位）");
    grip.style.cssText = "position:absolute;top:3px;right:7px;cursor:grab;font-size:14px;line-height:1;opacity:.5;user-select:none;padding:2px 3px;";
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX - drag.dx, sy = e.clientY - drag.dy;
      try { grip.setPointerCapture(e.pointerId); } catch (err) {}
      grip.style.cursor = "grabbing";
      const move = (m) => { drag.dx = m.clientX - sx; drag.dy = m.clientY - sy; place(); };
      const up = () => {
        try { grip.releasePointerCapture(e.pointerId); } catch (err) {}
        grip.style.cursor = "grab";
        // the reader's own listeners may have started a text selection under the card while dragging
        try { w.getSelection().removeAllRanges(); } catch (err) {}
        try { pv._setSelectionRanges(); if (pv._render) pv._render(); } catch (err) {}
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", up);
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", up);
    });
    grip.addEventListener("dblclick", (e) => { e.stopPropagation(); drag.dx = 0; drag.dy = 0; place(); });
    box.appendChild(grip);
    place();
    layer.append(mark, ...extraMarks, box);
    // the page also moves without changing size when the viewer is resized (side pane opened / closed)
    try { ro = new w.ResizeObserver(() => { try { place(); reveal(); } catch (e) {} }); ro.observe(host); ro.observe(layer); } catch (e) { LOG(e); }
    for (const m of [mark, ...extraMarks]) anim(m, [{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
    anim(box, [{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
    try { ro.observe(box); } catch (e) {}
    reveal();
  }
  const attachedWins = new Map(); // PDF iframe window -> listeners
  async function attachReader(reader) {
    try {
      if (!reader || (reader._type && reader._type !== "pdf")) return;
      let pv = null, w = null;
      for (let i = 0; i < 160; i++) {
        pv = reader._internalReader && reader._internalReader._primaryView;
        const cand = pv && pv._iframeWindow;
        if (cand && cand.PDFViewerApplication && cand.PDFViewerApplication.pdfViewer && pv._pdfPages) { w = cand; break; }
        await sleep(250);
      }
      if (!w || attachedWins.has(w)) return;
      // swallow the whole press so the reader does not start a text selection under the modifier
      const onDown = (ev) => {
        if (ev.button === 0 && modifierDown(ev) && pageOf(ev)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
      };
      const onClick = (ev) => {
        if (ev.button !== 0 || !modifierDown(ev) || !pageOf(ev)) return;
        ev.preventDefault();
        ev.stopPropagation();
        paragraphClick(ev, reader, pv, w).catch((e) => LOG("paragraph click failed", e));
        // the reader's own capture listeners run before ours and may have started a selection
        env.setTimeout(() => {
          try { w.getSelection().removeAllRanges(); } catch (e) {}
          try { pv._setSelectionRanges(); if (pv._render) pv._render(); } catch (e) {}
        }, 0);
      };
      for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick"]) w.addEventListener(t, onDown, true);
      w.addEventListener("click", onClick, true);
      attachedWins.set(w, { onDown, onClick });
    } catch (e) { LOG("attachReader failed", e); }
  }
  function attachAllReaders() {
    try { for (const r of Zotero.Reader._readers || []) attachReader(r); } catch (e) { LOG(e); }
  }
  function detachAllReaders() {
    for (const [w, h] of attachedWins) {
      try {
        for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick"]) w.removeEventListener(t, h.onDown, true);
        w.removeEventListener("click", h.onClick, true);
        for (const el of w.document.querySelectorAll(".clitrans-para-box,.clitrans-para-mark")) el.remove();
      } catch (e) {}
    }
    attachedWins.clear();
  }

