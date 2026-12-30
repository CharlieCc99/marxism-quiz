/* ============================================================
   马原主观题手机背诵页 - 交互逻辑
   ============================================================ */
(function () {
  "use strict";

  const SUB_STORAGE_KEY = "marxism_subjective_progress_v1";
  const MAIN_STORAGE_KEY = "marxism_quiz_offline_v1";
  const SYNC_CFG_KEY = "marxism_quiz_sync_cfg_v1";
  const GIST_FILENAME = "marxism-quiz-sync.json";

  const META = window.MARXISM_SUBJECTIVE_META || { sections: [], types: [] };
  const QUESTIONS = window.MARXISM_SUBJECTIVE_QUESTIONS || [];
  const SECTION_MAP = new Map(META.sections.map((s) => [s.id, s]));
  const TYPE_MAP = new Map(META.types.map((t) => [t.id, t]));

  // 加载持久化掌握度（none | fuzzy | mastered）与背诵模式
  function loadProgress() {
    let sub = { mastery: {}, times: {}, reciteMode: "cloze" };
    try {
      const raw = localStorage.getItem(SUB_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        sub = {
          mastery: parsed.mastery || {},
          times: parsed.times || {},
          reciteMode: parsed.reciteMode || "cloze"
        };
      }
    } catch (e) {}
    // 兼容从主站同步状态中读取最新主观题进度
    try {
      const mainRaw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (mainRaw) {
        const main = JSON.parse(mainRaw);
        const mMap = main.subjectiveMastery || {};
        const tMap = main.subjectiveTimes || {};
        const allIds = new Set([...Object.keys(sub.mastery), ...Object.keys(mMap), ...Object.keys(sub.times), ...Object.keys(tMap)]);
        allIds.forEach((qid) => {
          const ta = sub.times[qid] || (sub.mastery[qid] ? 1 : 0);
          const tb = tMap[qid] || (mMap[qid] ? 1 : 0);
          if (tb > ta) {
            if (mMap[qid]) sub.mastery[qid] = mMap[qid];
            else delete sub.mastery[qid];
            sub.times[qid] = tb;
          }
        });
      }
    } catch (e) {}
    return sub;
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

  let syncCfg = loadSyncCfg();
  let subSyncTimer = null;
  let subSyncInFlight = false;

  function loadSharedTheme() {
    try {
      const raw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.settings?.theme) return parsed.settings.theme;
      }
    } catch (e) {}
    return localStorage.getItem("marxism_sub_theme") || "light";
  }

  function saveSharedTheme(theme) {
    localStorage.setItem("marxism_sub_theme", theme);
    try {
      const raw = localStorage.getItem(MAIN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        parsed.settings = parsed.settings || {};
        parsed.settings.theme = theme;
        localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify(parsed));
      }
    } catch (e) {}
  }

  const prog = loadProgress();
  let theme = loadSharedTheme();

  function saveProgress(triggerCloud = false) {
    try {
      localStorage.setItem(SUB_STORAGE_KEY, JSON.stringify(prog));
      // 同时写回主站状态字段，与选择题共用同一个 Gist 存档
      const mainRaw = localStorage.getItem(MAIN_STORAGE_KEY);
      const main = mainRaw ? JSON.parse(mainRaw) : {};
      main.subjectiveMastery = { ...prog.mastery };
      main.subjectiveTimes = { ...prog.times };
      localStorage.setItem(MAIN_STORAGE_KEY, JSON.stringify(main));
    } catch (e) {}
    if (triggerCloud) scheduleSubSync();
  }

  function setSubSyncUI(status) {
    const dot = $("subSyncDot");
    const txt = $("subSyncText");
    if (!dot || !txt) return;
    dot.className = "sync-dot sync-" + status;
    txt.textContent = { idle: "未同步", ok: "已同步", busy: "同步中", pending: "待同步", err: "同步失败" }[status] || "云同步";
  }

  function scheduleSubSync() {
    syncCfg = loadSyncCfg();
    if (!syncCfg.token || !syncCfg.gistId || !syncCfg.autoSync) return;
    setSubSyncUI("pending");
    clearTimeout(subSyncTimer);
    subSyncTimer = setTimeout(() => syncSubjectiveGist(true), 1800);
  }

  async function syncSubjectiveGist(silent = false) {
    syncCfg = loadSyncCfg();
    if (!syncCfg.token || !syncCfg.gistId) {
      setSubSyncUI("idle");
      if (!silent) showToast("请先点左上角返回选择题页，在「云同步」中完成配对");
      return;
    }
    if (!navigator.onLine) {
      setSubSyncUI("pending");
      if (!silent) showToast("当前离线，联网后自动同步");
      return;
    }
    if (subSyncInFlight) return;
    subSyncInFlight = true;
    setSubSyncUI("busy");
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
      const rMastery = rData.subjectiveMastery || {};
      const rTimes = rData.subjectiveTimes || {};

      const allIds = new Set([...Object.keys(prog.mastery), ...Object.keys(rMastery), ...Object.keys(prog.times), ...Object.keys(rTimes)]);
      const mergedM = {};
      const mergedT = {};
      allIds.forEach((qid) => {
        const ta = prog.times[qid] || (prog.mastery[qid] ? 1 : 0);
        const tb = rTimes[qid] || (rMastery[qid] ? 1 : 0);
        const val = ta >= tb ? (prog.mastery[qid] || "") : (rMastery[qid] || "");
        if (val) mergedM[qid] = val;
        const mt = Math.max(ta, tb);
        if (mt > 1) mergedT[qid] = mt;
      });

      prog.mastery = mergedM;
      prog.times = mergedT;
      saveProgress(false);

      const changed = JSON.stringify(mergedM) !== JSON.stringify(rMastery) || JSON.stringify(mergedT) !== JSON.stringify(rTimes);
      if (changed) {
        remotePayload.updatedAt = Date.now();
        remotePayload.data = { ...rData, subjectiveMastery: mergedM, subjectiveTimes: mergedT };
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
      setSubSyncUI("ok");
      renderAll();
      if (!silent) showToast("主观题背诵进度已云同步！");
    } catch (e) {
      setSubSyncUI("err");
      if (!silent) showToast("同步失败：请检查手机网络/代理或 Token 权限");
    } finally {
      subSyncInFlight = false;
    }
  }

  // 筛选状态
  let filterSource = "all";   // all | real | mock
  let filterSection = "all";  // all | intro | ch1 | ch2 | ch3 | ch4
  let filterType = "all";     // all | judge | essay | material
  let filterMastery = "all";  // all | unmastered | none | fuzzy | mastered
  let searchKeyword = "";
  let allExpandedFlag = false;
  const openCardIds = new Set(); // 遮罩模式下已展开的卡片

  const $ = (id) => document.getElementById(id);
  const el = {
    masterySummary: $("masterySummary"),
    progressDetail: $("progressDetail"),
    progressPercent: $("progressPercent"),
    progressBar: $("progressBar"),
    subSearchInput: $("subSearchInput"),
    btnSubClearSearch: $("btnSubClearSearch"),
    sourceChips: $("sourceChips"),
    sectionChips: $("sectionChips"),
    typeChips: $("typeChips"),
    masteryFilter: $("masteryFilter"),
    matchCountText: $("matchCountText"),
    clozeTipText: $("clozeTipText"),
    cardList: $("cardList"),
    randomModal: $("randomModal"),
    randomModalBody: $("randomModalBody"),
    subIconSun: $("subIconSun"),
    subIconMoon: $("subIconMoon"),
    subToast: $("subToast")
  };

  let toastTimer = null;
  function showToast(msg) {
    el.subToast.textContent = msg;
    el.subToast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.subToast.classList.add("hidden"), 2000);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function applyTheme() {
    const isDark = theme === "dark";
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    el.subIconSun.classList.toggle("hidden", !isDark);
    el.subIconMoon.classList.toggle("hidden", isDark);
  }

  // 把含 {{关键词}} 的文本渲染为高亮或挖空胶囊
  function renderRichText(text, mode) {
    const escaped = escapeHtml(text);
    return escaped.replace(/\{\{([^}]+)\}\}/g, (_, kw) => {
      if (mode === "cloze") {
        return `<span class="kw-cloze" role="button" tabindex="0" title="点击显示/隐藏关键词">${kw}</span>`;
      }
      return `<span class="kw-highlight">${kw}</span>`;
    });
  }

  function getFilteredQuestions() {
    const kw = searchKeyword.trim().toLowerCase();
    return QUESTIONS.filter((q) => {
      if (filterSource !== "all" && q.source !== filterSource) return false;
      if (filterSection !== "all" && q.section !== filterSection) return false;
      if (filterType !== "all" && q.type !== filterType) return false;
      const st = prog.mastery[q.id] || "none";
      if (filterMastery === "unmastered" && st === "mastered") return false;
      if (filterMastery === "none" && st !== "none") return false;
      if (filterMastery === "fuzzy" && st !== "fuzzy") return false;
      if (filterMastery === "mastered" && st !== "mastered") return false;

      if (kw) {
        const blob = [
          q.title,
          q.material || "",
          q.knowledgePoint || "",
          q.sourceLabel || "",
          q.memoryTip || "",
          ...(q.answerPoints || [])
        ].join(" ").toLowerCase();
        if (!blob.includes(kw)) return false;
      }
      return true;
    });
  }

  function renderHeaderStats() {
    const total = QUESTIONS.length;
    const realCount = QUESTIONS.filter((q) => q.source === "real").length;
    const mockCount = total - realCount;
    let mastered = 0, fuzzy = 0;
    QUESTIONS.forEach((q) => {
      const st = prog.mastery[q.id] || "none";
      if (st === "mastered") mastered++;
      else if (st === "fuzzy") fuzzy++;
    });
    const pct = total ? Math.round((mastered / total) * 100) : 0;
    el.masterySummary.textContent = `已熟 ${mastered}/${total}`;
    el.progressDetail.textContent = `真题卷 ${realCount} 题 · 模拟卷 ${mockCount} 题 · 模糊 ${fuzzy} 题`;
    el.progressPercent.textContent = `${pct}%`;
    el.progressBar.style.width = `${pct}%`;
  }

  function renderFilterChips() {
    // 知识板块芯片
    const secCounts = {};
    QUESTIONS.forEach((q) => {
      if (filterSource !== "all" && q.source !== filterSource) return;
      if (filterType !== "all" && q.type !== filterType) return;
      secCounts[q.section] = (secCounts[q.section] || 0) + 1;
    });

    el.sectionChips.innerHTML = [
      `<button class="chip ${filterSection === "all" ? "active" : ""}" data-sec="all" type="button">全部板块</button>`,
      ...META.sections.map((s) => `
        <button class="chip ${filterSection === s.id ? "active" : ""}" data-sec="${s.id}" type="button">
          ${escapeHtml(s.name)} (${secCounts[s.id] || 0})
        </button>
      `)
    ].join("");

    // 主观题型芯片
    const typeCounts = {};
    QUESTIONS.forEach((q) => {
      if (filterSource !== "all" && q.source !== filterSource) return;
      if (filterSection !== "all" && q.section !== filterSection) return;
      typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
    });

    el.typeChips.innerHTML = [
      `<button class="chip ${filterType === "all" ? "active" : ""}" data-type="all" type="button">全部题型</button>`,
      ...META.types.map((t) => `
        <button class="chip ${filterType === t.id ? "active" : ""}" data-type="${t.id}" type="button">
          ${escapeHtml(t.name)} (${typeCounts[t.id] || 0})
        </button>
      `)
    ].join("");

    // 来源芯片高亮
    el.sourceChips.querySelectorAll(".chip").forEach((b) => {
      b.classList.toggle("active", b.dataset.source === filterSource);
    });

    // 模式按钮高亮
    document.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.rmode === prog.reciteMode);
    });

    el.clozeTipText.textContent =
      prog.reciteMode === "cloze"
        ? "点按灰色遮罩块核对采分词"
        : prog.reciteMode === "mask"
          ? "先默背思路，再点展开答案"
          : "已全部展开并高亮核心得分词";
  }

  function buildCardHtml(q, index, forceMaskMode = null) {
    const mode = forceMaskMode || prog.reciteMode;
    const secInfo = SECTION_MAP.get(q.section);
    const typeInfo = TYPE_MAP.get(q.type);
    const st = prog.mastery[q.id] || "none";
    const isReal = q.source === "real";
    const showBody = mode !== "mask" || openCardIds.has(q.id);

    const materialHtml = q.material
      ? `<div class="s-material"><strong>【背景材料】</strong>\n${escapeHtml(q.material)}</div>`
      : "";

    const verdictHtml = q.verdict
      ? `<div class="verdict-row">
           <span class="verdict-pill ${q.verdict === "正确" ? "verdict-ok" : "verdict-err"}">
             判断结论：${q.verdict}
           </span>
         </div>`
      : "";

    const pointsHtml = (q.answerPoints || [])
      .map((p) => `<div class="point-item">${renderRichText(p, mode)}</div>`)
      .join("");

    return `
      <article class="s-card ${isReal ? "is-real" : "is-mock"} ${st === "mastered" ? "mastered" : ""}" data-qid="${q.id}">
        <div class="s-card-head">
          <span class="badge ${isReal ? "badge-real" : "badge-mock"}">
            ${isReal ? "🏆 真题卷" : "🎯 模拟卷"} · ${escapeHtml(q.sourceLabel)}
          </span>
          <span class="badge badge-type">${escapeHtml(typeInfo?.name || q.type)} · ${q.score}分</span>
          <span class="badge badge-sec">${escapeHtml(secInfo?.fullName || q.section)}</span>
        </div>

        ${materialHtml}

        <h2 class="s-title">${index + 1}. ${escapeHtml(q.title)}</h2>
        <div class="s-kp">📌 考点：${escapeHtml(q.knowledgePoint)}</div>

        ${mode === "mask" ? `
          <button class="s-answer-toggle" data-toggle-ans="${q.id}" type="button">
            ${showBody ? "▲ 收起参考答案与采分点" : "👁 点击展开参考答案与采分点"}
          </button>
        ` : ""}

        <div class="s-answer-body ${showBody ? "" : "hidden"}">
          ${verdictHtml}
          <div class="point-list">${pointsHtml}</div>
          ${q.memoryTip ? `<div class="memory-tip"><strong>💡 速记模板：</strong>${escapeHtml(q.memoryTip)}</div>` : ""}
          ${mode === "cloze" ? `
            <div class="card-answer-tools">
              <button class="mini-btn" data-reveal-card="${q.id}" type="button">翻开/遮住本题全部关键词</button>
            </div>
          ` : ""}
        </div>

        <div class="s-card-foot">
          <div class="mastery-btns">
            <button class="m-btn ${st === "none" ? "active-none" : ""}" data-set-m="${q.id}" data-val="none" type="button">未背</button>
            <button class="m-btn ${st === "fuzzy" ? "active-fuzzy" : ""}" data-set-m="${q.id}" data-val="fuzzy" type="button">模糊</button>
            <button class="m-btn ${st === "mastered" ? "active-mastered" : ""}" data-set-m="${q.id}" data-val="mastered" type="button">已背熟 ✓</button>
          </div>
        </div>
      </article>
    `;
  }

  function renderCards() {
    const list = getFilteredQuestions();
    const realN = list.filter((q) => q.source === "real").length;
    const mockN = list.length - realN;
    el.matchCountText.textContent = `当前筛选共 ${list.length} 题（真题 ${realN} · 模拟 ${mockN}）`;

    if (list.length === 0) {
      el.cardList.innerHTML = `
        <div class="empty-box">
          <div style="font-size:34px;margin-bottom:8px">📭</div>
          <strong>当前筛选条件下没有匹配的主观题</strong>
          <p style="margin:6px 0 0;font-size:13px">试试切换知识板块、题型或清空搜索词。</p>
        </div>
      `;
      return;
    }

    el.cardList.innerHTML = list.map((q, i) => buildCardHtml(q, i)).join("");
  }

  function renderAll() {
    renderHeaderStats();
    renderFilterChips();
    renderCards();
  }

  // 随机抽 1 题自测（优先从当前筛选范围里的未背熟题目抽取）
  let lastRandomId = null;
  function openRandomQuiz() {
    let pool = getFilteredQuestions();
    if (pool.length === 0) pool = QUESTIONS.slice();
    const unmastered = pool.filter((q) => (prog.mastery[q.id] || "none") !== "mastered");
    const candidates = unmastered.length > 0 ? unmastered : pool;
    const filtered = candidates.length > 1 ? candidates.filter((q) => q.id !== lastRandomId) : candidates;
    const picked = filtered[Math.floor(Math.random() * filtered.length)];
    lastRandomId = picked.id;
    openCardIds.delete(picked.id);

    el.randomModalBody.innerHTML = buildCardHtml(picked, 0, "mask");
    el.randomModal.classList.remove("hidden");
  }

  // 委托处理卡片内部交互（主列表 + 随机自测弹窗通用）
  function handleCardInteraction(e, container, isModal = false) {
    // 1. 点击单个关键词挖空
    const cloze = e.target.closest(".kw-cloze");
    if (cloze) {
      cloze.classList.toggle("revealed");
      return;
    }

    // 2. 一键翻开/遮住本题全部关键词
    const revBtn = e.target.closest("[data-reveal-card]");
    if (revBtn) {
      const card = revBtn.closest(".s-card");
      const clozes = Array.from(card.querySelectorAll(".kw-cloze"));
      const anyHidden = clozes.some((c) => !c.classList.contains("revealed"));
      clozes.forEach((c) => c.classList.toggle("revealed", anyHidden));
      return;
    }

    // 3. 遮罩模式下展开/收起答案
    const togBtn = e.target.closest("[data-toggle-ans]");
    if (togBtn) {
      const qid = togBtn.dataset.toggleAns;
      const card = togBtn.closest(".s-card");
      const body = card.querySelector(".s-answer-body");
      const willOpen = body.classList.contains("hidden");
      body.classList.toggle("hidden", !willOpen);
      togBtn.textContent = willOpen ? "▲ 收起参考答案与采分点" : "👁 点击展开参考答案与采分点";
      if (!isModal) {
        if (willOpen) openCardIds.add(qid);
        else openCardIds.delete(qid);
      }
      return;
    }

    // 4. 标记掌握度
    const mBtn = e.target.closest("[data-set-m]");
    if (mBtn) {
      const qid = mBtn.dataset.setM;
      const val = mBtn.dataset.val;
      if (val === "none") delete prog.mastery[qid];
      else prog.mastery[qid] = val;
      prog.times[qid] = Date.now();
      saveProgress(true);
      renderHeaderStats();

      // 局部刷新按钮高亮避免整页跳滚
      const card = mBtn.closest(".s-card");
      card.classList.toggle("mastered", val === "mastered");
      card.querySelectorAll(".m-btn").forEach((b) => {
        b.className = "m-btn" + (b.dataset.val === val ? ` active-${val}` : "");
      });

      if (isModal) {
        // 同步更新背后的主列表
        renderCards();
      } else if (filterMastery !== "all") {
        renderCards();
      }
      showToast(val === "mastered" ? "已标记为背熟 ✓" : val === "fuzzy" ? "已标记为模糊，稍后加强记忆" : "已重置为未背");
    }
  }

  function bindEvents() {
    $("btnSubSync").addEventListener("click", () => syncSubjectiveGist(false));

    $("btnSubTheme").addEventListener("click", () => {
      theme = theme === "dark" ? "light" : "dark";
      saveSharedTheme(theme);
      applyTheme();
    });

    el.subSearchInput.addEventListener("input", () => {
      searchKeyword = el.subSearchInput.value;
      el.btnSubClearSearch.classList.toggle("hidden", !searchKeyword);
      renderCards();
    });

    el.btnSubClearSearch.addEventListener("click", () => {
      searchKeyword = "";
      el.subSearchInput.value = "";
      el.btnSubClearSearch.classList.add("hidden");
      renderCards();
    });

    el.sourceChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      filterSource = btn.dataset.source;
      renderAll();
    });

    el.sectionChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      filterSection = btn.dataset.sec;
      renderAll();
    });

    el.typeChips.addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      filterType = btn.dataset.type;
      renderAll();
    });

    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        prog.reciteMode = btn.dataset.rmode;
        saveProgress();
        openCardIds.clear();
        allExpandedFlag = false;
        renderAll();
      });
    });

    el.masteryFilter.addEventListener("change", () => {
      filterMastery = el.masteryFilter.value;
      renderCards();
    });

    el.cardList.addEventListener("click", (e) => handleCardInteraction(e, el.cardList, false));
    el.randomModalBody.addEventListener("click", (e) => handleCardInteraction(e, el.randomModalBody, true));

    // 底部工具栏
    $("btnToggleAllCards").addEventListener("click", () => {
      if (prog.reciteMode === "cloze") {
        const clozes = Array.from(el.cardList.querySelectorAll(".kw-cloze"));
        const anyHidden = clozes.some((c) => !c.classList.contains("revealed"));
        clozes.forEach((c) => c.classList.toggle("revealed", anyHidden));
        showToast(anyHidden ? "已翻开全部关键词" : "已重新遮住全部关键词");
      } else if (prog.reciteMode === "mask") {
        allExpandedFlag = !allExpandedFlag;
        const list = getFilteredQuestions();
        if (allExpandedFlag) list.forEach((q) => openCardIds.add(q.id));
        else openCardIds.clear();
        renderCards();
      } else {
        prog.reciteMode = "cloze";
        saveProgress();
        renderAll();
        showToast("已切换至关键词挖空背诵模式");
      }
    });

    $("btnRandomQuiz").addEventListener("click", openRandomQuiz);
    $("btnAnotherRandom").addEventListener("click", openRandomQuiz);
    $("btnCloseRandom").addEventListener("click", () => el.randomModal.classList.add("hidden"));
    el.randomModal.addEventListener("click", (e) => {
      if (e.target === el.randomModal) el.randomModal.classList.add("hidden");
    });

    $("btnScrollTop").addEventListener("click", () => {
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
  setSubSyncUI(syncCfg.token && syncCfg.gistId ? "ok" : "idle");
  if (syncCfg.token && syncCfg.gistId && syncCfg.autoSync && navigator.onLine) {
    syncSubjectiveGist(true);
  }
})();
