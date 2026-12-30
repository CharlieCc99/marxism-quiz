/* ============================================================
   马原教材原文考点背诵页 - 交互与 Gist 云同步逻辑
   ============================================================ */
(function () {
  "use strict";

  const NOTES_STORAGE_KEY = "marxism_notes_progress_v1";
  const MAIN_STORAGE_KEY = "marxism_quiz_offline_v1";
  const SYNC_CFG_KEY = "marxism_quiz_sync_cfg_v1";
  const GIST_FILENAME = "marxism-quiz-sync.json";

  const META = window.MARXISM_NOTES_META || { chapters: [] };
  const NOTES = window.MARXISM_NOTES_DATA || [];
  const CHAPTER_MAP = new Map(META.chapters.map((c) => [c.id, c]));

  function loadProgress() {
    let data = { mastery: {}, times: {}, mode: "cloze" };
    try {
      const raw = localStorage.getItem(NOTES_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        data = { mastery: p.mastery || {}, times: p.times || {}, mode: p.mode || "cloze" };
      }
    } catch (e) {}
    try {
      const mainRaw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (mainRaw) {
        const main = JSON.parse(mainRaw);
        const mMap = main.notesMastery || {};
        const tMap = main.notesTimes || {};
        const ids = new Set([...Object.keys(data.mastery), ...Object.keys(mMap), ...Object.keys(data.times), ...Object.keys(tMap)]);
        ids.forEach((id) => {
          const ta = data.times[id] || (data.mastery[id] ? 1 : 0);
          const tb = tMap[id] || (mMap[id] ? 1 : 0);
          if (tb > ta) {
            if (mMap[id]) data.mastery[id] = mMap[id];
            else delete data.mastery[id];
            data.times[id] = tb;
          }
        });
      }
    } catch (e) {}
    return data;
  }

  function loadSyncCfg() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return { token: "", gistId: "", autoSync: true, lastSyncAt: 0 };
      const p = JSON.parse(raw);
      return { token: p.token || "", gistId: p.gistId || "", autoSync: p.autoSync !== false, lastSyncAt: p.lastSyncAt || 0 };
    } catch (e) {
      return { token: "", gistId: "", autoSync: true, lastSyncAt: 0 };
    }
  }

  function loadSharedTheme() {
    try {
      const raw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p?.settings?.theme) return p.settings.theme;
      }
    } catch (e) {}
    return localStorage.getItem("marxism_sub_theme") || "light";
  }

  function saveSharedTheme(t) {
    localStorage.setItem("marxism_sub_theme", t);
    try {
      const raw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        p.settings = p.settings || {};
        p.settings.theme = t;
        localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify(p));
      }
    } catch (e) {}
  }

  const prog = loadProgress();
  let syncCfg = loadSyncCfg();
  let theme = loadSharedTheme();
  let syncTimer = null;
  let syncInFlight = false;

  let filterChapter = "all";
  let filterFocus = "all";
  let filterMastery = "all";
  let searchKeyword = "";
  let allOpenOutline = false;
  const openIds = new Set();

  const $ = (id) => document.getElementById(id);
  const el = {
    noteMasteryPill: $("noteMasteryPill"),
    noteProgressDetail: $("noteProgressDetail"),
    noteProgressPct: $("noteProgressPct"),
    noteProgressBar: $("noteProgressBar"),
    noteSearchInput: $("noteSearchInput"),
    btnNoteClearSearch: $("btnNoteClearSearch"),
    noteChapterChips: $("noteChapterChips"),
    noteFocusChips: $("noteFocusChips"),
    noteMasteryFilter: $("noteMasteryFilter"),
    noteMatchText: $("noteMatchText"),
    notesList: $("notesList"),
    tocModal: $("tocModal"),
    tocBody: $("tocBody"),
    noteIconSun: $("noteIconSun"),
    noteIconMoon: $("noteIconMoon"),
    noteToast: $("noteToast")
  };

  let toastTimer = null;
  function showToast(msg) {
    el.noteToast.textContent = msg;
    el.noteToast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.noteToast.classList.add("hidden"), 2000);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function applyTheme() {
    const dark = theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    el.noteIconSun.classList.toggle("hidden", !dark);
    el.noteIconMoon.classList.toggle("hidden", dark);
  }

  function saveProgress(triggerCloud = false) {
    try {
      localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(prog));
      const mainRaw = localStorage.getItem(MAIN_STORAGE_KEY);
      const main = mainRaw ? JSON.parse(mainRaw) : {};
      main.notesMastery = { ...prog.mastery };
      main.notesTimes = { ...prog.times };
      localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify(main));
    } catch (e) {}
    if (triggerCloud) scheduleNoteSync();
  }

  function setSyncUI(st) {
    const dot = $("noteSyncDot");
    const txt = $("noteSyncText");
    if (!dot || !txt) return;
    dot.className = "sync-dot sync-" + st;
    txt.textContent = { idle: "未同步", ok: "已同步", busy: "同步中", pending: "待同步", err: "同步失败" }[st] || "云同步";
  }

  function scheduleNoteSync() {
    syncCfg = loadSyncCfg();
    if (!syncCfg.token || !syncCfg.gistId || !syncCfg.autoSync) return;
    setSyncUI("pending");
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncNotesGist(true), 1800);
  }

  async function syncNotesGist(silent = false) {
    syncCfg = loadSyncCfg();
    if (!syncCfg.token || !syncCfg.gistId) {
      setSyncUI("idle");
      if (!silent) showToast("请先点左上角返回选择题页，在「云同步」中完成配对");
      return;
    }
    if (!navigator.onLine) {
      setSyncUI("pending");
      if (!silent) showToast("当前离线，联网后自动同步");
      return;
    }
    if (syncInFlight) return;
    syncInFlight = true;
    setSyncUI("busy");
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, {
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${syncCfg.token}` }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const gist = await res.json();
      const fileObj = gist.files && gist.files[GIST_FILENAME];
      let remotePayload = { app: "marxism-quiz-sync", version: 2, updatedAt: Date.now(), data: {} };
      if (fileObj && fileObj.content) {
        try { remotePayload = JSON.parse(fileObj.content); } catch (e) {}
      }
      const rData = remotePayload.data || {};
      const rM = rData.notesMastery || {};
      const rT = rData.notesTimes || {};

      const ids = new Set([...Object.keys(prog.mastery), ...Object.keys(rM), ...Object.keys(prog.times), ...Object.keys(rT)]);
      const mergedM = {};
      const mergedT = {};
      ids.forEach((id) => {
        const ta = prog.times[id] || (prog.mastery[id] ? 1 : 0);
        const tb = rT[id] || (rM[id] ? 1 : 0);
        const val = ta >= tb ? (prog.mastery[id] || "") : (rM[id] || "");
        if (val) mergedM[id] = val;
        const mt = Math.max(ta, tb);
        if (mt > 1) mergedT[id] = mt;
      });

      prog.mastery = mergedM;
      prog.times = mergedT;
      saveProgress(false);

      const changed = JSON.stringify(mergedM) !== JSON.stringify(rM) || JSON.stringify(mergedT) !== JSON.stringify(rT);
      if (changed) {
        remotePayload.updatedAt = Date.now();
        remotePayload.data = { ...rData, notesMastery: mergedM, notesTimes: mergedT };
        const pRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, {
          method: "PATCH",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${syncCfg.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ files: { [GIST_FILENAME]: { content: JSON.stringify(remotePayload, null, 2) } } })
        });
        if (!pRes.ok) throw new Error(`HTTP ${pRes.status}`);
      }

      syncCfg.lastSyncAt = Date.now();
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncCfg));
      setSyncUI("ok");
      renderAll();
      if (!silent) showToast("教材考点背诵进度已云同步！");
    } catch (e) {
      setSyncUI("err");
      if (!silent) showToast("同步失败：请检查手机网络/代理或 Token 权限");
    } finally {
      syncInFlight = false;
    }
  }

  function renderRich(text, mode) {
    const escaped = escapeHtml(text);
    return escaped.replace(/\{\{([^}]+)\}\}/g, (_, kw) => {
      if (mode === "cloze") {
        return `<span class="kw-cloze" role="button" tabindex="0">${kw}</span>`;
      }
      return `<span class="kw-hl">${kw}</span>`;
    });
  }

  function getFilteredNotes() {
    const kw = searchKeyword.trim().toLowerCase();
    return NOTES.filter((n) => {
      if (filterChapter !== "all" && n.chapter !== filterChapter) return false;
      if (filterFocus === "p3" && n.priority < 3) return false;
      if (filterFocus !== "all" && filterFocus !== "p3" && !(n.examTypes || []).includes(filterFocus)) return false;

      const st = prog.mastery[n.id] || "none";
      if (filterMastery === "unmastered" && st === "mastered") return false;
      if (filterMastery === "none" && st !== "none") return false;
      if (filterMastery === "fuzzy" && st !== "fuzzy") return false;
      if (filterMastery === "mastered" && st !== "mastered") return false;

      if (kw) {
        const blob = [n.title, n.subSection, n.examGuide || "", ...(n.textbookQuotes || [])].join(" ").toLowerCase();
        if (!blob.includes(kw)) return false;
      }
      return true;
    });
  }

  function renderStats() {
    const total = NOTES.length;
    let mastered = 0, fuzzy = 0;
    NOTES.forEach((n) => {
      const st = prog.mastery[n.id] || "none";
      if (st === "mastered") mastered++;
      else if (st === "fuzzy") fuzzy++;
    });
    const pct = total ? Math.round((mastered / total) * 100) : 0;
    el.noteMasteryPill.textContent = `已熟 ${mastered}/${total}`;
    el.noteProgressDetail.textContent = `2023版教材原文精编 · 共 ${total} 考点 · 模糊 ${fuzzy} 个`;
    el.noteProgressPct.textContent = `${pct}%`;
    el.noteProgressBar.style.width = `${pct}%`;
  }

  function renderChips() {
    const counts = {};
    NOTES.forEach((n) => { counts[n.chapter] = (counts[n.chapter] || 0) + 1; });

    el.noteChapterChips.innerHTML = [
      `<button class="chip ${filterChapter === "all" ? "active" : ""}" data-ch="all" type="button">全部 (${NOTES.length})</button>`,
      ...META.chapters.map((c) => `
        <button class="chip ${filterChapter === c.id ? "active" : ""}" data-ch="${c.id}" type="button">
          ${escapeHtml(c.short)} (${counts[c.id] || 0})
        </button>
      `)
    ].join("");

    el.noteFocusChips.querySelectorAll(".chip").forEach((b) => {
      b.classList.toggle("active", b.dataset.focus === filterFocus);
    });

    document.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.nmode === prog.mode);
    });
  }

  function renderCards() {
    const list = getFilteredNotes();
    el.noteMatchText.textContent = `当前显示 ${list.length} / ${NOTES.length} 个考点`;

    if (list.length === 0) {
      el.notesList.innerHTML = `
        <div class="empty-box">
          <div style="font-size:34px;margin-bottom:8px">📭</div>
          <strong>没有匹配的知识点</strong>
          <p style="margin:6px 0 0;font-size:13px">试试切换章节、聚焦条件或清空搜索词。</p>
        </div>
      `;
      return;
    }

    el.notesList.innerHTML = list.map((n, idx) => {
      const chInfo = CHAPTER_MAP.get(n.chapter);
      const st = prog.mastery[n.id] || "none";
      const showBody = prog.mode !== "outline" || openIds.has(n.id);
      const prioHtml = n.priority === 3
        ? `<span class="badge badge-hot">🔥 必背核心</span>`
        : n.priority === 2
          ? `<span class="badge badge-brand">⭐ 高频重点</span>`
          : `<span class="badge badge-muted">常考补充</span>`;

      const typesHtml = (n.examTypes || []).map((t) => `<span class="badge badge-muted">易考${escapeHtml(t)}</span>`).join("");

      const quotesHtml = (n.textbookQuotes || [])
        .map((q) => `<div class="quote-item">${renderRich(q, prog.mode)}</div>`)
        .join("");

      return `
        <article id="card-${n.id}" class="n-card priority-${n.priority} ${st === "mastered" ? "mastered" : ""}" data-nid="${n.id}">
          <div class="n-head">
            ${prioHtml}
            <span class="badge badge-brand">${escapeHtml(chInfo?.short || n.chapter)}</span>
            ${typesHtml}
          </div>
          <div class="n-subsec">${escapeHtml(n.subSection)}</div>
          <h2 class="n-title">${idx + 1}. ${escapeHtml(n.title)}</h2>

          ${prog.mode === "outline" ? `
            <button class="outline-toggle" data-outline-toggle="${n.id}" type="button">
              ${showBody ? "▲ 收起教材原文" : "📖 默背完毕 · 展开核对教材原文"}
            </button>
          ` : ""}

          <div class="n-body ${showBody ? "" : "hidden"}">
            <div class="quote-label">教材原文核心表述</div>
            <div class="quote-list">${quotesHtml}</div>
            ${n.examGuide ? `<div class="exam-guide"><strong>🎯 命题切入与防坑：</strong>${escapeHtml(n.examGuide)}</div>` : ""}
            ${prog.mode === "cloze" ? `
              <div class="n-body-tools">
                <button class="mini-btn" data-reveal-note="${n.id}" type="button">翻开/遮住本条全部关键词</button>
              </div>
            ` : ""}
          </div>

          <div class="n-foot">
            <div class="mastery-btns">
              <button class="m-btn ${st === "none" ? "active-none" : ""}" data-set-nm="${n.id}" data-val="none" type="button">未背</button>
              <button class="m-btn ${st === "fuzzy" ? "active-fuzzy" : ""}" data-set-nm="${n.id}" data-val="fuzzy" type="button">模糊</button>
              <button class="m-btn ${st === "mastered" ? "active-mastered" : ""}" data-set-nm="${n.id}" data-val="mastered" type="button">已背熟 ✓</button>
            </div>
          </div>
        </article>
      `;
    }).join("");
  }

  function openTocModal() {
    el.tocBody.innerHTML = META.chapters.map((ch) => {
      const items = NOTES.filter((n) => n.chapter === ch.id);
      if (items.length === 0) return "";
      return `
        <div class="toc-group-title">${escapeHtml(ch.name)}（${items.length}）</div>
        ${items.map((n) => {
          const st = prog.mastery[n.id] || "none";
          const stLabel = st === "mastered" ? "✓ 已熟" : st === "fuzzy" ? "模糊" : "未背";
          return `
            <button class="toc-item" data-jump-nid="${n.id}" type="button">
              <span>${n.priority === 3 ? "🔥 " : ""}${escapeHtml(n.title)}</span>
              <span class="toc-status toc-st-${st}">${stLabel}</span>
            </button>
          `;
        }).join("")}
      `;
    }).join("");
    el.tocModal.classList.remove("hidden");
  }

  function renderAll() {
    renderStats();
    renderChips();
    renderCards();
  }

  function bindEvents() {
    $("btnNoteTheme").addEventListener("click", () => {
      theme = theme === "dark" ? "light" : "dark";
      saveSharedTheme(theme);
      applyTheme();
    });

    $("btnNoteSync").addEventListener("click", () => syncNotesGist(false));

    el.noteSearchInput.addEventListener("input", () => {
      searchKeyword = el.noteSearchInput.value;
      el.btnNoteClearSearch.classList.toggle("hidden", !searchKeyword);
      renderCards();
    });

    el.btnNoteClearSearch.addEventListener("click", () => {
      searchKeyword = "";
      el.noteSearchInput.value = "";
      el.btnNoteClearSearch.classList.add("hidden");
      renderCards();
    });

    el.noteChapterChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      filterChapter = btn.dataset.ch;
      renderAll();
    });

    el.noteFocusChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      filterFocus = btn.dataset.focus;
      renderAll();
    });

    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        prog.mode = btn.dataset.nmode;
        saveProgress(false);
        openIds.clear();
        allOpenOutline = false;
        renderAll();
      });
    });

    el.noteMasteryFilter.addEventListener("change", () => {
      filterMastery = el.noteMasteryFilter.value;
      renderCards();
    });

    el.notesList.addEventListener("click", (e) => {
      const cloze = e.target.closest(".kw-cloze");
      if (cloze) {
        cloze.classList.toggle("revealed");
        return;
      }

      const revBtn = e.target.closest("[data-reveal-note]");
      if (revBtn) {
        const card = revBtn.closest(".n-card");
        const clozes = Array.from(card.querySelectorAll(".kw-cloze"));
        const anyHidden = clozes.some((c) => !c.classList.contains("revealed"));
        clozes.forEach((c) => c.classList.toggle("revealed", anyHidden));
        return;
      }

      const outBtn = e.target.closest("[data-outline-toggle]");
      if (outBtn) {
        const nid = outBtn.dataset.outlineToggle;
        const card = outBtn.closest(".n-card");
        const body = card.querySelector(".n-body");
        const willOpen = body.classList.contains("hidden");
        body.classList.toggle("hidden", !willOpen);
        outBtn.textContent = willOpen ? "▲ 收起教材原文" : "📖 默背完毕 · 展开核对教材原文";
        if (willOpen) openIds.add(nid);
        else openIds.delete(nid);
        return;
      }

      const mBtn = e.target.closest("[data-set-nm]");
      if (mBtn) {
        const nid = mBtn.dataset.setNm;
        const val = mBtn.dataset.val;
        if (val === "none") delete prog.mastery[nid];
        else prog.mastery[nid] = val;
        prog.times[nid] = Date.now();
        saveProgress(true);
        renderStats();

        const card = mBtn.closest(".n-card");
        card.classList.toggle("mastered", val === "mastered");
        card.querySelectorAll(".m-btn").forEach((b) => {
          b.className = "m-btn" + (b.dataset.val === val ? ` active-${val}` : "");
        });
        if (filterMastery !== "all") renderCards();
        showToast(val === "mastered" ? "已标记为背熟 ✓" : val === "fuzzy" ? "已标记为模糊" : "已重置为未背");
      }
    });

    $("btnOpenToc").addEventListener("click", openTocModal);
    $("btnCloseToc").addEventListener("click", () => el.tocModal.classList.add("hidden"));
    el.tocModal.addEventListener("click", (e) => {
      if (e.target === el.tocModal) el.tocModal.classList.add("hidden");
    });

    el.tocBody.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-jump-nid]");
      if (!btn) return;
      const nid = btn.dataset.jumpNid;
      el.tocModal.classList.add("hidden");
      // 重置筛选确保目标考点可见
      filterChapter = "all";
      filterFocus = "all";
      filterMastery = "all";
      searchKeyword = "";
      el.noteSearchInput.value = "";
      el.noteMasteryFilter.value = "all";
      el.btnNoteClearSearch.classList.add("hidden");
      openIds.add(nid);
      renderAll();
      const target = document.getElementById("card-" + nid);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    $("btnNoteToggleAll").addEventListener("click", () => {
      if (prog.mode === "cloze") {
        const clozes = Array.from(el.notesList.querySelectorAll(".kw-cloze"));
        const anyHidden = clozes.some((c) => !c.classList.contains("revealed"));
        clozes.forEach((c) => c.classList.toggle("revealed", anyHidden));
        showToast(anyHidden ? "已翻开全部教材关键词" : "已重新遮住全部关键词");
      } else if (prog.mode === "outline") {
        allOpenOutline = !allOpenOutline;
        const list = getFilteredNotes();
        if (allOpenOutline) list.forEach((n) => openIds.add(n.id));
        else openIds.clear();
        renderCards();
      } else {
        prog.mode = "cloze";
        saveProgress(false);
        renderAll();
        showToast("已切换至原文挖空背诵模式");
      }
    });

    $("btnNoteTop").addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  function registerSW() {
    if ("serviceWorker" in navigator && (location.protocol === "http:" || location.protocol === "https:")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  applyTheme();
  bindEvents();
  renderAll();
  registerSW();
  setSyncUI(syncCfg.token && syncCfg.gistId ? "ok" : "idle");
  if (syncCfg.token && syncCfg.gistId && syncCfg.autoSync && navigator.onLine) {
    syncNotesGist(true);
  }
})();
