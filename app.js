/* ============================================================
   《马克思主义基本原理》离线刷题系统 - 核心交互引擎
   ============================================================ */
(function () {
  "use strict";

  const STORAGE_KEY = "marxism_quiz_offline_v1";
  const SYNC_CFG_KEY = "marxism_quiz_sync_cfg_v1";
  const GIST_FILENAME = "marxism-quiz-sync.json";

  // 1. 聚合题库数据
  const CHAPTERS = (window.MARXISM_CHAPTERS || []).slice().sort((a, b) => a.order - b.order);
  const QUESTION_MAP = new Map();
  const CHAPTER_MAP = new Map();
  const ALL_QUESTIONS = [];

  CHAPTERS.forEach((ch) => {
    CHAPTER_MAP.set(ch.id, ch);
    ch.questions.forEach((q) => {
      q._chapterTitle = ch.title;
      q._chapterShort = ch.shortTitle;
      QUESTION_MAP.set(q.id, q);
      ALL_QUESTIONS.push(q);
    });
  });

  // 2. 持久化状态
  function createDefaultState() {
    return {
      records: {},        // qid -> { selected: [], isCorrect: bool, attempts: n, wrongCount: n, inWrongBook: bool, lastTime: ms }
      favorites: {},      // qid -> true
      favTimes: {},       // qid -> ms (用于跨端同步收藏/取消收藏)
      notes: {},          // qid -> string
      noteTimes: {},      // qid -> ms (用于跨端同步笔记增删改)
      subjectiveMastery: {}, // subQid -> "fuzzy" | "mastered"
      subjectiveTimes: {},   // subQid -> ms
      notesMastery: {},      // noteId -> "fuzzy" | "mastered"
      notesTimes: {},        // noteId -> ms
      streak: 0,
      bestStreak: 0,
      streakUpdatedAt: 0,
      settings: {
        theme: "light",
        studyMode: "practice", // practice | recite
        autoNext: false
      },
      lastView: {
        chapterId: CHAPTERS[0] ? CHAPTERS[0].id : "ch0",
        questionId: CHAPTERS[0] && CHAPTERS[0].questions[0] ? CHAPTERS[0].questions[0].id : null,
        updatedAt: 0
      }
    };
  }

  function normalizeState(parsed) {
    const def = createDefaultState();
    return {
      ...def,
      ...parsed,
      records: parsed.records || {},
      favorites: parsed.favorites || {},
      favTimes: parsed.favTimes || {},
      notes: parsed.notes || {},
      noteTimes: parsed.noteTimes || {},
      subjectiveMastery: parsed.subjectiveMastery || {},
      subjectiveTimes: parsed.subjectiveTimes || {},
      notesMastery: parsed.notesMastery || {},
      notesTimes: parsed.notesTimes || {},
      settings: { ...def.settings, ...(parsed.settings || {}) },
      lastView: { ...def.lastView, ...(parsed.lastView || {}) }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      return createDefaultState();
    }
  }

  function loadSyncCfg() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return { token: "", gistId: "", autoSync: true, lastSyncAt: 0 };
      const p = JSON.parse(raw);
      return {
        token: p.token || "",
        gistId: p.gistId || "",
        autoSync: p.autoSync !== false,
        lastSyncAt: p.lastSyncAt || 0
      };
    } catch (e) {
      return { token: "", gistId: "", autoSync: true, lastSyncAt: 0 };
    }
  }

  let syncCfg = loadSyncCfg();
  let syncStatus = syncCfg.token && syncCfg.gistId ? "ok" : "idle"; // idle | ok | busy | pending | err
  let syncErrorMsg = "";
  let autoSyncTimer = null;
  let syncInFlight = false;
  let pendingSyncAfterFlight = false;

  function saveSyncCfg() {
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncCfg));
    } catch (e) {}
  }

  let state = loadState();
  function saveState(triggerCloudSync = false) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast("本地存储空间不足，请导出备份");
    }
    if (triggerCloudSync) {
      scheduleAutoSync();
    }
  }

  // 3. 运行时视图状态
  let activeView = "practice"; // practice | wrongBook | exam
  let currentChapterId = CHAPTER_MAP.has(state.lastView.chapterId) ? state.lastView.chapterId : (CHAPTERS[0]?.id || "ch0");
  let currentFilter = "all"; // all | single | multi | unanswered | wrong | favorite | errata
  let customScope = null; // null | "allWrong" | "allFavorite" | "allErrata"
  let filteredQuestions = [];
  let currentIndex = 0;
  let pendingMultiSelections = new Set();

  // 错题本筛选状态
  let wrongFilterChapter = "all";
  let wrongSortBy = "chapter";

  // 模拟测验状态
  let examSession = null; // { questions, answers: {qid: Set}, submitted, index, startTime, timerId, reviewFilter }

  // 4. DOM 引用
  const $ = (id) => document.getElementById(id);
  const el = {
    sidebar: $("sidebar"),
    sheetPanel: $("sheetPanel"),
    backdrop: $("backdrop"),
    chapterList: $("chapterList"),
    overallProgressText: $("overallProgressText"),
    overallProgressBar: $("overallProgressBar"),
    overallAccText: $("overallAccText"),
    streakText: $("streakText"),
    navWrongCount: $("navWrongCount"),
    sidebarFavCount: $("sidebarFavCount"),
    sidebarErrataCount: $("sidebarErrataCount"),

    practiceView: $("practiceView"),
    wrongBookView: $("wrongBookView"),
    examView: $("examView"),

    currentChapterTitle: $("currentChapterTitle"),
    currentChapterMeta: $("currentChapterMeta"),
    filterChips: $("filterChips"),
    jumpNumInput: $("jumpNumInput"),
    btnJumpNum: $("btnJumpNum"),

    emptyState: $("emptyState"),
    emptyStateTitle: $("emptyStateTitle"),
    emptyStateDesc: $("emptyStateDesc"),
    btnResetFilter: $("btnResetFilter"),
    questionCard: $("questionCard"),

    qTypeBadge: $("qTypeBadge"),
    qOriginBadge: $("qOriginBadge"),
    qIndexBadge: $("qIndexBadge"),
    qWrongTag: $("qWrongTag"),
    qErrataTag: $("qErrataTag"),
    btnFavorite: $("btnFavorite"),
    btnRedoQuestion: $("btnRedoQuestion"),
    qStem: $("qStem"),
    qOptions: $("qOptions"),
    multiSubmitBar: $("multiSubmitBar"),
    btnSubmitMulti: $("btnSubmitMulti"),

    analysisBox: $("analysisBox"),
    resultBanner: $("resultBanner"),
    resultStatusIcon: $("resultStatusIcon"),
    resultStatusText: $("resultStatusText"),
    ansCorrectText: $("ansCorrectText"),
    ansUserWrap: $("ansUserWrap"),
    ansUserText: $("ansUserText"),
    btnRemoveFromWrong: $("btnRemoveFromWrong"),
    errataBox: $("errataBox"),
    errataText: $("errataText"),
    analysisText: $("analysisText"),
    noteInput: $("noteInput"),
    noteSavedTip: $("noteSavedTip"),

    btnPrev: $("btnPrev"),
    btnNext: $("btnNext"),

    sheetStatsText: $("sheetStatsText"),
    sheetBody: $("sheetBody"),
    btnJumpNextUnanswered: $("btnJumpNextUnanswered"),
    btnResetChapter: $("btnResetChapter"),

    btnStudyPractice: $("btnStudyPractice"),
    btnStudyRecite: $("btnStudyRecite"),
    chkAutoNext: $("chkAutoNext"),

    btnModeWrong: $("btnModeWrong"),
    btnModeExam: $("btnModeExam"),
    btnOpenStats: $("btnOpenStats"),
    btnToggleTheme: $("btnToggleTheme"),
    iconSun: $("iconSun"),
    iconMoon: $("iconMoon"),

    globalSearchInput: $("globalSearchInput"),
    btnClearSearch: $("btnClearSearch"),
    searchDropdown: $("searchDropdown"),

    // 错题本
    wrongBookMeta: $("wrongBookMeta"),
    wrongChapterChips: $("wrongChapterChips"),
    wrongSortSelect: $("wrongSortSelect"),
    wrongListContainer: $("wrongListContainer"),
    btnStartWrongPractice: $("btnStartWrongPractice"),
    btnBackToPractice: $("btnBackToPractice"),

    // 模拟考
    examSetupPanel: $("examSetupPanel"),
    examRunningPanel: $("examRunningPanel"),
    examResultPanel: $("examResultPanel"),
    examChapterCheckboxes: $("examChapterCheckboxes"),
    examCountSelect: $("examCountSelect"),
    examSourceSelect: $("examSourceSelect"),
    examProgressInfo: $("examProgressInfo"),
    examTimer: $("examTimer"),
    examQTypeBadge: $("examQTypeBadge"),
    examQOriginBadge: $("examQOriginBadge"),
    examQIndexBadge: $("examQIndexBadge"),
    examQStem: $("examQStem"),
    examQOptions: $("examQOptions"),
    examQAnalysis: $("examQAnalysis"),
    examSheetGrid: $("examSheetGrid"),
    examScoreValue: $("examScoreValue"),
    examResultHeadline: $("examResultHeadline"),
    examResultDetail: $("examResultDetail"),
    examBreakdown: $("examBreakdown"),

    // 统计弹窗
    statsModal: $("statsModal"),
    statsKpiGrid: $("statsKpiGrid"),
    statsChapterTable: $("statsChapterTable"),
    inputImportData: $("inputImportData"),

    // 云同步弹窗
    btnOpenSync: $("btnOpenSync"),
    syncStatusDot: $("syncStatusDot"),
    syncStatusLabel: $("syncStatusLabel"),
    syncModal: $("syncModal"),
    syncModalDot: $("syncModalDot"),
    syncStateTitle: $("syncStateTitle"),
    syncStateDesc: $("syncStateDesc"),
    btnSyncNow: $("btnSyncNow"),
    syncTokenInput: $("syncTokenInput"),
    syncGistIdInput: $("syncGistIdInput"),
    chkAutoSync: $("chkAutoSync"),
    btnSaveAndSync: $("btnSaveAndSync"),
    btnDisconnectSync: $("btnDisconnectSync"),
    btnCopyPairCode: $("btnCopyPairCode"),
    pairCodeInput: $("pairCodeInput"),
    btnApplyPairCode: $("btnApplyPairCode"),

    // 手机端专属控件
    mobileBrandTitle: $("mobileBrandTitle"),
    topbarSearchWrap: $("topbarSearchWrap"),
    btnMobileSearch: $("btnMobileSearch"),
    sidebarWrongCount: $("sidebarWrongCount"),
    mobileBottomBar: $("mobileBottomBar"),
    btnMobPrev: $("btnMobPrev"),
    btnMobNext: $("btnMobNext"),
    btnMobSheet: $("btnMobSheet"),
    mobSheetLabel: $("mobSheetLabel"),
    btnMobWrong: $("btnMobWrong"),
    mobWrongBadge: $("mobWrongBadge"),

    toast: $("toast")
  };

  // ==================== 工具函数 ====================
  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 2300);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getWrongQuestions(chapterId = "all") {
    return ALL_QUESTIONS.filter((q) => {
      if (chapterId !== "all" && q.chapterId !== chapterId) return false;
      return Boolean(state.records[q.id]?.inWrongBook);
    });
  }

  function getChapterStats(ch) {
    let answered = 0, correct = 0, wrongBook = 0;
    for (const q of ch.questions) {
      const rec = state.records[q.id];
      if (rec && rec.selected && rec.selected.length > 0) {
        answered++;
        if (rec.isCorrect) correct++;
      }
      if (rec && rec.inWrongBook) wrongBook++;
    }
    return {
      total: ch.questions.length,
      answered,
      correct,
      wrong: answered - correct,
      wrongBook,
      acc: answered > 0 ? Math.round((correct / answered) * 100) : null
    };
  }

  function getOverallStats() {
    let answered = 0, correct = 0, wrongBook = 0, favCount = 0, errataCount = 0;
    let sTotal = 0, sAns = 0, sOk = 0;
    let mTotal = 0, mAns = 0, mOk = 0;
    for (const q of ALL_QUESTIONS) {
      if (q.type === "single") sTotal++; else mTotal++;
      if (q.errata) errataCount++;
      if (state.favorites[q.id]) favCount++;
      const rec = state.records[q.id];
      if (rec && rec.selected && rec.selected.length > 0) {
        answered++;
        if (rec.isCorrect) correct++;
        if (q.type === "single") { sAns++; if (rec.isCorrect) sOk++; }
        else { mAns++; if (rec.isCorrect) mOk++; }
      }
      if (rec && rec.inWrongBook) wrongBook++;
    }
    return {
      total: ALL_QUESTIONS.length,
      answered,
      correct,
      wrongBook,
      favCount,
      errataCount,
      acc: answered > 0 ? Math.round((correct / answered) * 100) : null,
      sTotal, sAns, sOk,
      mTotal, mAns, mOk
    };
  }

  // ==================== 主题与模式 ====================
  function applyTheme() {
    const isDark = state.settings.theme === "dark";
    document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    el.iconSun.classList.toggle("hidden", !isDark);
    el.iconMoon.classList.toggle("hidden", isDark);
  }

  function applyStudyModeUI() {
    el.btnStudyPractice.classList.toggle("active", state.settings.studyMode === "practice");
    el.btnStudyRecite.classList.toggle("active", state.settings.studyMode === "recite");
    el.chkAutoNext.checked = Boolean(state.settings.autoNext);
  }

  // ==================== 视图切换 ====================
  function switchView(view) {
    activeView = view;
    el.practiceView.classList.toggle("hidden", view !== "practice");
    el.wrongBookView.classList.toggle("hidden", view !== "wrongBook");
    el.examView.classList.toggle("hidden", view !== "exam");
    el.sheetPanel.classList.toggle("hidden", view !== "practice");

    el.btnModeWrong.classList.toggle("active", view === "wrongBook");
    el.btnModeExam.classList.toggle("active", view === "exam");
    el.mobileBottomBar.classList.toggle("hidden", view !== "practice");
    if (view === "wrongBook") el.mobileBrandTitle.textContent = "错题本";
    else if (view === "exam") el.mobileBrandTitle.textContent = "模拟测验";

    closeDrawers();

    if (view === "practice") {
      refreshFilteredQuestions();
      renderCurrentQuestion();
      renderSheet();
    } else if (view === "wrongBook") {
      renderWrongBook();
    } else if (view === "exam") {
      renderExamSetupIfIdle();
    }
  }

  // ==================== 侧边栏与统计渲染 ====================
  function renderSidebar() {
    const overall = getOverallStats();
    el.overallProgressText.textContent = `${overall.answered} / ${overall.total}`;
    el.overallProgressBar.style.width = `${overall.total ? (overall.answered / overall.total) * 100 : 0}%`;
    el.overallAccText.textContent = overall.acc === null ? "--" : `${overall.acc}%`;
    el.streakText.textContent = state.streak;
    el.navWrongCount.textContent = overall.wrongBook;
    el.sidebarWrongCount.textContent = overall.wrongBook;
    el.mobWrongBadge.textContent = overall.wrongBook;
    el.sidebarFavCount.textContent = overall.favCount;
    el.sidebarErrataCount.textContent = overall.errataCount;

    el.chapterList.innerHTML = CHAPTERS.map((ch) => {
      const st = getChapterStats(ch);
      const pct = st.total ? Math.round((st.answered / st.total) * 100) : 0;
      const isActive = activeView === "practice" && !customScope && currentChapterId === ch.id;
      return `
        <button class="chapter-item ${isActive ? "active" : ""}" data-ch="${ch.id}">
          <div class="chapter-item-top">
            <span class="chapter-item-name" title="${escapeHtml(ch.title)}">${escapeHtml(ch.shortTitle)}</span>
            ${st.wrongBook > 0 ? `<span class="chapter-wrong-pill">错 ${st.wrongBook}</span>` : ""}
          </div>
          <div class="chapter-item-bar">
            <div class="chapter-item-bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="chapter-item-sub">
            <span>${st.answered}/${st.total} 题</span>
            <span>${st.acc === null ? "未开始" : `正确率 ${st.acc}%`}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  // ==================== 刷题队列与定位 ====================
  function getBaseQuestionPool() {
    if (customScope === "allWrong") return getWrongQuestions("all");
    if (customScope === "allFavorite") return ALL_QUESTIONS.filter((q) => state.favorites[q.id]);
    if (customScope === "allErrata") return ALL_QUESTIONS.filter((q) => Boolean(q.errata));
    const ch = CHAPTER_MAP.get(currentChapterId);
    return ch ? ch.questions : [];
  }

  function refreshFilteredQuestions(keepQuestionId = null) {
    const pool = getBaseQuestionPool();
    filteredQuestions = pool.filter((q) => {
      const rec = state.records[q.id];
      const hasAns = rec && rec.selected && rec.selected.length > 0;
      switch (currentFilter) {
        case "single": return q.type === "single";
        case "multi": return q.type === "multi";
        case "unanswered": return !hasAns;
        case "wrong": return Boolean(rec?.inWrongBook);
        case "favorite": return Boolean(state.favorites[q.id]);
        case "errata": return Boolean(q.errata);
        default: return true;
      }
    });

    if (keepQuestionId) {
      const idx = filteredQuestions.findIndex((q) => q.id === keepQuestionId);
      currentIndex = idx >= 0 ? idx : 0;
    } else if (currentIndex >= filteredQuestions.length) {
      currentIndex = Math.max(0, filteredQuestions.length - 1);
    }

    // 更新标题栏
    if (customScope === "allWrong") {
      el.currentChapterTitle.textContent = "全库错题专项训练";
      el.mobileBrandTitle.textContent = "错题专练";
      el.currentChapterMeta.textContent = `错题本共 ${pool.length} 题 · 当前显示 ${filteredQuestions.length} 题`;
    } else if (customScope === "allFavorite") {
      el.currentChapterTitle.textContent = "我的收藏题库";
      el.mobileBrandTitle.textContent = "我的收藏";
      el.currentChapterMeta.textContent = `共收藏 ${pool.length} 题 · 当前显示 ${filteredQuestions.length} 题`;
    } else if (customScope === "allErrata") {
      el.currentChapterTitle.textContent = "PDF 原题库疑似错印/勘误题目合集";
      el.mobileBrandTitle.textContent = "原卷勘误题";
      el.currentChapterMeta.textContent = `共标注 ${pool.length} 道原卷争议/错印题，复习时务必重点辨析`;
    } else {
      const ch = CHAPTER_MAP.get(currentChapterId);
      const st = getChapterStats(ch);
      el.currentChapterTitle.textContent = ch.title;
      el.mobileBrandTitle.textContent = ch.shortTitle;
      el.currentChapterMeta.textContent = `已做 ${st.answered}/${st.total} · 正确率 ${st.acc === null ? "--" : st.acc + "%"} · 错题 ${st.wrongBook}`;
    }

    // 高亮筛选按钮
    el.filterChips.querySelectorAll(".filter-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.filter === currentFilter);
    });
  }

  function locateQuestionById(qid, resetScopeToChapter = true) {
    const q = QUESTION_MAP.get(qid);
    if (!q) return;
    if (resetScopeToChapter) {
      customScope = null;
      currentChapterId = q.chapterId;
      currentFilter = "all";
    }
    activeView = "practice";
    el.practiceView.classList.remove("hidden");
    el.wrongBookView.classList.add("hidden");
    el.examView.classList.add("hidden");
    el.sheetPanel.classList.remove("hidden");
    el.mobileBottomBar.classList.remove("hidden");
    el.btnModeWrong.classList.remove("active");
    el.btnModeExam.classList.remove("active");

    refreshFilteredQuestions(qid);
    renderSidebar();
    renderCurrentQuestion();
    renderSheet();
    closeDrawers();
  }

  // ==================== 渲染当前题目 ====================
  function renderCurrentQuestion() {
    pendingMultiSelections.clear();

    if (filteredQuestions.length === 0) {
      el.questionCard.classList.add("hidden");
      el.emptyState.classList.remove("hidden");
      el.mobSheetLabel.textContent = "答题卡";
      el.btnMobPrev.disabled = true;
      el.btnMobNext.disabled = true;
      if (customScope === "allWrong") {
        el.emptyStateTitle.textContent = "太棒了！当前错题本已清空";
        el.emptyStateDesc.textContent = "继续去章节刷题或进行模拟自测吧！";
      } else {
        el.emptyStateTitle.textContent = "当前筛选条件下暂无题目";
        el.emptyStateDesc.textContent = "你可以切换回“全部”或换一个章节继续练习。";
      }
      return;
    }

    el.emptyState.classList.add("hidden");
    el.questionCard.classList.remove("hidden");

    const q = filteredQuestions[currentIndex];
    const rec = state.records[q.id];
    const isAnswered = Boolean(rec && rec.selected && rec.selected.length > 0);
    const isRecite = state.settings.studyMode === "recite";
    const showResult = isAnswered || isRecite;

    // 保存上次停留位置
    state.lastView.chapterId = q.chapterId;
    state.lastView.questionId = q.id;
    state.lastView.updatedAt = Date.now();
    saveState(false);

    // 顶部徽章
    el.qTypeBadge.textContent = q.type === "single" ? "单选题" : "多选题";
    el.qTypeBadge.className = `q-type-badge ${q.type}`;
    el.qOriginBadge.textContent = `${q._chapterShort} · ${q.type === "single" ? "单选" : "多选"}第 ${q.num} 题`;
    el.qIndexBadge.textContent = `${currentIndex + 1} / ${filteredQuestions.length}`;

    if (rec && rec.inWrongBook) {
      el.qWrongTag.textContent = `错题 ×${rec.wrongCount || 1}`;
      el.qWrongTag.classList.remove("hidden");
    } else {
      el.qWrongTag.classList.add("hidden");
    }

    el.qErrataTag.classList.toggle("hidden", !q.errata);

    // 收藏按钮
    const isFav = Boolean(state.favorites[q.id]);
    el.btnFavorite.classList.toggle("favorited", isFav);
    el.btnFavorite.querySelector("span").textContent = isFav ? "已收藏" : "收藏";

    // 题干
    el.qStem.textContent = `${q.num}. ${q.stem}`;

    // 选项渲染
    const correctSet = new Set(q.answer.split(""));
    const userSet = new Set(isAnswered ? rec.selected : []);

    el.qOptions.innerHTML = Object.entries(q.options).map(([key, text]) => {
      let cls = "option-btn";
      let tagHtml = "";

      if (showResult) {
        cls += " locked";
        const inCorrect = correctSet.has(key);
        const inUser = userSet.has(key);

        if (isAnswered) {
          if (inCorrect && inUser) {
            cls += " correct";
            tagHtml = `<span class="option-tag">✓ 正确</span>`;
          } else if (!inCorrect && inUser) {
            cls += " wrong";
            tagHtml = `<span class="option-tag">✕ 误选</span>`;
          } else if (inCorrect && !inUser) {
            cls += q.type === "multi" ? " missed" : " correct";
            tagHtml = `<span class="option-tag">${q.type === "multi" ? "漏选" : "正确答案"}</span>`;
          }
        } else if (isRecite && inCorrect) {
          cls += " correct";
          tagHtml = `<span class="option-tag">正确答案</span>`;
        }
      }

      return `
        <button class="${cls}" data-key="${key}" type="button">
          <span class="option-key">${key}</span>
          <span class="option-text">${escapeHtml(text)}</span>
          ${tagHtml}
        </button>
      `;
    }).join("");

    // 多选提交条
    el.multiSubmitBar.classList.toggle("hidden", !(q.type === "multi" && !showResult));

    // 解析区
    if (showResult) {
      el.analysisBox.classList.remove("hidden");
      el.ansCorrectText.textContent = q.answer;

      if (isAnswered) {
        el.ansUserWrap.classList.remove("hidden");
        el.ansUserText.textContent = rec.selected.join("");
        el.ansUserText.className = rec.isCorrect ? "ans-good" : "ans-bad";
        el.resultBanner.className = `result-banner ${rec.isCorrect ? "is-ok" : "is-err"}`;
        el.resultStatusIcon.textContent = rec.isCorrect ? "✔" : "✘";
        el.resultStatusText.textContent = rec.isCorrect ? "回答正确！" : "回答有误，已自动加入错题本";
        el.btnRemoveFromWrong.classList.toggle("hidden", !rec.inWrongBook);
      } else {
        el.ansUserWrap.classList.add("hidden");
        el.resultBanner.className = "result-banner is-recite";
        el.resultStatusIcon.textContent = "📖";
        el.resultStatusText.textContent = "背题模式 · 直接查看答案与解析";
        el.btnRemoveFromWrong.classList.add("hidden");
      }

      if (q.errata) {
        el.errataBox.classList.remove("hidden");
        el.errataText.textContent = q.errata;
      } else {
        el.errataBox.classList.add("hidden");
      }

      el.analysisText.textContent = q.analysis;
      el.noteInput.value = state.notes[q.id] || "";
      el.noteSavedTip.textContent = "";
    } else {
      el.analysisBox.classList.add("hidden");
    }

    // 上下题按钮（桌面 + 手机底栏同步状态）
    el.btnPrev.disabled = currentIndex <= 0;
    el.btnNext.disabled = currentIndex >= filteredQuestions.length - 1;
    el.btnMobPrev.disabled = currentIndex <= 0;
    el.btnMobNext.disabled = currentIndex >= filteredQuestions.length - 1;
    el.mobSheetLabel.textContent = `${currentIndex + 1}/${filteredQuestions.length}`;
  }

  // ==================== 作答与判分 ====================
  function submitAnswer(q, selectedKeys) {
    const sorted = Array.from(new Set(selectedKeys)).sort();
    if (sorted.length === 0) {
      showToast("请至少选择一个选项");
      return;
    }
    const answerStr = sorted.join("");
    const isCorrect = answerStr === q.answer;
    const prev = state.records[q.id] || { attempts: 0, wrongCount: 0, inWrongBook: false };

    state.records[q.id] = {
      selected: sorted,
      isCorrect,
      attempts: (prev.attempts || 0) + 1,
      wrongCount: (prev.wrongCount || 0) + (isCorrect ? 0 : 1),
      inWrongBook: isCorrect ? prev.inWrongBook : true,
      lastTime: Date.now()
    };

    if (isCorrect) {
      state.streak = (state.streak || 0) + 1;
      if (state.streak > (state.bestStreak || 0)) state.bestStreak = state.streak;
    } else {
      state.streak = 0;
    }
    state.streakUpdatedAt = Date.now();

    saveState(true);
    renderSidebar();
    renderCurrentQuestion();
    renderSheet();

    if (isCorrect && state.settings.autoNext && q.type === "single" && currentIndex < filteredQuestions.length - 1) {
      setTimeout(() => {
        if (activeView === "practice" && currentIndex < filteredQuestions.length - 1) {
          currentIndex++;
          renderCurrentQuestion();
          renderSheet();
        }
      }, 480);
    }
  }

  function handleOptionClick(key) {
    if (filteredQuestions.length === 0) return;
    const q = filteredQuestions[currentIndex];
    const rec = state.records[q.id];
    const isAnswered = Boolean(rec && rec.selected && rec.selected.length > 0);
    if (isAnswered || state.settings.studyMode === "recite") return;

    if (q.type === "single") {
      submitAnswer(q, [key]);
    } else {
      if (pendingMultiSelections.has(key)) pendingMultiSelections.delete(key);
      else pendingMultiSelections.add(key);

      el.qOptions.querySelectorAll(".option-btn").forEach((btn) => {
        btn.classList.toggle("selected", pendingMultiSelections.has(btn.dataset.key));
      });
    }
  }

  // ==================== 答题卡渲染 ====================
  function renderSheet() {
    const list = filteredQuestions;
    const currentQ = list[currentIndex];

    let okCount = 0, errCount = 0;
    const singles = [];
    const multis = [];

    list.forEach((q, idx) => {
      const rec = state.records[q.id];
      const hasAns = rec && rec.selected && rec.selected.length > 0;
      if (hasAns) {
        if (rec.isCorrect) okCount++;
        else errCount++;
      }
      const item = { q, idx, hasAns, isCorrect: rec?.isCorrect, isFav: Boolean(state.favorites[q.id]) };
      if (q.type === "single") singles.push(item);
      else multis.push(item);
    });

    el.sheetStatsText.textContent = `已做 ${okCount + errCount} · 对 ${okCount} · 错 ${errCount}`;

    const renderGroup = (title, items) => {
      if (items.length === 0) return "";
      return `
        <div class="sheet-group">
          <div class="sheet-group-title">${title}（${items.length}）</div>
          <div class="sheet-grid">
            ${items.map(({ q, idx, hasAns, isCorrect, isFav }) => {
              let cls = "sheet-cell";
              if (hasAns) cls += isCorrect ? " st-ok" : " st-err";
              if (currentQ && currentQ.id === q.id) cls += " is-current";
              if (isFav) cls += " has-fav";
              const label = customScope ? `${idx + 1}` : `${q.num}`;
              return `<button class="${cls}" data-idx="${idx}" title="${escapeHtml(q._chapterShort)} ${q.type === "single" ? "单选" : "多选"}第${q.num}题">${label}</button>`;
            }).join("")}
          </div>
        </div>
      `;
    };

    el.sheetBody.innerHTML =
      renderGroup("一、单项选择题", singles) +
      renderGroup("二、多项选择题", multis) ||
      `<div class="search-empty">暂无题目</div>`;

    // 滚动让当前题号可见
    const activeCell = el.sheetBody.querySelector(".is-current");
    if (activeCell) activeCell.scrollIntoView({ block: "nearest" });
  }

  // ==================== 错题本快速定位视图 ====================
  function renderWrongBook() {
    const allWrongs = getWrongQuestions("all");
    el.wrongBookMeta.textContent = `错题本当前共收录 ${allWrongs.length} 道错题，点击任意题目可直达原章节定位或立即专练`;

    // 章节筛选胶囊
    const countsByCh = {};
    allWrongs.forEach((q) => {
      countsByCh[q.chapterId] = (countsByCh[q.chapterId] || 0) + 1;
    });

    el.wrongChapterChips.innerHTML = [
      `<button class="filter-chip ${wrongFilterChapter === "all" ? "active" : ""}" data-wch="all">全部 (${allWrongs.length})</button>`,
      ...CHAPTERS.map((ch) => {
        const c = countsByCh[ch.id] || 0;
        if (c === 0) return "";
        return `<button class="filter-chip ${wrongFilterChapter === ch.id ? "active" : ""}" data-wch="${ch.id}">${escapeHtml(ch.shortTitle)} (${c})</button>`;
      })
    ].join("");

    let list = getWrongQuestions(wrongFilterChapter);
    if (wrongSortBy === "count") {
      list.sort((a, b) => (state.records[b.id]?.wrongCount || 0) - (state.records[a.id]?.wrongCount || 0));
    } else if (wrongSortBy === "recent") {
      list.sort((a, b) => (state.records[b.id]?.lastTime || 0) - (state.records[a.id]?.lastTime || 0));
    }

    el.btnStartWrongPractice.disabled = allWrongs.length === 0;

    if (list.length === 0) {
      el.wrongListContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🎉</div>
          <h3>${allWrongs.length === 0 ? "目前还没有错题！" : "该章节暂无错题"}</h3>
          <p>${allWrongs.length === 0 ? "刷题过程中答错的题目会自动收录到这里，方便考前精准复盘。" : "可以点击“全部”查看其他章节的错题。"}</p>
        </div>
      `;
      return;
    }

    el.wrongListContainer.innerHTML = list.map((q) => {
      const rec = state.records[q.id];
      const userAns = rec?.selected?.join("") || "--";
      return `
        <div class="wrong-card">
          <div class="wrong-card-head">
            <div class="q-badges">
              <span class="q-type-badge ${q.type}">${q.type === "single" ? "单选题" : "多选题"}</span>
              <span class="q-origin-badge">${escapeHtml(q._chapterShort)} · ${q.type === "single" ? "单选" : "多选"}第 ${q.num} 题</span>
              <span class="q-wrong-tag">累计做错 ${rec.wrongCount || 1} 次</span>
              ${q.errata ? `<span class="q-errata-tag">含原卷勘误</span>` : ""}
            </div>
          </div>
          <p class="wrong-card-stem">${q.num}. ${escapeHtml(q.stem)}</p>
          <div class="wrong-card-meta">
            <span>你的上次选择：<strong class="ans-bad">${escapeHtml(userAns)}</strong></span>
            <span>参考答案：<strong class="ans-good">${escapeHtml(q.answer)}</strong></span>
            <span>正确选项内容：<strong>${q.answer.split("").map(k => `${k}.${escapeHtml(q.options[k])}`).join("； ")}</strong></span>
          </div>
          <div class="wrong-card-analysis">${escapeHtml(q.analysis)}${q.errata ? `<br><strong style="color:var(--warn)">${escapeHtml(q.errata)}</strong>` : ""}</div>
          <div class="wrong-card-actions">
            <button class="btn-sm btn-primary" data-wrong-locate="${q.id}">定位到原章节原题</button>
            <button class="btn-sm" data-wrong-redo="${q.id}">立即重做本题</button>
            <button class="btn-sm btn-ghost-danger" data-wrong-remove="${q.id}">✓ 已掌握，移出错题本</button>
          </div>
        </div>
      `;
    }).join("");
  }

  // ==================== 全库搜索定位 ====================
  function renderSearchDropdown(keyword) {
    const kw = keyword.trim().toLowerCase();
    el.btnClearSearch.classList.toggle("hidden", kw.length === 0);
    if (!kw) {
      el.searchDropdown.classList.add("hidden");
      return;
    }

    const matches = [];
    for (const q of ALL_QUESTIONS) {
      const numMatch = `${q.num}` === kw || `第${q.num}题` === kw;
      const inStem = q.stem.toLowerCase().includes(kw);
      const inOpts = Object.values(q.options).some((v) => v.toLowerCase().includes(kw));
      const inAnalysis = q.analysis.toLowerCase().includes(kw);
      if (numMatch || inStem || inOpts || inAnalysis) {
        matches.push(q);
        if (matches.length >= 25) break;
      }
    }

    if (matches.length === 0) {
      el.searchDropdown.innerHTML = `<div class="search-empty">未找到与“${escapeHtml(keyword)}”相关的题目</div>`;
    } else {
      const re = new RegExp(`(${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
      el.searchDropdown.innerHTML = matches.map((q) => {
        const stemHtml = escapeHtml(q.stem).replace(re, `<span class="search-highlight">$1</span>`);
        return `
          <div class="search-item" data-search-qid="${q.id}">
            <div class="search-item-head">
              <span class="q-type-badge ${q.type}">${q.type === "single" ? "单选" : "多选"}</span>
              <span>${escapeHtml(q._chapterShort)} · 第 ${q.num} 题</span>
              <span>答案：${q.answer}</span>
            </div>
            <div class="search-item-stem">${stemHtml}</div>
          </div>
        `;
      }).join("");
    }
    el.searchDropdown.classList.remove("hidden");
  }

  // ==================== 模拟测验系统 ====================
  function renderExamSetupIfIdle() {
    if (examSession && !examSession.finishedUI) return;
    el.examSetupPanel.classList.remove("hidden");
    el.examRunningPanel.classList.add("hidden");
    el.examResultPanel.classList.add("hidden");

    el.examChapterCheckboxes.innerHTML = CHAPTERS.map((ch) => `
      <label class="exam-ch-check">
        <input type="checkbox" value="${ch.id}" checked />
        <span>${escapeHtml(ch.shortTitle)}（${ch.questions.length}题）</span>
      </label>
    `).join("");
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function startExam() {
    const checkedChs = Array.from(el.examChapterCheckboxes.querySelectorAll("input:checked")).map((i) => i.value);
    if (checkedChs.length === 0) {
      showToast("请至少勾选一个章节");
      return;
    }

    const totalTarget = parseInt(el.examCountSelect.value, 10) || 40;
    const sourcePref = el.examSourceSelect.value;

    let pool = ALL_QUESTIONS.filter((q) => checkedChs.includes(q.chapterId));
    if (sourcePref === "wrong") {
      pool = pool.filter((q) => state.records[q.id]?.inWrongBook);
    }

    if (pool.length === 0) {
      showToast("所选范围内没有符合条件的题目");
      return;
    }

    let singles = pool.filter((q) => q.type === "single");
    let multis = pool.filter((q) => q.type === "multi");

    if (sourcePref === "unanswered") {
      const sortUnans = (arr) => {
        const un = shuffle(arr.filter((q) => !(state.records[q.id]?.selected?.length)));
        const done = shuffle(arr.filter((q) => state.records[q.id]?.selected?.length));
        return un.concat(done);
      };
      singles = sortUnans(singles);
      multis = sortUnans(multis);
    } else {
      singles = shuffle(singles);
      multis = shuffle(multis);
    }

    const wantSingle = Math.round(totalTarget * 0.7);
    const wantMulti = totalTarget - wantSingle;
    let pickedS = singles.slice(0, wantSingle);
    let pickedM = multis.slice(0, wantMulti);

    // 不足时互补
    if (pickedS.length + pickedM.length < totalTarget) {
      const remS = singles.slice(pickedS.length);
      const remM = multis.slice(pickedM.length);
      const extra = shuffle(remS.concat(remM)).slice(0, totalTarget - pickedS.length - pickedM.length);
      pickedS = pickedS.concat(extra.filter((q) => q.type === "single"));
      pickedM = pickedM.concat(extra.filter((q) => q.type === "multi"));
    }

    const questions = pickedS.concat(pickedM);

    if (examSession?.timerId) clearInterval(examSession.timerId);
    examSession = {
      questions,
      displayQuestions: questions,
      answers: {},
      submitted: false,
      finishedUI: false,
      index: 0,
      startTime: Date.now(),
      timerId: null
    };

    examSession.timerId = setInterval(() => {
      if (!examSession || examSession.submitted) return;
      const sec = Math.floor((Date.now() - examSession.startTime) / 1000);
      const mm = String(Math.floor(sec / 60)).padStart(2, "0");
      const ss = String(sec % 60).padStart(2, "0");
      el.examTimer.textContent = `${mm}:${ss}`;
    }, 1000);

    el.examTimer.textContent = "00:00";
    el.examSetupPanel.classList.add("hidden");
    el.examResultPanel.classList.add("hidden");
    el.examRunningPanel.classList.remove("hidden");
    $("btnSubmitExam").classList.remove("hidden");
    renderExamQuestion();
  }

  function renderExamQuestion() {
    if (!examSession) return;
    const list = examSession.displayQuestions;
    const q = list[examSession.index];
    const selSet = examSession.answers[q.id] || new Set();
    const answeredCount = examSession.questions.filter((item) => (examSession.answers[item.id]?.size || 0) > 0).length;

    el.examProgressInfo.textContent = examSession.submitted
      ? `正在复盘解析（${examSession.index + 1} / ${list.length}）`
      : `已答 ${answeredCount} / ${examSession.questions.length}`;

    el.examQTypeBadge.textContent = q.type === "single" ? "单选题" : "多选题";
    el.examQTypeBadge.className = `q-type-badge ${q.type}`;
    el.examQOriginBadge.textContent = `${q._chapterShort} · 原题号 ${q.num}`;
    el.examQIndexBadge.textContent = `${examSession.index + 1} / ${list.length}`;
    el.examQStem.textContent = `${examSession.index + 1}. ${q.stem}`;

    const correctSet = new Set(q.answer.split(""));
    el.examQOptions.innerHTML = Object.entries(q.options).map(([key, text]) => {
      let cls = "option-btn";
      let tagHtml = "";
      if (!examSession.submitted) {
        if (selSet.has(key)) cls += " selected";
      } else {
        cls += " locked";
        const inC = correctSet.has(key);
        const inU = selSet.has(key);
        if (inC && inU) { cls += " correct"; tagHtml = `<span class="option-tag">✓ 正确</span>`; }
        else if (!inC && inU) { cls += " wrong"; tagHtml = `<span class="option-tag">✕ 误选</span>`; }
        else if (inC && !inU) { cls += q.type === "multi" ? " missed" : " correct"; tagHtml = `<span class="option-tag">${q.type === "multi" ? "漏选" : "正确答案"}</span>`; }
      }
      return `
        <button class="${cls}" data-ekey="${key}" type="button">
          <span class="option-key">${key}</span>
          <span class="option-text">${escapeHtml(text)}</span>
          ${tagHtml}
        </button>
      `;
    }).join("");

    if (examSession.submitted) {
      const userStr = Array.from(selSet).sort().join("") || "未作答";
      const ok = userStr === q.answer;
      el.examQAnalysis.classList.remove("hidden");
      el.examQAnalysis.innerHTML = `
        <div class="result-banner ${ok ? "is-ok" : "is-err"}">
          <div class="result-left">${ok ? "✔ 回答正确" : "✘ 回答错误"}</div>
          <div class="result-answers">
            <span>参考答案：<strong class="ans-good">${q.answer}</strong></span>
            <span>你的选择：<strong class="${ok ? "ans-good" : "ans-bad"}">${userStr}</strong></span>
          </div>
        </div>
        ${q.errata ? `<div class="errata-box"><div class="errata-title">⚠️ PDF 原题库答案勘误提醒</div><p>${escapeHtml(q.errata)}</p></div>` : ""}
        <div class="analysis-content">
          <div class="analysis-label">题目解析</div>
          <p>${escapeHtml(q.analysis)}</p>
        </div>
      `;
    } else {
      el.examQAnalysis.classList.add("hidden");
    }

    // 测验答题卡
    el.examSheetGrid.innerHTML = list.map((item, idx) => {
      const s = examSession.answers[item.id];
      const has = s && s.size > 0;
      let cls = "sheet-cell";
      if (examSession.submitted) {
        const ok = has && Array.from(s).sort().join("") === item.answer;
        cls += ok ? " st-ok" : " st-err";
      } else if (has) {
        cls += " st-answered";
      }
      if (idx === examSession.index) cls += " is-current";
      return `<button class="${cls}" data-eidx="${idx}">${idx + 1}</button>`;
    }).join("");

    $("btnExamPrev").disabled = examSession.index <= 0;
    $("btnExamNext").disabled = examSession.index >= list.length - 1;
  }

  function submitExam() {
    if (!examSession || examSession.submitted) return;
    clearInterval(examSession.timerId);
    examSession.submitted = true;
    examSession.finishedUI = true;

    let correctCount = 0;
    const wrongList = [];
    const byCh = {};

    examSession.questions.forEach((q) => {
      const sel = Array.from(examSession.answers[q.id] || []).sort();
      const ok = sel.join("") === q.answer;
      if (ok) correctCount++;
      else wrongList.push(q);

      if (!byCh[q.chapterId]) byCh[q.chapterId] = { title: q._chapterShort, total: 0, ok: 0 };
      byCh[q.chapterId].total++;
      if (ok) byCh[q.chapterId].ok++;

      // 同步写入本地离线记录（答错的自动进错题本）
      if (sel.length > 0 || !ok) {
        const prev = state.records[q.id] || { attempts: 0, wrongCount: 0, inWrongBook: false };
        state.records[q.id] = {
          selected: sel.length ? sel : (prev.selected || []),
          isCorrect: ok,
          attempts: (prev.attempts || 0) + 1,
          wrongCount: (prev.wrongCount || 0) + (ok ? 0 : 1),
          inWrongBook: ok ? prev.inWrongBook : true,
          lastTime: Date.now()
        };
      }
    });

    saveState(true);
    renderSidebar();

    const total = examSession.questions.length;
    const score = Math.round((correctCount / total) * 100);
    el.examScoreValue.textContent = score;
    el.examResultHeadline.textContent = score >= 90 ? "太强了！高分通过！" : score >= 75 ? "表现不错，继续巩固！" : score >= 60 ? "已及格，错题要重点复盘！" : "还需加强记忆，错题已全部收录！";
    el.examResultDetail.textContent = `共 ${total} 题，答对 ${correctCount} 题，答错 ${wrongList.length} 题，用时 ${el.examTimer.textContent}。所有错题已自动加入错题本。`;

    $("btnReviewExamWrong").disabled = wrongList.length === 0;
    examSession.wrongQuestions = wrongList;

    el.examBreakdown.innerHTML = Object.values(byCh).map((b) => `
      <div class="breakdown-card">
        <strong>${escapeHtml(b.title)}</strong>
        <div style="margin-top:4px;color:var(--text-secondary)">答对 ${b.ok} / ${b.total} 题（${Math.round((b.ok / b.total) * 100)}%）</div>
      </div>
    `).join("");

    el.examRunningPanel.classList.add("hidden");
    el.examResultPanel.classList.remove("hidden");
  }

  // ==================== 统计与备份弹窗 ====================
  function openStatsModal() {
    const st = getOverallStats();
    el.statsKpiGrid.innerHTML = `
      <div class="kpi-box"><strong>${st.answered}</strong><span>已刷题数 / ${st.total}</span></div>
      <div class="kpi-box"><strong>${st.acc === null ? "--" : st.acc + "%"}</strong><span>综合正确率</span></div>
      <div class="kpi-box"><strong>${st.wrongBook}</strong><span>当前错题本</span></div>
      <div class="kpi-box"><strong>${state.bestStreak || 0}</strong><span>最高连对纪录</span></div>
    `;

    el.statsChapterTable.innerHTML = CHAPTERS.map((ch) => {
      const cst = getChapterStats(ch);
      const pct = cst.total ? Math.round((cst.answered / cst.total) * 100) : 0;
      return `
        <div class="stats-ch-row" data-stat-ch="${ch.id}">
          <div>
            <strong>${escapeHtml(ch.shortTitle)}</strong>
            <div style="font-size:11.5px;color:var(--text-muted)">${escapeHtml(ch.subtitle)}</div>
          </div>
          <div>
            <div class="progress-track" style="margin-bottom:4px">
              <div class="progress-fill" style="width:${pct}%"></div>
            </div>
            <div style="font-size:11.5px;color:var(--text-secondary)">已做 ${cst.answered}/${cst.total} · 错题 ${cst.wrongBook}</div>
          </div>
          <strong style="color:${cst.acc !== null && cst.acc >= 80 ? "var(--ok)" : "var(--primary)"}">${cst.acc === null ? "--" : cst.acc + "%"}</strong>
        </div>
      `;
    }).join("");

    el.statsModal.classList.remove("hidden");
  }

  function exportBackup() {
    const payload = {
      app: "marxism-quiz-offline",
      version: 1,
      exportedAt: new Date().toISOString(),
      data: state
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `马原刷题记录备份_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已导出离线做题记录 JSON 文件");
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        const imported = parsed.data || parsed;
        if (!imported || typeof imported.records !== "object") {
          throw new Error("格式无效");
        }
        state = normalizeState(imported);
        saveState(true);
        applyTheme();
        applyStudyModeUI();
        renderSidebar();
        refreshFilteredQuestions();
        renderCurrentQuestion();
        renderSheet();
        openStatsModal();
        showToast("已成功导入备份记录！");
      } catch (err) {
        showToast("导入失败：请确认是有效的备份 JSON 文件");
      }
    };
    reader.readAsText(file);
  }

  // ==================== 抽屉控制 ====================
  function closeDrawers() {
    el.sidebar.classList.remove("open");
    el.sheetPanel.classList.remove("open");
    el.topbarSearchWrap.classList.remove("mobile-search-open");
    el.backdrop.classList.add("hidden");
  }

  // ==================== 事件绑定 ====================
  function bindEvents() {
    // 主题切换
    el.btnToggleTheme.addEventListener("click", () => {
      state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
      saveState();
      applyTheme();
    });

    // 品牌点击回章节刷题
    $("brandHome").addEventListener("click", () => {
      customScope = null;
      switchView("practice");
      renderSidebar();
    });

    // 顶栏导航
    el.btnModeWrong.addEventListener("click", () => switchView("wrongBook"));
    el.btnModeExam.addEventListener("click", () => switchView("exam"));
    el.btnOpenStats.addEventListener("click", openStatsModal);

    // 侧边栏章节切换
    el.chapterList.addEventListener("click", (e) => {
      const btn = e.target.closest(".chapter-item");
      if (!btn) return;
      customScope = null;
      currentChapterId = btn.dataset.ch;
      currentFilter = "all";
      currentIndex = 0;
      switchView("practice");
      renderSidebar();
    });

    // 侧边栏快捷入口
    $("btnQuickFav").addEventListener("click", () => {
      customScope = "allFavorite";
      currentFilter = "all";
      currentIndex = 0;
      switchView("practice");
      renderSidebar();
    });

    $("btnQuickErrata").addEventListener("click", () => {
      customScope = "allErrata";
      currentFilter = "all";
      currentIndex = 0;
      switchView("practice");
      renderSidebar();
    });

    // 刷题模式 / 背题模式
    [el.btnStudyPractice, el.btnStudyRecite].forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.studyMode = btn.dataset.mode;
        saveState();
        applyStudyModeUI();
        renderCurrentQuestion();
      });
    });

    el.chkAutoNext.addEventListener("change", () => {
      state.settings.autoNext = el.chkAutoNext.checked;
      saveState();
    });

    // 筛选胶囊
    el.filterChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".filter-chip");
      if (!chip) return;
      currentFilter = chip.dataset.filter;
      currentIndex = 0;
      refreshFilteredQuestions();
      renderCurrentQuestion();
      renderSheet();
    });

    el.btnResetFilter.addEventListener("click", () => {
      if (customScope) customScope = null;
      currentFilter = "all";
      currentIndex = 0;
      refreshFilteredQuestions();
      renderSidebar();
      renderCurrentQuestion();
      renderSheet();
    });

    // 快速按题号定位
    const doJumpNum = () => {
      const val = parseInt(el.jumpNumInput.value, 10);
      if (!val || val < 1) return;
      const idx = filteredQuestions.findIndex((q) => q.num === val);
      if (idx >= 0) {
        currentIndex = idx;
        renderCurrentQuestion();
        renderSheet();
        el.jumpNumInput.value = "";
      } else {
        showToast(`当前列表中没有第 ${val} 题`);
      }
    };
    el.btnJumpNum.addEventListener("click", doJumpNum);
    el.jumpNumInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doJumpNum();
    });

    // 选项点击
    el.qOptions.addEventListener("click", (e) => {
      const btn = e.target.closest(".option-btn");
      if (!btn) return;
      handleOptionClick(btn.dataset.key);
    });

    // 多选提交
    el.btnSubmitMulti.addEventListener("click", () => {
      if (filteredQuestions.length === 0) return;
      submitAnswer(filteredQuestions[currentIndex], Array.from(pendingMultiSelections));
    });

    // 收藏本题
    el.btnFavorite.addEventListener("click", () => {
      if (filteredQuestions.length === 0) return;
      const q = filteredQuestions[currentIndex];
      if (state.favorites[q.id]) delete state.favorites[q.id];
      else state.favorites[q.id] = true;
      state.favTimes[q.id] = Date.now();
      saveState(true);
      renderSidebar();
      renderCurrentQuestion();
      renderSheet();
    });

    // 重做本题
    el.btnRedoQuestion.addEventListener("click", () => {
      if (filteredQuestions.length === 0) return;
      const q = filteredQuestions[currentIndex];
      if (state.records[q.id]) {
        state.records[q.id].selected = [];
        state.records[q.id].lastTime = Date.now();
        saveState(true);
        renderSidebar();
        renderCurrentQuestion();
        renderSheet();
        showToast("已重置本题作答状态，可以重新作答");
      }
    });

    // 从错题本移出
    el.btnRemoveFromWrong.addEventListener("click", () => {
      if (filteredQuestions.length === 0) return;
      const q = filteredQuestions[currentIndex];
      if (state.records[q.id]) {
        state.records[q.id].inWrongBook = false;
        state.records[q.id].lastTime = Date.now();
        saveState(true);
        renderSidebar();
        if (customScope === "allWrong" || currentFilter === "wrong") {
          refreshFilteredQuestions();
        }
        renderCurrentQuestion();
        renderSheet();
        showToast("已移出错题本！");
      }
    });

    // 个人笔记实时保存
    let noteTimer = null;
    el.noteInput.addEventListener("input", () => {
      if (filteredQuestions.length === 0) return;
      const q = filteredQuestions[currentIndex];
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => {
        const val = el.noteInput.value.trim();
        if (val) state.notes[q.id] = val;
        else delete state.notes[q.id];
        state.noteTimes[q.id] = Date.now();
        saveState(true);
        el.noteSavedTip.textContent = "已离线保存";
      }, 300);
    });

    // 上一题 / 下一题
    el.btnPrev.addEventListener("click", () => {
      if (currentIndex > 0) {
        currentIndex--;
        renderCurrentQuestion();
        renderSheet();
      }
    });

    el.btnNext.addEventListener("click", () => {
      if (currentIndex < filteredQuestions.length - 1) {
        currentIndex++;
        renderCurrentQuestion();
        renderSheet();
      }
    });

    // 答题卡点击
    el.sheetBody.addEventListener("click", (e) => {
      const cell = e.target.closest(".sheet-cell");
      if (!cell) return;
      currentIndex = parseInt(cell.dataset.idx, 10);
      renderCurrentQuestion();
      renderSheet();
      closeDrawers();
    });

    // 定位下一未做题
    el.btnJumpNextUnanswered.addEventListener("click", () => {
      const n = filteredQuestions.length;
      if (n === 0) return;
      for (let offset = 1; offset <= n; offset++) {
        const i = (currentIndex + offset) % n;
        const rec = state.records[filteredQuestions[i].id];
        if (!(rec && rec.selected && rec.selected.length > 0)) {
          currentIndex = i;
          renderCurrentQuestion();
          renderSheet();
          closeDrawers();
          return;
        }
      }
      showToast("当前列表中的题目已全部做完！");
    });

    // 重置本章记录（软重置，带时间戳，可同步到另一台设备）
    el.btnResetChapter.addEventListener("click", () => {
      const targetList = getBaseQuestionPool();
      if (targetList.length === 0) return;
      if (!confirm(`确定要清除当前范围（${targetList.length} 题）的作答记录吗？（收藏和笔记会保留）`)) return;
      const now = Date.now();
      targetList.forEach((q) => {
        if (state.records[q.id]) {
          state.records[q.id] = {
            selected: [],
            isCorrect: false,
            attempts: 0,
            wrongCount: 0,
            inWrongBook: false,
            lastTime: now
          };
        }
      });
      saveState(true);
      renderSidebar();
      refreshFilteredQuestions();
      renderCurrentQuestion();
      renderSheet();
      showToast("已重置当前范围做题记录");
    });

    // 错题本事件
    el.wrongChapterChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".filter-chip");
      if (!chip) return;
      wrongFilterChapter = chip.dataset.wch;
      renderWrongBook();
    });

    el.wrongSortSelect.addEventListener("change", () => {
      wrongSortBy = el.wrongSortSelect.value;
      renderWrongBook();
    });

    el.btnStartWrongPractice.addEventListener("click", () => {
      customScope = "allWrong";
      currentFilter = "all";
      currentIndex = 0;
      switchView("practice");
      renderSidebar();
    });

    el.btnBackToPractice.addEventListener("click", () => {
      customScope = null;
      switchView("practice");
      renderSidebar();
    });

    el.wrongListContainer.addEventListener("click", (e) => {
      const locBtn = e.target.closest("[data-wrong-locate]");
      if (locBtn) {
        locateQuestionById(locBtn.dataset.wrongLocate, true);
        return;
      }
      const redoBtn = e.target.closest("[data-wrong-redo]");
      if (redoBtn) {
        const qid = redoBtn.dataset.wrongRedo;
        if (state.records[qid]) {
          state.records[qid].selected = [];
          state.records[qid].lastTime = Date.now();
          saveState(true);
        }
        customScope = "allWrong";
        currentFilter = "all";
        locateQuestionById(qid, false);
        return;
      }
      const remBtn = e.target.closest("[data-wrong-remove]");
      if (remBtn) {
        const qid = remBtn.dataset.wrongRemove;
        if (state.records[qid]) {
          state.records[qid].inWrongBook = false;
          state.records[qid].lastTime = Date.now();
          saveState(true);
          renderSidebar();
          renderWrongBook();
          showToast("已从错题本移出");
        }
      }
    });

    // 全局搜索
    el.globalSearchInput.addEventListener("input", () => {
      renderSearchDropdown(el.globalSearchInput.value);
    });

    el.btnClearSearch.addEventListener("click", () => {
      el.globalSearchInput.value = "";
      renderSearchDropdown("");
    });

    el.searchDropdown.addEventListener("click", (e) => {
      const item = e.target.closest(".search-item");
      if (!item) return;
      locateQuestionById(item.dataset.searchQid, true);
      el.searchDropdown.classList.add("hidden");
      el.topbarSearchWrap.classList.remove("mobile-search-open");
    });

    // 手机端搜索展开按钮
    el.btnMobileSearch.addEventListener("click", () => {
      const willOpen = !el.topbarSearchWrap.classList.contains("mobile-search-open");
      closeDrawers();
      if (willOpen) {
        el.topbarSearchWrap.classList.add("mobile-search-open");
        el.globalSearchInput.focus();
      }
    });

    // 手机端侧边栏关闭与快捷功能入口
    $("btnCloseSidebar").addEventListener("click", closeDrawers);
    $("btnSidebarWrong").addEventListener("click", () => switchView("wrongBook"));
    $("btnSidebarExam").addEventListener("click", () => switchView("exam"));
    $("btnSidebarStats").addEventListener("click", () => { closeDrawers(); openStatsModal(); });
    $("btnSidebarSync").addEventListener("click", () => { closeDrawers(); openSyncModal(); });

    // 手机端底部操作栏
    el.btnMobPrev.addEventListener("click", () => el.btnPrev.click());
    el.btnMobNext.addEventListener("click", () => el.btnNext.click());
    el.btnMobWrong.addEventListener("click", () => switchView("wrongBook"));
    el.btnMobSheet.addEventListener("click", () => {
      el.sheetPanel.classList.toggle("open");
      el.backdrop.classList.toggle("hidden", !el.sheetPanel.classList.contains("open"));
    });

    // 手机端左右滑动切题手势
    let touchStartX = 0, touchStartY = 0;
    el.questionCard.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });
    el.questionCard.addEventListener("touchend", (e) => {
      if (e.changedTouches.length !== 1) return;
      const tag = e.target?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT") return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 68 && Math.abs(dx) > Math.abs(dy) * 1.8) {
        if (dx < 0 && currentIndex < filteredQuestions.length - 1) {
          currentIndex++;
          renderCurrentQuestion();
          renderSheet();
        } else if (dx > 0 && currentIndex > 0) {
          currentIndex--;
          renderCurrentQuestion();
          renderSheet();
        }
      }
    }, { passive: true });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-box")) {
        el.searchDropdown.classList.add("hidden");
      }
    });

    // 模拟考事件
    $("btnExamSelectAll").addEventListener("click", () => {
      el.examChapterCheckboxes.querySelectorAll("input").forEach((i) => (i.checked = true));
    });
    $("btnExamSelectNone").addEventListener("click", () => {
      el.examChapterCheckboxes.querySelectorAll("input").forEach((i) => (i.checked = false));
    });
    $("btnStartExam").addEventListener("click", startExam);
    $("btnExitExam").addEventListener("click", () => switchView("practice"));

    el.examQOptions.addEventListener("click", (e) => {
      if (!examSession || examSession.submitted) return;
      const btn = e.target.closest(".option-btn");
      if (!btn) return;
      const key = btn.dataset.ekey;
      const q = examSession.displayQuestions[examSession.index];
      if (!examSession.answers[q.id]) examSession.answers[q.id] = new Set();
      if (q.type === "single") {
        examSession.answers[q.id] = new Set([key]);
      } else {
        if (examSession.answers[q.id].has(key)) examSession.answers[q.id].delete(key);
        else examSession.answers[q.id].add(key);
      }
      renderExamQuestion();
    });

    el.examSheetGrid.addEventListener("click", (e) => {
      const cell = e.target.closest(".sheet-cell");
      if (!cell || !examSession) return;
      examSession.index = parseInt(cell.dataset.eidx, 10);
      renderExamQuestion();
    });

    $("btnExamPrev").addEventListener("click", () => {
      if (examSession && examSession.index > 0) {
        examSession.index--;
        renderExamQuestion();
      }
    });
    $("btnExamNext").addEventListener("click", () => {
      if (examSession && examSession.index < examSession.displayQuestions.length - 1) {
        examSession.index++;
        renderExamQuestion();
      }
    });
    $("btnSubmitExam").addEventListener("click", () => {
      if (!examSession) return;
      const unans = examSession.questions.filter((q) => !(examSession.answers[q.id]?.size > 0)).length;
      if (unans > 0 && !confirm(`还有 ${unans} 题未作答，确定现在交卷吗？`)) return;
      submitExam();
    });
    $("btnAbortExam").addEventListener("click", () => {
      if (examSession && !examSession.submitted && !confirm("测验尚未交卷，确定退出吗？")) return;
      if (examSession?.timerId) clearInterval(examSession.timerId);
      examSession = null;
      switchView("practice");
    });

    $("btnReviewExamAll").addEventListener("click", () => {
      examSession.displayQuestions = examSession.questions;
      examSession.index = 0;
      el.examResultPanel.classList.add("hidden");
      el.examRunningPanel.classList.remove("hidden");
      $("btnSubmitExam").classList.add("hidden");
      renderExamQuestion();
    });
    $("btnReviewExamWrong").addEventListener("click", () => {
      if (!examSession.wrongQuestions?.length) return;
      examSession.displayQuestions = examSession.wrongQuestions;
      examSession.index = 0;
      el.examResultPanel.classList.add("hidden");
      el.examRunningPanel.classList.remove("hidden");
      $("btnSubmitExam").classList.add("hidden");
      renderExamQuestion();
    });
    $("btnRestartExam").addEventListener("click", () => {
      examSession = null;
      renderExamSetupIfIdle();
    });
    $("btnExamResultHome").addEventListener("click", () => {
      examSession = null;
      switchView("practice");
    });

    // 统计弹窗与备份
    $("btnCloseStatsModal").addEventListener("click", () => el.statsModal.classList.add("hidden"));
    el.statsModal.addEventListener("click", (e) => {
      if (e.target === el.statsModal) el.statsModal.classList.add("hidden");
    });
    el.statsChapterTable.addEventListener("click", (e) => {
      const row = e.target.closest(".stats-ch-row");
      if (!row) return;
      el.statsModal.classList.add("hidden");
      customScope = null;
      currentChapterId = row.dataset.statCh;
      currentFilter = "all";
      currentIndex = 0;
      switchView("practice");
      renderSidebar();
    });

    $("btnExportData").addEventListener("click", exportBackup);
    el.inputImportData.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) importBackup(file);
      e.target.value = "";
    });
    $("btnClearAllData").addEventListener("click", () => {
      if (!confirm("确定清空所有做题记录、错题本、收藏和笔记吗？此操作不可撤销（建议先导出备份）。")) return;
      const theme = state.settings.theme;
      const now = Date.now();
      const cleared = createDefaultState();
      cleared.settings.theme = theme;
      // 为已有题打上软清除时间戳，确保云同步不会把旧记录拉回
      Object.keys(state.records).forEach((qid) => {
        cleared.records[qid] = { selected: [], isCorrect: false, attempts: 0, wrongCount: 0, inWrongBook: false, lastTime: now };
      });
      Object.keys(state.favorites).forEach((qid) => { cleared.favTimes[qid] = now; });
      Object.keys(state.notes).forEach((qid) => { cleared.noteTimes[qid] = now; });
      cleared.streakUpdatedAt = now;
      state = cleared;
      saveState(true);
      renderSidebar();
      refreshFilteredQuestions();
      renderCurrentQuestion();
      renderSheet();
      openStatsModal();
      showToast("已清空全部记录");
    });

    // 云同步弹窗事件
    el.btnOpenSync.addEventListener("click", openSyncModal);
    $("btnCloseSyncModal").addEventListener("click", () => el.syncModal.classList.add("hidden"));
    el.syncModal.addEventListener("click", (e) => {
      if (e.target === el.syncModal) el.syncModal.classList.add("hidden");
    });
    $("btnToggleTokenVis").addEventListener("click", () => {
      const isPwd = el.syncTokenInput.type === "password";
      el.syncTokenInput.type = isPwd ? "text" : "password";
      $("btnToggleTokenVis").textContent = isPwd ? "隐藏" : "显示";
    });
    el.btnSyncNow.addEventListener("click", () => syncWithGist({ silent: false }));
    el.btnSaveAndSync.addEventListener("click", async () => {
      const token = el.syncTokenInput.value.trim();
      const gistId = el.syncGistIdInput.value.trim();
      if (!token) {
        showToast("请先输入 GitHub Token");
        return;
      }
      syncCfg.token = token;
      syncCfg.gistId = gistId;
      syncCfg.autoSync = el.chkAutoSync.checked;
      saveSyncCfg();
      await syncWithGist({ silent: false });
    });
    el.btnDisconnectSync.addEventListener("click", () => {
      if (!confirm("断开云同步不会删除本地和云端已有数据，确定断开吗？")) return;
      syncCfg = { token: "", gistId: "", autoSync: true, lastSyncAt: 0 };
      saveSyncCfg();
      setSyncUI("idle");
      openSyncModal();
      showToast("已断开云同步");
    });
    el.btnCopyPairCode.addEventListener("click", copyPairCode);
    el.btnApplyPairCode.addEventListener("click", applyPairCode);

    // 断网恢复 & 切回前台自动补同步
    window.addEventListener("online", () => {
      if (isSyncConfigured() && syncCfg.autoSync) {
        syncWithGist({ silent: true });
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && isSyncConfigured() && syncCfg.autoSync && navigator.onLine) {
        // 距离上次同步超过 30 秒再静默拉取一次，切手机/电脑秒见最新进度
        if (Date.now() - (syncCfg.lastSyncAt || 0) > 30000 || syncStatus === "pending") {
          syncWithGist({ silent: true });
        }
      }
    });

    // 移动端/窄屏抽屉
    $("btnToggleSidebar").addEventListener("click", () => {
      el.sidebar.classList.toggle("open");
      el.backdrop.classList.toggle("hidden", !el.sidebar.classList.contains("open"));
    });
    $("btnToggleSheet").addEventListener("click", () => {
      el.sheetPanel.classList.toggle("open");
      el.backdrop.classList.toggle("hidden", !el.sheetPanel.classList.contains("open"));
    });
    $("btnCloseSheet").addEventListener("click", closeDrawers);
    el.backdrop.addEventListener("click", closeDrawers);

    // 键盘快捷键
    document.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") document.activeElement.blur();
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        el.globalSearchInput.focus();
        return;
      }

      if (activeView !== "practice" || filteredQuestions.length === 0) return;
      const q = filteredQuestions[currentIndex];
      const rec = state.records[q.id];
      const isAnswered = Boolean(rec && rec.selected && rec.selected.length > 0);
      const upper = e.key.toUpperCase();

      const numToLetter = { "1": "A", "2": "B", "3": "C", "4": "D", "5": "E" };
      const letter = numToLetter[e.key] || (["A", "B", "C", "D", "E"].includes(upper) ? upper : null);

      if (letter && q.options[letter]) {
        e.preventDefault();
        handleOptionClick(letter);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (q.type === "multi" && !isAnswered && state.settings.studyMode === "practice") {
          submitAnswer(q, Array.from(pendingMultiSelections));
        } else if (currentIndex < filteredQuestions.length - 1) {
          currentIndex++;
          renderCurrentQuestion();
          renderSheet();
        }
      } else if (e.key === "ArrowLeft") {
        if (currentIndex > 0) {
          currentIndex--;
          renderCurrentQuestion();
          renderSheet();
        }
      } else if (e.key === "ArrowRight") {
        if (currentIndex < filteredQuestions.length - 1) {
          currentIndex++;
          renderCurrentQuestion();
          renderSheet();
        }
      } else if (upper === "F") {
        el.btnFavorite.click();
      } else if (upper === "R") {
        el.btnRedoQuestion.click();
      }
    });
  }

  // ==================== GitHub Gist 智能双向同步引擎 ====================
  function isSyncConfigured() {
    return Boolean(syncCfg.token && syncCfg.gistId);
  }

  function formatSyncTime(ts) {
    if (!ts) return "从未同步";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function setSyncUI(status, errMsg = "") {
    syncStatus = status;
    syncErrorMsg = errMsg;
    const dotCls = {
      idle: "sync-dot sync-idle",
      ok: "sync-dot sync-ok",
      busy: "sync-dot sync-busy",
      pending: "sync-dot sync-pending",
      err: "sync-dot sync-err"
    }[status] || "sync-dot sync-idle";

    const labelMap = {
      idle: "云同步",
      ok: "已同步",
      busy: "同步中",
      pending: "待同步",
      err: "同步异常"
    };

    el.syncStatusDot.className = dotCls;
    el.syncStatusLabel.textContent = labelMap[status] || "云同步";

    if (!el.syncModal.classList.contains("hidden")) {
      refreshSyncModalBanner();
    }
  }

  function refreshSyncModalBanner() {
    el.syncModalDot.className = el.syncStatusDot.className;
    const configured = isSyncConfigured();
    el.btnSyncNow.classList.toggle("hidden", !configured);
    el.btnDisconnectSync.classList.toggle("hidden", !configured);
    el.btnCopyPairCode.disabled = !configured;

    if (!configured) {
      el.syncStateTitle.textContent = "尚未配置云同步";
      el.syncStateDesc.textContent = "配置后，手机与电脑答题进度、错题本、收藏与笔记将按时间戳自动合并同步，断网照常本地刷题。";
    } else if (syncStatus === "busy") {
      el.syncStateTitle.textContent = "正在与 GitHub Gist 双向合并同步...";
      el.syncStateDesc.textContent = `Gist ID: ${syncCfg.gistId}`;
    } else if (syncStatus === "err") {
      el.syncStateTitle.textContent = "同步失败";
      el.syncStateDesc.textContent = syncErrorMsg || "请检查网络/代理或 Token 权限（需勾选 gist）。";
    } else if (syncStatus === "pending") {
      el.syncStateTitle.textContent = navigator.onLine ? "有本地变更待同步" : "当前离线，联网后将自动同步";
      el.syncStateDesc.textContent = `上次同步：${formatSyncTime(syncCfg.lastSyncAt)} · Gist ID: ${syncCfg.gistId}`;
    } else {
      el.syncStateTitle.textContent = "云同步已连接";
      el.syncStateDesc.textContent = `上次同步：${formatSyncTime(syncCfg.lastSyncAt)} · Gist ID: ${syncCfg.gistId}`;
    }
  }

  function openSyncModal() {
    el.syncTokenInput.value = syncCfg.token || "";
    el.syncGistIdInput.value = syncCfg.gistId || "";
    el.chkAutoSync.checked = syncCfg.autoSync !== false;
    el.pairCodeInput.value = "";
    el.syncModal.classList.remove("hidden");
    refreshSyncModalBanner();
  }

  // 题级时间戳智能合并算法（避免手机离线与电脑离线互相覆盖）
  function mergeStates(localRaw, remoteRaw) {
    const local = normalizeState(localRaw || {});
    const remote = normalizeState(remoteRaw || {});
    const merged = createDefaultState();

    // 1. 保留本机偏好（主题、背题模式等按本机设备习惯优先）
    merged.settings = { ...local.settings };

    // 2. 逐题合并 records
    const allRecIds = new Set([...Object.keys(local.records), ...Object.keys(remote.records)]);
    allRecIds.forEach((qid) => {
      const a = local.records[qid];
      const b = remote.records[qid];
      if (!a) { merged.records[qid] = { ...b }; return; }
      if (!b) { merged.records[qid] = { ...a }; return; }

      const ta = a.lastTime || 0;
      const tb = b.lastTime || 0;
      const newer = ta >= tb ? a : b;
      const older = ta >= tb ? b : a;
      // 若最新操作是一次显式软重置（attempts === 0 && selected.length === 0），尊重重置
      const isReset = newer.attempts === 0 && (!newer.selected || newer.selected.length === 0) && !newer.inWrongBook;
      merged.records[qid] = {
        selected: Array.isArray(newer.selected) ? newer.selected.slice() : [],
        isCorrect: Boolean(newer.isCorrect),
        attempts: isReset ? 0 : Math.max(newer.attempts || 0, older.attempts || 0),
        wrongCount: isReset ? 0 : Math.max(newer.wrongCount || 0, older.wrongCount || 0),
        inWrongBook: Boolean(newer.inWrongBook),
        lastTime: Math.max(ta, tb)
      };
    });

    // 3. 逐题合并 favorites（带时间戳支持取消收藏同步）
    const allFavIds = new Set([
      ...Object.keys(local.favorites), ...Object.keys(remote.favorites),
      ...Object.keys(local.favTimes), ...Object.keys(remote.favTimes)
    ]);
    allFavIds.forEach((qid) => {
      const ta = local.favTimes[qid] || (local.favorites[qid] ? 1 : 0);
      const tb = remote.favTimes[qid] || (remote.favorites[qid] ? 1 : 0);
      const useLocal = ta >= tb;
      const isFav = useLocal ? Boolean(local.favorites[qid]) : Boolean(remote.favorites[qid]);
      if (isFav) merged.favorites[qid] = true;
      const maxT = Math.max(ta, tb);
      if (maxT > 1) merged.favTimes[qid] = maxT;
    });

    // 4. 逐题合并 notes（带时间戳支持编辑/清空同步）
    const allNoteIds = new Set([
      ...Object.keys(local.notes), ...Object.keys(remote.notes),
      ...Object.keys(local.noteTimes), ...Object.keys(remote.noteTimes)
    ]);
    allNoteIds.forEach((qid) => {
      const ta = local.noteTimes[qid] || (local.notes[qid] ? 1 : 0);
      const tb = remote.noteTimes[qid] || (remote.notes[qid] ? 1 : 0);
      const text = ta >= tb ? (local.notes[qid] || "") : (remote.notes[qid] || "");
      if (text) merged.notes[qid] = text;
      const maxT = Math.max(ta, tb);
      if (maxT > 1) merged.noteTimes[qid] = maxT;
    });

    // 4.5 逐题合并主观题背诵掌握度（subjectiveMastery）
    const allSubIds = new Set([
      ...Object.keys(local.subjectiveMastery || {}), ...Object.keys(remote.subjectiveMastery || {}),
      ...Object.keys(local.subjectiveTimes || {}), ...Object.keys(remote.subjectiveTimes || {})
    ]);
    allSubIds.forEach((qid) => {
      const ta = (local.subjectiveTimes && local.subjectiveTimes[qid]) || (local.subjectiveMastery?.[qid] ? 1 : 0);
      const tb = (remote.subjectiveTimes && remote.subjectiveTimes[qid]) || (remote.subjectiveMastery?.[qid] ? 1 : 0);
      const val = ta >= tb ? (local.subjectiveMastery?.[qid] || "") : (remote.subjectiveMastery?.[qid] || "");
      if (val) merged.subjectiveMastery[qid] = val;
      const maxT = Math.max(ta, tb);
      if (maxT > 1) merged.subjectiveTimes[qid] = maxT;
    });

    // 4.6 逐条合并教材考点背诵进度（notesMastery）
    const allNoteIds2 = new Set([
      ...Object.keys(local.notesMastery || {}), ...Object.keys(remote.notesMastery || {}),
      ...Object.keys(local.notesTimes || {}), ...Object.keys(remote.notesTimes || {})
    ]);
    allNoteIds2.forEach((nid) => {
      const ta = (local.notesTimes && local.notesTimes[nid]) || (local.notesMastery?.[nid] ? 1 : 0);
      const tb = (remote.notesTimes && remote.notesTimes[nid]) || (remote.notesMastery?.[nid] ? 1 : 0);
      const val = ta >= tb ? (local.notesMastery?.[nid] || "") : (remote.notesMastery?.[nid] || "");
      if (val) merged.notesMastery[nid] = val;
      const maxT = Math.max(ta, tb);
      if (maxT > 1) merged.notesTimes[nid] = maxT;
    });

    // 5. 连对统计与上次停留位置
    merged.bestStreak = Math.max(local.bestStreak || 0, remote.bestStreak || 0);
    if ((local.streakUpdatedAt || 0) >= (remote.streakUpdatedAt || 0)) {
      merged.streak = local.streak || 0;
      merged.streakUpdatedAt = local.streakUpdatedAt || 0;
    } else {
      merged.streak = remote.streak || 0;
      merged.streakUpdatedAt = remote.streakUpdatedAt || 0;
    }

    const lvLocal = local.lastView || {};
    const lvRemote = remote.lastView || {};
    merged.lastView = (lvLocal.updatedAt || 0) >= (lvRemote.updatedAt || 0) ? { ...lvLocal } : { ...lvRemote };

    return merged;
  }

  function buildCloudPayload(st) {
    // 剔除本机视觉设置，只同步刷题数据；绝不包含 token
    return {
      app: "marxism-quiz-sync",
      version: 2,
      updatedAt: Date.now(),
      data: {
        records: st.records,
        favorites: st.favorites,
        favTimes: st.favTimes,
        notes: st.notes,
        noteTimes: st.noteTimes,
        subjectiveMastery: st.subjectiveMastery || {},
        subjectiveTimes: st.subjectiveTimes || {},
        notesMastery: st.notesMastery || {},
        notesTimes: st.notesTimes || {},
        streak: st.streak,
        bestStreak: st.bestStreak,
        streakUpdatedAt: st.streakUpdatedAt,
        lastView: st.lastView
      }
    };
  }

  async function githubRequest(url, method, body) {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${syncCfg.token}`,
        "Content-Type": "application/json"
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) {
      let detail = "";
      try {
        const j = await res.json();
        detail = j.message || "";
      } catch (e) {}
      if (res.status === 401) throw new Error("Token 无效或已过期，请检查是否勾选了 gist 权限");
      if (res.status === 404) throw new Error("找不到该 Gist ID，请检查 ID 或留空自动新建");
      throw new Error(`GitHub API 错误 (${res.status}) ${detail}`);
    }
    return res.json();
  }

  async function syncWithGist({ silent = false } = {}) {
    if (!syncCfg.token) {
      setSyncUI("idle");
      return false;
    }
    if (!navigator.onLine) {
      setSyncUI("pending");
      if (!silent) showToast("当前处于离线状态，联网后会自动同步");
      return false;
    }
    if (syncInFlight) {
      pendingSyncAfterFlight = true;
      return false;
    }

    syncInFlight = true;
    setSyncUI("busy");

    try {
      // 场景 A：尚未创建 Gist -> 自动创建私有 Gist
      if (!syncCfg.gistId) {
        const payload = buildCloudPayload(state);
        const created = await githubRequest("https://api.github.com/gists", "POST", {
          description: "马克思主义基本原理 · 跨设备刷题同步存档（私有）",
          public: false,
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(payload, null, 2) }
          }
        });
        syncCfg.gistId = created.id;
        syncCfg.lastSyncAt = Date.now();
        saveSyncCfg();
        el.syncGistIdInput.value = created.id;
        setSyncUI("ok");
        if (!silent) showToast("已自动创建私有云存档并同步完成！");
        return true;
      }

      // 场景 B：拉取云端 -> 智能合并 -> 写回云端
      const gist = await githubRequest(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, "GET");
      const fileObj = gist.files && gist.files[GIST_FILENAME];
      let remoteData = null;
      let remoteStr = "";

      if (fileObj) {
        remoteStr = fileObj.truncated && fileObj.raw_url
          ? await (await fetch(fileObj.raw_url)).text()
          : (fileObj.content || "");
        try {
          const parsed = JSON.parse(remoteStr);
          remoteData = parsed.data || parsed;
        } catch (e) {
          remoteData = null;
        }
      }

      const merged = remoteData ? mergeStates(state, remoteData) : state;
      state = merged;
      saveState(false);

      const newPayload = buildCloudPayload(state);
      const remoteDataComparable = remoteData ? JSON.stringify(buildCloudPayload(normalizeState(remoteData)).data) : "";
      const mergedComparable = JSON.stringify(newPayload.data);

      if (mergedComparable !== remoteDataComparable || !fileObj) {
        await githubRequest(`https://api.github.com/gists/${encodeURIComponent(syncCfg.gistId)}`, "PATCH", {
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(newPayload, null, 2) }
          }
        });
      }

      syncCfg.lastSyncAt = Date.now();
      saveSyncCfg();
      setSyncUI("ok");

      // 刷新全部界面以呈现合并后的最新进度
      renderSidebar();
      if (activeView === "practice") {
        const keepId = filteredQuestions[currentIndex]?.id || state.lastView.questionId;
        refreshFilteredQuestions(keepId);
        renderCurrentQuestion();
        renderSheet();
      } else if (activeView === "wrongBook") {
        renderWrongBook();
      }

      if (!silent) showToast("双向云同步成功！手机与电脑记录已合并");
      return true;
    } catch (err) {
      setSyncUI("err", err.message || "网络请求失败");
      if (!silent) showToast(`同步失败：${err.message || "请检查网络"}`);
      return false;
    } finally {
      syncInFlight = false;
      if (pendingSyncAfterFlight) {
        pendingSyncAfterFlight = false;
        scheduleAutoSync();
      }
    }
  }

  function scheduleAutoSync() {
    if (!isSyncConfigured() || !syncCfg.autoSync) return;
    setSyncUI("pending");
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      syncWithGist({ silent: true });
    }, 2200);
  }

  function copyPairCode() {
    if (!isSyncConfigured()) {
      showToast("请先完成本机配置并同步一次");
      return;
    }
    const raw = JSON.stringify({ t: syncCfg.token, g: syncCfg.gistId });
    const code = "MXSYNC1:" + btoa(unescape(encodeURIComponent(raw)));
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(
        () => showToast("已复制配对码！发到手机粘贴即可一键连接"),
        () => { window.prompt("请复制下方配对码发到手机：", code); }
      );
    } else {
      window.prompt("请复制下方配对码发到手机：", code);
    }
  }

  async function applyPairCode() {
    const rawInput = el.pairCodeInput.value.trim();
    if (!rawInput.startsWith("MXSYNC1:")) {
      showToast("配对码格式不正确，应以 MXSYNC1: 开头");
      return;
    }
    try {
      const jsonStr = decodeURIComponent(escape(atob(rawInput.slice(8))));
      const parsed = JSON.parse(jsonStr);
      if (!parsed.t || !parsed.g) throw new Error("字段缺失");
      syncCfg.token = parsed.t;
      syncCfg.gistId = parsed.g;
      syncCfg.autoSync = true;
      saveSyncCfg();
      el.syncTokenInput.value = syncCfg.token;
      el.syncGistIdInput.value = syncCfg.gistId;
      el.chkAutoSync.checked = true;
      el.pairCodeInput.value = "";
      await syncWithGist({ silent: false });
    } catch (e) {
      showToast("配对码解析失败，请确认完整复制");
    }
  }

  // ==================== PWA Service Worker 注册 ====================
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // 导出合并函数供自测校验
  window.__MARXISM_MERGE__ = mergeStates;

  // ==================== 启动初始化 ====================
  function init() {
    applyTheme();
    applyStudyModeUI();
    bindEvents();
    renderSidebar();
    refreshFilteredQuestions(state.lastView.questionId);
    renderCurrentQuestion();
    renderSheet();
    setSyncUI(isSyncConfigured() ? "ok" : "idle");
    registerServiceWorker();

    // 启动时若已配置云同步且在线，静默拉取并合并云端最新记录
    if (isSyncConfigured() && syncCfg.autoSync && navigator.onLine) {
      syncWithGist({ silent: true });
    }
  }

  init();
})();
