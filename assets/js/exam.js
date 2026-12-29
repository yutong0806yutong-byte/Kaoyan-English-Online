// 机考外壳。参照雅思机考的样子做的一页：
//   顶栏（卷名 / 计时 / 工具栏）→ 大题信息条 → 左右两栏（左原文、右题目，中间可拖的分隔条）
//   → 底部题号导航（每题的作答状态 + ◀ ▶ 换题）。
// 每个大题（完形、每一篇阅读、新题型、翻译、每一道写作）都能单独提交；交卷则一次交全部。
// 已提交的部分切成「回顾」态：显示对错、解析、译文、复盘笔记。
//
// 这一页只负责做题与回顾；配置页在 home.js，成绩报告在 result.js，
// 划词高亮在 highlight.js，AI 面板在 ai.js。

import { h, esc, $, $$, richText, promptText, countWords, fmtClock, fmtScore, toast, modal, copyText } from './util.js';
import { attempts, settings, wordbook, mistakes } from './store.js';
import { loadPaper, loadExplanations, loadTranslations, partsFor, sectionsFor, gradePart, summarize, migrateSubmitted, isAnswered, OBJECTIVE, SUBTYPE_CN } from './data.js';
import { Highlighter } from './highlight.js';
import { AIDrawer } from './ai.js';
import { openSettings, openHelp } from './dialogs.js';
import { ActivityTracker } from './activity.js';
import { loadDict, lookup, speak, showCard, showBtCard, openWordbook, addWord, wordbookWordsIn, hideWord, isWordHidden, hiddenWordList, unhideWord } from './wordbook.js';
import { openLongsDialog, openNotesDialog } from './books.js';
import { pushUndo } from './undo.js';

/** 解析数据没加载到时用的空壳（只读，不会被写坏）。 */
const EMPTY_EXPL = { summaries: {}, questions: {} };

/**
 * 写作评分档次：键是满分（10 / 20），值是一串 [下限, 上限, 说明]。
 * 说明里的「第 N 档：」前缀会拿来做下拉选项的短标签。
 */
const WRITING_BAND_ROWS = {
  10: [
    [9, 10, '第五档：完成全部任务，语法结构与词汇丰富准确，格式恰当，有效使用衔接手段'],
    [7, 8, '第四档：完成全部任务，语言较丰富，基本无错误，格式恰当'],
    [5, 6, '第三档：基本完成任务，有一些错误但不影响理解'],
    [3, 4, '第二档：未能按要求完成任务，错误较多，影响理解'],
    [1, 2, '第一档：明显遗漏要点，语言错误多，有碍理解'],
    [0, 0, '零档：内容与题目无关或无法辨认'],
  ],
  20: [
    [17, 20, '第五档：完成全部任务，结构丰富准确，词汇多样，衔接自然，文章完整连贯'],
    [13, 16, '第四档：完成全部任务，语言较丰富，结构较清晰，基本无错误'],
    [9, 12, '第三档：基本完成任务，有一些错误，衔接简单'],
    [5, 8, '第二档：未能按要求完成，语言错误较多，影响理解'],
    [1, 4, '第一档：明显遗漏要点，语言错误多，有碍理解'],
    [0, 0, '零档：内容与题目无关或无法辨认'],
  ],
};

/**
 * 「上次回顾看到哪一题」只给回顾用，独立存在 localStorage：
 * 不写进练习记录，免得每翻一题都触发磁盘备份与同步。
 */
const reviewPosKey = (attemptId) => `kyen1:review:${attemptId}`;

function loadReviewPos(attemptId) {
  try {
    const raw = localStorage.getItem(reviewPosKey(attemptId));
    const pos = raw ? JSON.parse(raw) : null;
    return pos && Number(pos.q) ? pos : null;
  } catch {
    return null;
  }
}

function storeReviewPos(attemptId, pos) {
  try {
    localStorage.setItem(reviewPosKey(attemptId), JSON.stringify(pos));
  } catch {
    // 隐私模式下写不进去，忽略
  }
}

/**
 * 把 el 里 [start, end) 这段字符区间用 <mark class=cls> 包起来。
 * 按文本节点边界切开，原有的 <u>/<b> 等行内标记原样保留；data 的键值写成 dataset。
 */
function surroundText(el, start, end, cls, data = null) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let probe;
  while ((probe = walker.nextNode())) nodes.push(probe);
  let base = 0;
  for (const node of nodes) {
    const len = node.data.length;
    const from = Math.max(start, base);
    const to = Math.min(end, base + len);
    if (to > from) {
      let piece = node;
      if (from > base) piece = piece.splitText(from - base);
      if (to - from < piece.data.length) piece.splitText(to - from);
      const mark = document.createElement('mark');
      mark.className = cls;
      if (data) {
        for (const key of Object.keys(data)) mark.dataset[key] = data[key];
      }
      piece.parentNode.insertBefore(mark, piece);
      mark.append(piece);
    }
    base += len;
  }
}

/** 某个大题是不是「单篇阅读」（决定按钮叫「提交本篇」还是「提交本大题」）。 */
function isTextPart(part) {
  return !!part && part.group.id.startsWith('text');
}

/** 题号区间文案：连续几题写成「41–45」，单题就写题号本身。 */
function rangeText(nums) {
  return nums.length > 1 ? `${nums[0]}–${nums[nums.length - 1]}` : `${nums[0]}`;
}

/** 拼接 class：丢掉空段，避免出现多余空格影响 :empty / 相邻选择器。 */
function classNames(...parts) {
  return parts.filter(Boolean).join(' ');
}

export async function mountExam(app, attemptId, query = {}) {
  const record = attempts.get(attemptId);
  if (!record) {
    app.innerHTML = '';
    app.append(
      h(
        'div',
        { class: 'page narrow' },
        h('h1', {}, '未找到这次练习'),
        h('p', {}, '记录可能已被删除。'),
        h('a', { class: 'btn btn-primary', href: '#/' }, '返回首页')
      )
    );
    return () => {};
  }
  const paper = await loadPaper(record.paperId);
  const expl = await loadExplanations(paper.id);
  const screen = new ExamView(app, paper, record, expl, query);
  screen.mount();
  return () => screen.destroy();
}

class ExamView {
  constructor(app, paper, record, expl, query) {
    this.app = app;
    this.paper = paper;
    this.a = record;
    this.expl = expl || EMPTY_EXPL;
    this.tr = null; // 译文异步加载，到了再补画一次
    this.query = query;
    this.parts = partsFor(paper, record);
    this.sections = sectionsFor(paper, record);
    // 题号 → { q, part }，换题、判分、导航都靠它
    this.qMap = new Map();
    for (const part of this.parts) {
      for (const q of part.group.questions) this.qMap.set(q.n, { q, part });
    }
    this.qOrder = this.parts.flatMap((part) => part.qNums);
    const from = String(this.query.from || '');
    // 从错题本进来：← → 和回车只在错题之间跳，不按题号顺序
    this.fromWrong = from === 'wrong';
    // 从练习记录点「继续」进来：顶栏给一个「返回」，回列表
    this.fromHistory = from === 'history';
    // 从错题本「重做」进来（redo=1 / one / wrong / part / paper）：这一趟不出现「回顾」
    this.redoEntry = !!String(this.query.redo || '');
    this.wrongPicked = String(this.query.wrong || '')
      .split(',')
      .map((x) => Number(x))
      .filter((n) => this.qMap.has(n));
    this.heldLetter = null; // 新题型：从选项卡里拿起来、等落到空位上的字母
    this.timerId = null; // 计时器句柄；非 null 表示正在计时
    this.saveTimer = null; // 合并写盘的定时器
    this.warned = new Set(); // 已经提醒过的倒计时节点（10 / 5 分钟）
    // 老练习记录可能缺字段，进页面先补齐
    for (const key of ['answers', 'flags']) record[key] ||= {};
    migrateSubmitted(record);
    for (const key of ['selfScores', 'notes', 'highlights', 'excluded', 'locate', 'locateReview']) record[key] ||= {};
    this.fixLocateTexts();
    this.locateQ = null; // 正在等「点文章里的一句话」的题号
    this.reviewPos = loadReviewPos(record.id); // 上次回顾看到哪一题
    this._alignRaf = 0; // 右栏贴顶滚动的动画句柄
    this._alignSet = 0; // 上一次程序写入的 scrollTop，用来判断用户有没有自己滚
    this.tracker = new ActivityTracker(record);
    // AI 面板里的文字也走站内高亮 / 笔记：把 Highlighter 传进去，重画后能把 mark 画回来
    this.ai = new AIDrawer({
      hl: () => this.hl,
      attemptId: () => this.a?.id || '',
      locate: (text) => this.locateInPassage(text), // 独立窗口里点「定位原文」，回到这边来定位
    });
    // 错题本模式：右下角「回顾」用。redo 只是这一趟的临时状态，不写进练习记录。
    this.batchRedo = null; // 成批 / 单题重做：{ part, nums, scope, picks, texts, done }
    this.wholeRedo = null; // 全卷重做：{ done: { partId: true } }
    this.lastMarkAt = 0;
  }

  get finished() {
    return this.a.status === 'finished';
  }

  /**
   * 这一趟算不算「看解析」：交卷后的报告、错题本里的回顾。
   * 做题（全真模考 / 专项练习 / 练习本进行中）和错题本重做都不算——
   * 这两种不给「笔记本」，生词本 / 长难句本弹窗里也不给释义和提示。
   */
  isReviewEntry() {
    if (this.redoEntry) return false;
    return this.finished || this.fromWrong;
  }

  isLocked(partId) {
    return !!this.a.submitted[partId];
  }

  /** 这部分该不该露出答案与解析：已提交，且已交卷或者开了「即时反馈」。 */
  reviewVisible(partId) {
    return this.isLocked(partId) && (this.finished || settings.get().instantFeedback);
  }

  /** 一次提交覆盖的范围名：单篇阅读写篇名，其余写大题名。 */
  unitName(part) {
    return isTextPart(part) ? part.en : part.section.cn;
  }

  // ------------------------------------------------------------ 生命周期
  mount() {
    const fresh = this.a.status === 'new';
    if (fresh) this.renderIntro();
    else this.renderShell();
    this.loadTranslation();
    this.hintWrongNav();
  }

  /** 从错题本进来时先打个招呼：换题只在错题之间走。 */
  hintWrongNav() {
    if (!this.fromWrong) return;
    const list = this.navList();
    if (list === this.qOrder || list.length < 2) return;
    toast(`错题模式：← → 和回车只在清单里的 ${list.length} 道题之间跳`, 'info', 3800);
  }

  /** 译文单独取，取到再补一次渲染，不挡住做题。 */
  async loadTranslation() {
    const tr = await loadTranslations(this.paper.id).catch(() => null);
    if (this.destroyed || !tr) return;
    this.tr = tr;
    if (this.a.status !== 'new') this.refreshPart();
  }

  destroy() {
    this.destroyed = true;
    this.unbindSelectionLocate();
    this.hideLocatePill();
    this.clearPassageFlash();
    this.ai?.close();
    if (this._alignRaf) cancelAnimationFrame(this._alignRaf);
    this.stopTimer(true);
    this.flushSave();
    this.hl?.destroy();
    // 注册过的事件按同一张表注销，免得漏
    for (const [target, type, fn] of this.pageBindings()) target.removeEventListener(type, fn);
  }

  /** 存记录：平时拖着合并写（300ms），关键节点立刻落盘。 */
  save(atOnce = false) {
    this.tracker?.checkpoint?.();
    clearTimeout(this.saveTimer);
    this.saveTimer = atOnce ? null : setTimeout(() => attempts.save(this.a), 300);
    if (atOnce) attempts.save(this.a);
  }

  flushSave() {
    this.tracker?.checkpoint?.();
    clearTimeout(this.saveTimer);
    attempts.save(this.a);
  }

  /** 记一条学习行为（活动页 / 导出用）。 */
  recordActivity(type, details = {}) {
    const scope = details.partId || this.atPart;
    this.tracker.record(type, {
      partId: this.atPart,
      phase: this.finished || this.isLocked(scope) ? 'review' : 'answer',
      ...details,
    });
    this.save();
  }

  /** 阅读用时只算「前台、没交、页面可见」的时间。 */
  syncReadingTimer() {
    const part = this.currentPart();
    const counting = !this.destroyed && !this.readingBlocked && this.timerId != null && document.visibilityState === 'visible';
    this.tracker.activate(counting ? part.id : null);
  }

  renderReadingTime() {
    const el = this.readingTimeEl;
    if (!el) return;
    const seconds = this.tracker.seconds(this.atPart);
    el.textContent = seconds == null ? '本篇用时：暂无记录' : `本篇用时 ${fmtClock(seconds)}`;
  }

  // ------------------------------------------------------------ 开考前的说明页
  renderIntro() {
    const a = this.a;
    const limit = a.timeLimit ? `${Math.round(a.timeLimit / 60)} 分钟` : '不限时（正计时）';
    const heading = `${this.paper.year} 年考研英语（一）`;
    const modeLabel = a.mode === 'mock' ? '全真模考 · Full Test' : '专项练习 · Practice';
    const clockLine = `时间 Time：${limit}`;
    // 考生须知：一条一句，按顺序原样列出
    const rules = [
      '答题区分左右两栏：左侧为原文，右侧为题目；拖动中间分隔条可调整宽度。',
      '可随时修改答案。完形、每篇阅读、新题型、翻译、写作都可单独提交（「提交本篇 / 提交本大题」），只锁定并批改这一部分；「交卷」才会提交全部。',
      '选中文字后在弹出菜单中选择「高亮」或「笔记」；也可右键操作，点击已有高亮可清除。选区碰到单词中间时会自动扩到完整单词。',
      '作答后停在原题，页面不会自动跳走；需要换题时点底部题号、◀ ▶，或直接点击题目卡片。',
      '底部题号按钮显示每题作答状态，点击可直接跳转。',
      a.timeLimit ? '计时结束时系统将自动提交所有未提交的大题。' : '本次为正计时练习，不会自动交卷。',
      '作答进度自动保存在本机浏览器中，刷新或关闭页面后可继续。',
      '划词、答案变更及每篇阅读用时保存在本机，可通过练习记录页导出备份。',
    ];
    const headCells = ['大题', '内容', '题号', '分值'].map((label) => h('th', {}, label));
    // 每个大题的题号区间、总分，做成一张表
    const rows = this.sections.map((sec) => {
      const mine = this.parts.filter((part) => part.section.id === sec.id);
      const nums = mine.flatMap((part) => part.qNums);
      const max = mine.flatMap((part) => part.group.questions).reduce((sum, q) => sum + q.score, 0);
      return h(
        'tr',
        {},
        h('td', {}, sec.cn),
        h('td', {}, mine.map((part) => part.en).join(' · ')),
        h('td', {}, `${nums[0]}–${nums[nums.length - 1]}`),
        h('td', {}, fmtScore(max))
      );
    });
    this.app.replaceChildren();
    this.app.append(
      h(
        'div',
        { class: 'intro' },
        h('div', { class: 'intro-bar' }, h('span', { class: 'brand' }, 'KAOYAN · CBT')),
        h(
          'div',
          { class: 'intro-card' },
          h('h1', {}, heading),
          h('p', { class: 'intro-sub' }, modeLabel),
          h('p', { class: 'intro-time' }, clockLine),
          h('h3', {}, 'INSTRUCTIONS TO CANDIDATES 考生须知'),
          h('ul', {}, rules.map((text) => h('li', {}, text))),
          h('h3', {}, 'INFORMATION FOR CANDIDATES 试卷信息'),
          h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ...headCells)), h('tbody', {}, rows)),
          h(
            'div',
            { class: 'intro-actions' },
            h('a', { class: 'btn', href: '#/' }, '返回'),
            h(
              'button',
              {
                class: 'btn btn-primary btn-lg',
                type: 'button',
                onclick: () => {
                  this.a.status = 'active';
                  this.a.startedAt = Date.now();
                  this.save(true);
                  this.renderShell();
                },
              },
              '开始考试'
            )
          )
        )
      )
    );
  }
  // ------------------------------------------------------------ 机考外壳
  renderShell() {
    // 看解析的那一趟（交卷后的报告、错题本里的回顾）才给「笔记本」；
    // 做题（全真模考 / 专项练习 / 练习本进行中）和错题本重做时没有。
    const reviewEntry = this.isReviewEntry();
    this.app.replaceChildren();
    this.timerEl = h('button', { class: 'cbt-timer', type: 'button', title: '点击隐藏/显示计时', onclick: () => this.toggleTimer() });
    // 信息条和底部导航先建好，再一起塞进外壳
    this.partBar = h('div', { class: 'cbt-partbar' });
    this.nav = h('footer', { class: 'cbt-nav' });
    this.root = h(
      'div',
      { class: 'cbt' },
      this.buildTopBar(reviewEntry),
      this.partBar,
      this.buildPaneTabs(),
      this.buildPanes(),
      this.nav
    );
    this.app.append(this.root);
    this.syncHiddenBtn();
    this.bindLocateMenu();
    this.unbindSelectionLocate();
    this.bindSelectionLocate();
    this.initDivider();
    const shell = this.root;
    this.hl = new Highlighter(shell, {
      get: (key) => this.a.highlights[key] || [],
      set: (key, list) => {
        if (list.length) this.a.highlights[key] = list;
        else delete this.a.highlights[key];
      },
      onChange: () => {
        this.save();
        this.syncHiddenBtn();
      },
      onEvent: (kind, info) => this.recordActivity(kind, info),
      context: () => ({ q: this.atQ, part: this.currentPart()?.id }),
      cleanLongText: (info) => this.cleanLongText(info),
      // AI 面板里选中英文 → 「定位原文」：去左栏找同一句并闪一下
      // （别叫 locate：那个 key 已经是「定位句」那套对象了）
      locateText: (text) => this.locateInPassage(text),
      dict: {
        enabled: () => {
          const part = this.currentPart();
          return !!part && this.reviewVisible(part.id);
        },
        speak: (text) => speak(text),
        lookup: (text, rect, info) => this.dictLookup(text, rect, info),
        bt: (text, rect, info) => this.dictBt(text, rect, info),
        add: (text, rect, info) => this.dictAdd(text, rect, info),
      },
      // 长难句：选一整句 → 问 AI 或复制提问。
      // available()：只在回顾里给这两项；做题时勾画菜单里不出现 AI。
      ai: {
        ask: (info) => this.askSentence(info),
        copy: (info) => this.copySentencePrompt(info),
        available: () => this.isReviewMode(),
      },
      // 「清除 / 隐藏」面板用：范围内的生词与定位句
      words: {
        inText: (text) => wordbookWordsIn(text),
        hide: (word) => {
          hideWord(word);
          toast(`已隐藏「${word}」的生词标记（Ctrl+Z 可恢复）`, 'info', 2400);
        },
        clear: (word) => {
          const record = wordbook.list().find((item) => String(item.w).toLowerCase() === String(word).toLowerCase());
          if (!record) return;
          wordbook.remove(record.id);
          pushUndo({
            label: `已恢复生词：${record.w}`,
            run: () => {
              wordbook.add({ ...record });
              window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
              toast(`已恢复生词：${record.w}`, 'info', 2000);
            },
          });
          window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
        },
      },
      locate: {
        inRange: (range) => {
          const found = [];
          for (const el of $$('mark.locate', this.left)) {
            const qn = Number(el.dataset.q);
            const kind = el.dataset.locateKind === 'correct' ? 'correct' : 'mine';
            const loc = (kind === 'correct' ? this.a.locateReview : this.a.locate)?.[qn];
            if (!loc || loc.hidden) continue;
            if (found.some((item) => item.qn === qn && item.kind === kind)) continue;
            if (range && !range.intersectsNode(el)) continue;
            found.push({ qn, kind, text: loc.text });
          }
          return found;
        },
        hide: (item) => this.hideLocate(item.kind, item.qn),
        clear: (item) => {
          this.applyLocate(item.kind, item.qn, null, { undo: true });
          toast(`已删除第 ${item.qn} 题的${item.kind === 'correct' ? '「正确的定位句」' : '定位'}（Ctrl+Z 可恢复）`, 'info', 2200);
        },
      },
    });
    this.bindPageEvents();
    this.initEntry();
  }

  /** 顶栏：卷名 / 计时 / 工具按钮。 */
  buildTopBar(reviewEntry) {
    const tools = [];
    // 只有「专项练习 + 还没交 + 有倒计时」才给暂停
    if (this.a.mode !== 'mock' && !this.finished && this.a.timeLimit) tools.push(toolButton('暂停', () => this.pause()));
    // 从左到右：首页 / 返回 / 生词本 / 长难句本 / 笔记本 / 已隐藏 / 设置 / 帮助。
    // 「首页」回站点第一页；「返回」有三种去向：错题本 → 这一年错题清单，
    // 练习记录 → 练习记录列表，正常交卷回顾 → 成绩报告（错题本进来不再给报告入口）。
    // 三个本子都是弹窗，不离开试卷；做题时不给释义和提示。
    tools.push(toolButton('首页', () => this.exit()));
    tools.push(
      this.fromWrong
        ? toolButton('返回', () => this.exitToWrong())
        : this.fromHistory
          ? toolButton('返回', () => this.leave('#/history'))
          : this.finished
            ? h('a', { class: 'tool', href: `#/result/${this.a.id}` }, '返回')
            : null
    );
    tools.push(toolButton('生词本', () => openWordbook({ spoiler: !reviewEntry }), reviewEntry ? '查看收藏的生词' : '查看收藏的生词（做题中只显示单词本身）'));
    tools.push(toolButton('长难句本', () => openLongsDialog({ spoiler: !reviewEntry }), reviewEntry ? '查看标过的长难句' : '查看标过的长难句（做题中只显示句子本身）'));
    if (reviewEntry) tools.push(toolButton('笔记本', () => openNotesDialog()));
    this.hiddenBtn = h('button', { class: 'tool', type: 'button', onclick: () => this.openHiddenPanel() });
    tools.push(this.hiddenBtn);
    tools.push(toolButton('设置', () => openSettings(() => this.refreshPart())));
    tools.push(toolButton('帮助', () => openHelp()));
    return h(
      'header',
      { class: 'cbt-top' },
      h('div', { class: 'cbt-id' }, h('span', { class: 'brand' }, `${this.paper.year} 英语（一）`)),
      this.timerEl,
      h('div', { class: 'cbt-tools' }, ...tools.filter(Boolean))
    );
  }
  /** 窄屏上的「原文 / 题目」切换条（宽屏也显示，但只是两块标签）。 */
  buildPaneTabs() {
    const tab = (pane, label, on) =>
      h('button', { type: 'button', class: on ? 'tab on' : 'tab', dataset: { pane }, onclick: (e) => this.mobilePane(pane, e) }, label);
    return h('div', { class: 'cbt-tabs' }, tab('left', '原文 Passage', true), tab('right', '题目 Questions', false));
  }

  /** 双栏主体：左原文 | 分隔条 | 右题目。 */
  buildPanes() {
    this.left = h('section', { class: 'pane pane-left', 'aria-label': '原文' });
    this.divider = h('div', { class: 'divider', role: 'separator', 'aria-orientation': 'vertical', title: '拖动调整宽度' }, h('span', { class: 'grip' }));
    this.right = h('section', { class: 'pane pane-right', 'aria-label': '题目' });
    this.main = h('main', { class: 'cbt-main', dataset: { mobile: 'left' } }, this.left, this.divider, this.right);
    return this.main;
  }

  /** 页面级钩子：注册与注销共用这一张表，destroy 时照着拆。 */
  pageBindings() {
    return [
      [document, 'keydown', this._onKey],
      [document, 'keyup', this._onKeyUp],
      [window, 'kyen:wordmarks', this._onWordMarks],
      [window, 'blur', this._onBlur],
      [window, 'beforeunload', this._onUnload],
      [document, 'visibilitychange', this._onVis],
      [window, 'pagehide', this._onPageHide],
      [window, 'pageshow', this._onPageShow],
    ];
  }

  /** 页面级的键盘 / 可见性 / 卸载钩子。 */
  bindPageEvents() {
    this._onWordMarks = () => {
      this.paintWordMarks();
      this.syncHiddenBtn();
    };
    this._onKey = (e) => this.onKey(e);
    this._onKeyUp = (e) => this.onKeyUp(e);
    this._heldKeys = new Set(); // 按住的方向键：← 按住 + 回车 = 上一题
    this._onBlur = () => this._heldKeys.clear();
    this._onUnload = () => {
      this.stopTimer(true);
      this.flushSave();
    };
    // 切到后台：把已用的时间落盘（回来还能接着计时）
    this._onVis = () => {
      this.syncReadingTimer();
      if (document.visibilityState !== 'hidden') return;
      this.a.elapsed = this.elapsedNow();
      this.flushSave();
    };
    this._onPageHide = () => {
      this.stopTimer(true);
      this.flushSave();
    };
    // 从往返缓存里恢复：还该计时就接着跑，否则只同步阅读计时
    this._onPageShow = (e) => {
      const resume = e.persisted && !this.destroyed && !this.finished && !this.root.classList.contains('paused');
      if (resume) this.startTimer();
      else this.syncReadingTimer();
    };
    for (const [target, type, fn] of this.pageBindings()) target.addEventListener(type, fn);
  }

  /** 进来先落到哪一题：URL 指定 → 上次回顾位置 → 上次作答位置 → 卷首。 */
  initEntry() {
    let startQ = Number(this.query.q);
    if (!startQ) startQ = this.finished ? this.reviewPos?.q : this.a.current?.q;
    // 已交卷但没回顾记录：从第一题开始，不要沿用答题时的最后一题
    if (!this.qMap.has(startQ)) startQ = this.qOrder[0];

    // 从错题本点重做进来：1 / one = 单题、wrong = 本篇错题、part = 整篇、paper = 全卷
    const mode = String(this.query.redo || '');
    if (mode === 'paper') {
      // 全卷重做从第一卷的第一题开始，前面的大题不会被跳过
      this.wholeRedo = { done: {} };
      startQ = this.qOrder[0];
    } else if (mode) {
      const info = this.qMap.get(startQ);
      if (info && this.canPartRedo(startQ)) {
        const one = mode === '1' || mode === 'one';
        const nums = one ? [startQ] : mode === 'wrong' ? this.wrongNums(info.part) : info.part.qNums.slice();
        if (nums.length) {
          this.batchRedo = { part: info.part.id, nums, scope: one ? 'one' : mode, picks: {}, texts: {}, done: false, ok: 0, total: nums.length };
        }
      }
    }

    this.goto(startQ, { land: true });
    if (this.finished) this.renderTimer();
    else this.startTimer();
  }

  mobilePane(which, e) {
    const { main } = this;
    main.dataset.mobile = which;
    $$('.cbt-tabs .tab', this.root).forEach((tab) => tab.classList.toggle('on', tab.dataset.pane === which));
    e?.currentTarget?.blur();
  }

  /** 左右分栏的拖动与双击复位；比例记在本机。 */
  initDivider() {
    const KEY = 'kyen1:split';
    const readPct = () => {
      try {
        return Number(localStorage.getItem(KEY)) || 50;
      } catch {
        return 50;
      }
    };
    let pct = readPct();
    const apply = (value) => {
      pct = Math.min(75, Math.max(25, value));
      this.main.style.setProperty('--split', pct + '%');
    };
    apply(pct);
    this.divider.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.divider.setPointerCapture(e.pointerId);
      this.main.classList.add('dragging');
      const box = this.main.getBoundingClientRect();
      const onMove = (ev) => apply(((ev.clientX - box.left) / box.width) * 100);
      const onUp = () => {
        this.main.classList.remove('dragging');
        this.divider.removeEventListener('pointermove', onMove);
        this.divider.removeEventListener('pointerup', onUp);
        try {
          localStorage.setItem(KEY, String(pct));
        } catch {
          // 存不进去也不影响这一次拖动
        }
      };
      this.divider.addEventListener('pointermove', onMove);
      this.divider.addEventListener('pointerup', onUp);
    });
    this.divider.addEventListener('dblclick', () => apply(50));
  }

  // ------------------------------------------------------------ 计时
  /** 已经过去的秒数：计时器在跑就现算，没在跑就用上次落盘的值。 */
  elapsedNow() {
    const saved = this.a.elapsed || 0;
    if (this.timerId == null) return saved;
    return this.baseElapsed + (performance.now() - this.tickStart) / 1000;
  }

  startTimer() {
    if (this.timerId != null) return;
    this.baseElapsed = this.a.elapsed || 0;
    this.tickStart = performance.now();
    this.lastPersist = 0; // 计时起点：第一跳就把用时写进记录
    this.timerId = setInterval(() => this.tick(), TICK_MS);
    this.syncReadingTimer();
    this.tick();
  }

  stopTimer(persist) {
    this.tracker.activate(null);
    if (this.timerId == null) return;
    const spent = this.elapsedNow();
    clearInterval(this.timerId);
    this.timerId = null;
    if (persist) this.a.elapsed = spent;
  }

  tick() {
    const spent = this.elapsedNow();
    // 每 5 秒往记录里落一次，刷新后能接着走
    if (spent - this.lastPersist > 5) {
      this.a.elapsed = spent;
      this.lastPersist = spent;
      this.save();
    }
    this.renderTimer(spent);
    this.renderReadingTime();
    if (!this.a.timeLimit) return;
    const left = this.a.timeLimit - spent;
    // 10 分钟、5 分钟各提醒一次（总时长本来就不够的就不提醒）
    for (const mark of [10, 5]) {
      if (left > mark * 60 || left <= 0 || this.warned.has(mark) || this.a.timeLimit <= mark * 60) continue;
      this.warned.add(mark);
      toast(`还剩 ${mark} 分钟`, 'warn', 5000);
    }
    if (left <= 0) this.timeUp();
  }

  /** 计时器那一块：倒计时写「剩余」，正计时写「已用」，快没时间了加警告色。 */
  renderTimer(spent = this.elapsedNow()) {
    const el = this.timerEl;
    if (!el) return;
    const show = settings.get().showTimer;
    const parts = ['cbt-timer'];
    let label;
    if (this.finished) {
      label = `用时 ${fmtClock(this.a.elapsed || 0)}`;
    } else if (this.a.timeLimit) {
      const left = Math.max(0, this.a.timeLimit - spent);
      label = left >= 600 ? `剩余 ${Math.ceil(left / 60)} 分钟` : `剩余 ${fmtClock(left)}`;
      if (left < 600) parts.push('warn');
      if (left < 300) parts.push('danger');
    } else {
      label = `已用 ${fmtClock(spent)}`;
    }
    el.className = parts.join(' ') + (show ? '' : ' hidden-time');
    el.textContent = show ? `⏱ ${label}` : '⏱ 显示计时';
  }

  toggleTimer() {
    settings.set({ showTimer: !settings.get().showTimer });
    this.renderTimer();
  }

  async pause() {
    this.stopTimer(true);
    this.save(true);
    this.root.classList.add('paused');
    await modal({
      title: '已暂停',
      body: '<p>计时已暂停，题目内容已隐藏。</p>',
      buttons: [{ label: '继续作答', value: true, primary: true }],
      dismissible: false,
    });
    this.root.classList.remove('paused');
    if (!this.destroyed && !this.finished) this.startTimer();
  }

  async timeUp() {
    this.stopTimer(false);
    this.a.elapsed = this.a.timeLimit;
    for (const part of this.parts) {
      if (!this.isLocked(part.id)) this.doSubmit(part.id, true);
    }
    this.finish();
    await modal({
      title: '考试时间到',
      body: '<p>时间已用完，系统已自动提交全部大题。</p>',
      buttons: [{ label: '查看成绩报告', value: true, primary: true }],
      dismissible: false,
    });
    location.hash = `#/result/${this.a.id}`;
  }
  // ------------------------------------------------------------ 换题
  currentPart() {
    return this.parts.find((part) => part.id === this.atPart);
  }

  goto(n, { land = true } = {}) {
    const info = this.qMap.get(n);
    if (!info) return;
    // 点到了这次重做范围以外的题：重做态收掉，提示条不该跟着别的题跑
    let redoCleared = false;
    if (this.batchRedo && !(this.batchRedo.nums || []).includes(n)) {
      redoCleared = true;
      this.batchRedo = null;
    }
    // 整篇重做只在这一篇里有效，换到别的大题就收掉
    if (this.batchRedo && this.batchRedo.part !== info.part.id) this.batchRedo = null;
    const partChanged = info.part.id !== this.atPart;
    this.atQ = n;
    if (!this.finished) {
      // 记住停在哪一题。已交卷之后的回顾是只读浏览，不该改写存档。
      this.a.current = { part: info.part.id, q: n };
      this.save();
    }
    if (this.isLocked(info.part.id)) {
      // 回顾（已提交的部分）另记一个位置：下次从成绩报告进来直接回到这一题
      this.reviewPos = { part: info.part.id, q: n };
      storeReviewPos(this.a.id, this.reviewPos);
    }
    if (partChanged) {
      this.atPart = info.part.id;
      this.syncReadingTimer();
      this.renderPart();
      this.renderNav();
      this.flashPanes();
    } else if (redoCleared) {
      // 刚把那一题的重做态收掉，整栏重画一次
      this.refreshPart();
    } else {
      // 同一大题里换题：只挪标记，不重建底部导航（重建会让蓝点硬跳，还丢悬停与按压态）
      this.syncNavCurrent();
    }
    this.markCurrent(land);
  }

  /** 只更新底部导航里「当前题」这一个状态。 */
  syncNavCurrent() {
    $$('.nq.current', this.nav).forEach((btn) => btn.classList.remove('current'));
    const btn = $(`.nq[data-q="${this.atQ}"]`, this.nav);
    if (btn) this.styleNavButton(btn, this.atQ);
    this.syncMarkButtons();
  }

  /** 换大题时让新内容轻轻淡入，别整块硬切。 */
  flashPanes() {
    for (const pane of [this.left, this.right]) {
      pane.classList.remove('pane-in');
      void pane.offsetWidth; // 强制回流，动画才会重新开始
      pane.classList.add('pane-in');
      clearTimeout(pane._paneIn);
      pane._paneIn = setTimeout(() => pane.classList.remove('pane-in'), 220);
    }
  }

  /** 换题用的题号列表：正常是整卷顺序，从错题本进来就只留错题。 */
  navList() {
    // 单题重做只剩这一题；单篇重做只在这几道之间走
    if (this.batchRedo && !this.wholeRedo) return this.batchRedo.nums.slice();
    if (this.fromWrong) {
      const given = this.wrongPicked.filter((n) => this.qMap.has(n));
      if (given.length) return given;
      const derived = this.qOrder.filter((n) => {
        const info = this.qMap.get(n);
        return this.isLocked(info.part.id) && OBJECTIVE.has(info.part.section.type) && this.a.answers[n] !== info.q.answer;
      });
      if (derived.length) return derived;
    }
    return this.qOrder;
  }

  /** 列表里的上一题 / 下一题；当前题不在列表里时按题号找最近的一题。 */
  navNeighbor(delta) {
    const list = this.navList();
    let at = list.indexOf(this.atQ);
    if (at >= 0) return list[at + delta] ?? null;
    if (delta > 0) {
      const found = list.findIndex((n) => n > this.atQ);
      return found < 0 ? null : list[found];
    }
    for (let k = list.length - 1; k >= 0; k--) {
      if (list[k] < this.atQ) return list[k];
    }
    return null;
  }

  step(delta) {
    const n = this.navNeighbor(delta);
    if (n != null) this.goto(n);
  }

  // ------------------------------------------------------------ 错题本：回顾
  /** 右下角箭头旁边那一排：只有「回顾」这一颗（掌握统一在错题本年份页点）。 */
  markBar() {
    if (!this.fromWrong || this.redoEntry) return null;
    this.markEl = h('div', { class: 'nav-mark' });
    this.syncMarkButtons();
    return this.markEl;
  }

  syncMarkButtons() {
    if (!this.markEl) return;
    const n = this.atQ;
    if (!this.qMap.has(n)) return;
    const mk = mistakes.get(this.paper.id, n);
    const reviews = mk?.reviews?.length || 0;
    const last = reviews ? mk.reviews[reviews - 1] : 0;
    const justNow = last && Date.now() - last < 8000; // 刚点过：再点就是撤销
    const makeBtn = (cls, ico, text, title, onclick) =>
      h('button', { class: `mark-btn ${cls}`, type: 'button', title, onclick }, h('span', { class: 'mb-ico' }, ico), h('span', { class: 'mb-text' }, text));
    // 刚记过：按钮变「撤销」，点它就是退回上一次（标签与动作始终对得上）
    this.markEl.innerHTML = '';
    this.markEl.append(
      makeBtn(
        reviews ? 'on' : '',
        justNow ? '↺' : '✓',
        justNow ? '撤销' : reviews ? `回顾 ${reviews}` : '回顾',
        justNow ? '刚记下一次回顾，点这里撤销' : reviews ? `已回顾 ${reviews} 次，点一下再记一次` : '标一下「这题我回顾过了」，次数会记进错题本',
        () => this.markReview(n, justNow)
      )
    );
  }

  markReview(n, undoable) {
    const now = Date.now();
    if (now - this.lastMarkAt < 400) return; // 手抖连点
    this.lastMarkAt = now;
    if (undoable) {
      const res = mistakes.undoReview(this.paper.id, n);
      toast(`已撤销刚才那次回顾（现在 ${res.count} 次）`, 'info', 2400);
    } else {
      const res = mistakes.review(this.paper.id, n);
      toast(`记下第 ${res.count} 次回顾 ✓`, 'ok', 2400);
    }
    this.syncMarkButtons();
  }

  /** 把「当前题」标出来：题目卡片、左栏的空位 / 空格；需要时再滚到位。 */
  markCurrent(land) {
    $$('.q.current, .blank.current, .slot.current', this.root).forEach((el) => el.classList.remove('current'));
    const card = $(`.q[data-q="${this.atQ}"]`, this.right);
    card?.classList.add('current');
    const inLeft = $$(`.blank[data-q="${this.atQ}"], .slot[data-q="${this.atQ}"]`, this.left);
    inLeft.forEach((el) => el.classList.add('current'));
    if (!land) return;
    // 回顾：把这一题贴到右栏顶部；做题：页面不动，只有完全看不见时才轻轻带进来
    if (this.isLocked(this.atPart)) this.alignTop(card);
    else this.revealQ(card);
    inLeft[0]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /** 做题时的滚动原则：只有目标题完全不在视野里，才把它带进来。 */
  revealQ(el) {
    const pane = this.right;
    if (!pane || !el) return;
    const outer = pane.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    if (inner.bottom > outer.top + 8 && inner.top < outer.bottom - 8) return; // 已经看得到，不动
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /**
   * 把右栏的某一题滚到紧贴右栏顶部：换题时不留上一题的下半截。
   * 第一题保持自然位置（新题型的选项区在它上面）。
   * 近距离缓动滑过去（慢起慢停，连点会从当前位置改道），跨屏以外直接到位。
   * 排版 / 字体晚一拍才定高时再纠几次，落点始终精确贴顶。
   */
  alignTop(el) {
    const pane = this.right;
    if (!pane || !el) return;
    if (this._alignRaf) cancelAnimationFrame(this._alignRaf);
    this._alignRaf = 0;
    const tag = String(el.dataset.q ?? '');
    if (!el.previousElementSibling) {
      pane.scrollTo({ top: 0, behavior: 'instant' });
      this._alignSet = 0;
      return;
    }
    // 题卡相对栏顶还差多少（当前视口下的差值）
    const gapNow = () => el.getBoundingClientRect().top - pane.getBoundingClientRect().top - (pane.clientTop || 0);
    // 目标位置用「内容坐标」表达：滚动时这个值不变，重算不会越跑越偏
    const goalOf = () => {
      const want = pane.scrollTop + gapNow();
      // 卷末几题下面没有内容了，先补一段空白，否则永远贴不到顶
      if (want > pane.scrollHeight - pane.clientHeight) {
        const pad = parseFloat(getComputedStyle(pane).paddingBottom) || 0;
        pane.style.paddingBottom = `${Math.ceil(pad + want - (pane.scrollHeight - pane.clientHeight)) + 8}px`;
      }
      return Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, want));
    };
    const put = (top) => {
      pane.scrollTo({ top, behavior: 'instant' });
      this._alignSet = pane.scrollTop;
    };
    const from = pane.scrollTop;
    const dist = goalOf() - from;
    if (Math.abs(dist) <= 1) {
      this._alignSet = from; // 已经贴顶
      return;
    }
    // 太远直接到位；页面不可见时不动画（rAF 会被挂起，直接落位更可靠）
    if (Math.abs(dist) > pane.clientHeight * 1.2 || document.visibilityState !== 'visible') {
      put(goalOf());
    } else {
      // 时长随距离轻微变化：近处轻快一点，远处多给一点时间
      const dur = Math.round(Math.min(340, Math.max(210, 150 + Math.abs(dist) * 0.18)));
      const t0 = performance.now();
      let last = from;
      const frame = (now) => {
        if (!el.isConnected || String(this.atQ) !== tag) {
          this._alignRaf = 0;
          return; // 已经切到别的题
        }
        if (Math.abs(pane.scrollTop - last) > 4) {
          this._alignRaf = 0;
          return; // 用户自己滚了，不抢
        }
        const p = Math.min(1, (now - t0) / dur);
        const goal = goalOf();
        pane.scrollTo({ top: p >= 1 ? goal : from + (goal - from) * (1 - Math.pow(1 - p, 2.4)), behavior: 'instant' });
        last = pane.scrollTop;
        this._alignSet = last;
        this._alignRaf = p < 1 ? requestAnimationFrame(frame) : 0;
      };
      this._alignRaf = requestAnimationFrame(frame);
    }
    // 兜底纠偏：动画帧被掐掉、或排版晚一拍把位置顶偏，都在这几个时间点补一次
    for (const delay of [0, 90, 220, 460]) {
      setTimeout(() => {
        if (!el.isConnected || String(this.atQ) !== tag || this._alignRaf) return;
        if (Math.abs(pane.scrollTop - this._alignSet) > 4) return; // 用户自己滚了
        if (Math.abs(gapNow()) < 1) return;
        put(goalOf());
      }, delay);
    }
  }

  // ------------------------------------------------------------ 键盘
  onKey(e) {
    if (document.querySelector('.modal-wrap')) return;
    const t = e.target;
    // 焦点落在选项上时仍要能用回车换题，所以单选按钮不受「输入框不拦键盘」的限制
    const radio = t instanceof HTMLInputElement && t.type === 'radio';
    if (t.closest?.('textarea, select, [contenteditable]')) return;
    if (!radio && t.closest?.('input')) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.shiftKey && e.key.startsWith('Arrow')) return;

    // 方向键：能改选项的题（做题中的完形 / 阅读）只在本题的四个选项之间挪，永远不换题；
    // 回顾里题已锁定、改不动选项，← → ↑ ↓ 就换成上一题 / 下一题。
    if (e.key.startsWith('Arrow')) {
      if (!this.canArrow() && this.isReviewMode()) {
        this._heldKeys.add(e.key);
        e.preventDefault();
        if (e.repeat) return;
        const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        const n = this.navNeighbor(dir);
        if (n == null) return;
        this.goto(n);
        this._arrowNavAt = Date.now(); // 这个方向键自己已经翻过一题了
        this._arrowNavDir = dir;
        this._arrowNavKey = e.key;
        this.focusCurrentOption();
        return;
      }
      this._heldKeys.add(e.key);
      if (!this.canArrow()) return;
      const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
      e.preventDefault();
      if (e.repeat) return; // 按住不放只挪一格
      const prev = this.a.answers[this.atQ] ?? null;
      this.arrowMove(dir);
      this._arrowPress = { key: e.key, q: this.atQ, prev };
      return;
    }

    if (e.key === 'Enter') {
      // 回车 = 下一题；本大题最后一题就进下一大题，全卷最后一题原地不动。
      // 按住 ← 再回车 = 上一题；回顾里按住 ↑ 再回车也是上一题。
      if (e.repeat) return;
      // 按钮、折叠标题、新题型选项条与空位，回车是它们自己的操作，不抢；
      // 但回顾 / 解析里焦点常停在被点过的「解析」标题（summary）上，那种情况回车照样翻题。
      const reviewLike = this.isReviewMode();
      const blocked = t.closest?.(reviewLike ? 'button, a, .chip, .slot, .opt-letter' : 'button, a, summary, .chip, .slot, .opt-letter');
      if (!radio && blocked) return;
      const heldPrev = this._heldKeys.has('ArrowLeft') || (this.isReviewMode() && this._heldKeys.has('ArrowUp'));
      // 方向键刚自己退过一题（还按着、或刚松开不到 1.5 秒）：回车别再动，
      // 否则「先按左键再回车」会变成又前进一题
      const justBack = this._arrowNavDir === -1 && this._arrowNavAt && Date.now() - this._arrowNavAt < 1500;
      if (heldPrev || justBack) {
        e.preventDefault();
        if (justBack || (this._arrowNavKey && this._heldKeys.has(this._arrowNavKey))) return;
        const prev = this.navNeighbor(-1);
        if (prev == null) return;
        this.undoArrowMove(this._heldKeys.has('ArrowLeft') ? 'ArrowLeft' : 'ArrowUp');
        this.goto(prev);
        this.focusCurrentOption();
        return;
      }
      const next = this.navNeighbor(1);
      if (next == null) return;
      e.preventDefault();
      this.step(1);
      this.focusCurrentOption();
      return;
    }

    // 数字 1/2/3/4 对应 A/B/C/D，和字母键一样只用于完形、阅读
    if (/^[1-4]$/.test(e.key) || /^[a-dA-D]$/.test(e.key)) {
      const info = this.qMap.get(this.atQ);
      if (!info) return;
      const type = info.part.section.type;
      if (!(type === 'cloze' || type === 'reading') || this.isLocked(info.part.id)) return;
      const letters = Object.keys(info.q.options || {});
      const letter = /^[1-4]$/.test(e.key) ? letters[Number(e.key) - 1] : e.key.toUpperCase();
      if (!letter || !letters.includes(letter)) return;
      this.pickOption(letter);
      // 作答后停在原题，不自动跳下一题
    }
  }

  /** 在当前题上选一个选项（数字键、字母键、方向键共用），不改题也不滚动。 */
  pickOption(letter, { focus = false } = {}) {
    const info = this.qMap.get(this.atQ);
    if (!info) return;
    const n = this.atQ;
    this.setAnswer(n, letter, 'keyboard');
    const group = $(`.q[data-q="${n}"] .opts`, this.right);
    if (group) {
      $$('.opt', group).forEach((opt) => opt.classList.toggle('chosen', opt.dataset.k === letter));
      const input = $(`input[value="${letter}"]`, group);
      if (input) input.checked = true;
    }
    this.onObjectiveAnswered(info.q);
    if (focus) this.focusOption(n, letter);
  }

  focusOption(n, letter) {
    $(`.q[data-q="${n}"] .opts input[value="${letter}"]`, this.right)?.focus({ preventScroll: true });
  }

  /** 方向键：只在本题几个选项里前后挪，到头就停住，不环绕、不换题。 */
  arrowMove(dir) {
    const info = this.qMap.get(this.atQ);
    if (!info) return false;
    if (!this.isChoicePart(info.part) || this.isLocked(info.part.id)) return false;
    const letters = Object.keys(info.q.options || {});
    if (!letters.length) return false;
    const at = letters.indexOf(this.a.answers[this.atQ]);
    const next = at < 0 ? 0 : Math.min(letters.length - 1, Math.max(0, at + dir));
    if (at >= 0 && next === at) {
      this.focusOption(this.atQ, letters[at]); // 已经在头 / 尾，只把焦点放上去，不动答案
      return true;
    }
    this.pickOption(letters[next], { focus: true });
    return true;
  }

  /** 完形 / 阅读这种「几个选项里挑一个」的大题。 */
  isChoicePart(part) {
    const type = part?.section?.type;
    return type === 'cloze' || type === 'reading';
  }

  /** 当前题是不是「能用方向键挪选项」的题（完形 / 阅读、本部分未提交）。 */
  canArrow() {
    const info = this.qMap.get(this.atQ);
    if (!info) return false;
    return this.isChoicePart(info.part) && !this.isLocked(info.part.id) && Object.keys(info.q.options || {}).length > 0;
  }

  /** 把焦点放到当前题的选项上（有答案就那个，没答就第一个）；没有选项就松开焦点。 */
  focusCurrentOption() {
    const info = this.qMap.get(this.atQ);
    const letters = this.isChoicePart(info?.part) ? Object.keys(info.q.options || {}) : [];
    if (letters.length) this.focusOption(this.atQ, this.a.answers[this.atQ] || letters[0]);
    else document.activeElement?.blur?.();
  }

  /** ← 按住 + 回车上翻时，把刚才挪动的那一格还原，免得回上一题顺手改了答案。 */
  undoArrowMove(key) {
    const press = this._arrowPress;
    this._arrowPress = null;
    if (!press || press.key !== key || press.q !== this.atQ) return;
    const n = this.atQ;
    if ((this.a.answers[n] ?? null) === press.prev) return;
    this.setAnswer(n, press.prev, 'keyboard');
    const group = $(`.q[data-q="${n}"] .opts`, this.right);
    if (group) {
      $$('.opt', group).forEach((opt) => opt.classList.toggle('chosen', opt.dataset.k === press.prev));
      $$('input', group).forEach((input) => {
        input.checked = input.value === press.prev;
      });
    }
    const info = this.qMap.get(n);
    if (info) this.onObjectiveAnswered(info.q);
  }

  onKeyUp(e) {
    if (!e.key.startsWith('Arrow')) return;
    this._heldKeys.delete(e.key);
    if (this._arrowNavKey === e.key) this._arrowNavKey = null;
  }
  // ------------------------------------------------------------ 作答
  setAnswer(n, val, method = 'click', details = {}) {
    const info = this.qMap.get(n);
    if (!info || this.isLocked(info.part.id)) return;
    const was = this.a.answers[n] ?? null;
    const clearing = val == null || val === '';
    const now = clearing ? null : val;
    if (clearing) delete this.a.answers[n];
    else this.a.answers[n] = val;
    // 只有客观题、且确实变了才记一笔
    if (OBJECTIVE.has(info.part.section.type) && was !== now) {
      this.recordActivity('answer_change', { partId: info.part.id, question: n, previous: was, value: now, method, ...details });
    }
    this.save();
    this.touchNav(n);
  }

  /** 某题的导航状态 + 每个大题的作答计数一起刷新。 */
  touchNav(n) {
    const btn = $(`.nq[data-q="${n}"]`, this.nav);
    if (btn) this.styleNavButton(btn, n);
    for (const part of this.parts) {
      const el = $(`[data-count="${part.id}"]`, this.nav);
      if (!el) continue;
      const answered = part.qNums.filter((x) => isAnswered(this.a.answers[x])).length;
      el.textContent = `${answered}/${part.qNums.length}`;
    }
  }

  /** 建一张题卡：接上「点一下就是这题」「拿焦点就是这题」这套通用行为。 */
  questionCard(q, ...children) {
    const tail = children[children.length - 1];
    const opts = tail && typeof tail === 'object' && !tail.nodeType ? children.pop() : {};
    const card = h('div', { class: classNames('q', opts.compact && 'q-compact', opts.writing && 'q-writing'), dataset: { q: q.n }, id: `q-${q.n}` }, ...children);
    card.addEventListener('focusin', () => {
      if (this.atQ !== q.n) this.goto(q.n, { land: false });
    });
    this.focusQuestionClick(card, q.n);
    return card;
  }

  /** 左栏那个 .passage 容器（带 data-hl，供高亮 / 划词定位用）。 */
  passagePane(group) {
    return h('div', { class: 'passage', dataset: { hl: `p:${group.id}` } });
  }

  /** 点题卡空白处（不是它自己的输入框 / 按钮）就把这题设为当前题。 */
  focusQuestionClick(el, n) {
    el.addEventListener('click', (e) => {
      if (this.atQ === n) return;
      if (e.target.closest?.('a, button, input, textarea, select, label, .slot, .blank')) return;
      // 点左栏的条目（观点匹配的整段、段落卡）时，右栏要滚到这一题贴顶；点右栏自己则原地不动
      this.goto(n, { scroll: !!el.closest('.pane-left') });
    });
  }

  isExcluded(partId, letter) {
    return !!this.a.excluded?.[partId]?.[letter];
  }

  /** 新题型：切换某个选项的「排除」（划掉）状态。 */
  toggleExcluded(partId, letter) {
    const part = this.parts.find((p) => p.id === partId);
    if (!part || this.isLocked(partId)) return;
    if (part.group.questions.some((q) => this.a.answers[q.n] === letter)) {
      toast(`选项 ${letter} 正在作答中使用，先清除该答案再排除`, 'warn', 2500);
      return;
    }
    const map = { ...(this.a.excluded[partId] || {}) };
    if (map[letter]) delete map[letter];
    else map[letter] = true;
    if (Object.keys(map).length) this.a.excluded[partId] = map;
    else delete this.a.excluded[partId];
    if (this.heldLetter === letter) this.heldLetter = null;
    this.recordActivity('option_exclude', { partId, value: letter, excluded: !!this.a.excluded[partId]?.[letter] });
    this.save();
    this.refreshPartB();
  }

  /** 新题型的字母一个选项只能用一次：放到这一空，别处同字母要清掉。 */
  placeLetter(n, letter, method = 'click') {
    const info = this.qMap.get(n);
    if (!info) return;
    // 成批重做：字母放进这一份临时答案里，不动原来的练习记录
    const pr = this.partRedoFor(info.part.id);
    if (pr && !pr.done && pr.nums.includes(n)) {
      if (letter) {
        for (const q of info.part.group.questions) {
          if (q.n !== n && pr.picks[q.n] === letter) delete pr.picks[q.n];
        }
        pr.picks[n] = letter;
      } else {
        delete pr.picks[n];
      }
      this.heldLetter = null;
      this.refreshPartB();
      this.goto(n, { land: false });
      return;
    }
    if (this.isLocked(info.part.id)) return;
    if (letter && this.isExcluded(info.part.id, letter)) {
      toast(`选项 ${letter} 已被排除，点「恢复」后再使用`, 'warn', 2500);
      return;
    }
    if (letter) {
      for (const q of info.part.group.questions) {
        if (q.n !== n && this.a.answers[q.n] === letter) {
          this.setAnswer(q.n, null, 'auto_clear', { movedTo: n, triggerMethod: method });
        }
      }
    }
    this.setAnswer(n, letter, method);
    this.heldLetter = null;
    this.refreshPartB();
    this.goto(n, { land: false });
  }

  // ------------------------------------------------------------ 大题信息条 + 底部导航
  renderPartBar() {
    const p = this.currentPart();
    const sec = p.section;
    const nums = p.qNums;
    const range = rangeText(nums);
    const verb = {
      cloze: '阅读短文，为每个空选择最佳答案',
      reading: '阅读短文，回答',
      partB: `完成${SUBTYPE_CN[sec.subtype] || '新题型'}`,
      translation: '将划线部分译成中文',
      writing: '按要求完成写作',
    }[sec.type];
    const unit = this.unitName(p);
    const g = gradePart(this.paper, this.a, p.id);
    let action = null;
    if (this.isLocked(p.id)) {
      // 已提交：回顾里连分数一起报，做题态只报「已提交」
      let detail = '';
      if (this.reviewVisible(p.id)) {
        detail = ` · ${g.objective ? `得分 ${fmtScore(g.score)}/${fmtScore(g.max)}` : g.pending ? '待自评' : `自评 ${fmtScore(g.score)}/${fmtScore(g.max)}`}`;
      }
      action = h('span', { class: 'badge-done' }, `${unit} 已提交${detail}`);
    } else if (!this.finished) {
      const submitLabel = isTextPart(p) ? '提交本篇' : '提交本大题';
      action = h('button', { class: 'btn btn-submit-sec', type: 'button', onclick: () => this.submitPart(p.id) }, `${submitLabel} · ${unit}`);
    }
    // 大题名后面挂的「· 新题型子类」
    const subTag = sec.type === 'partB' && SUBTYPE_CN[sec.subtype] ? ` · ${SUBTYPE_CN[sec.subtype]}` : '';
    const nameLine = `${isTextPart(p) ? p.en : sec.cn}${subTag}`;
    // 「阅读短文，回答第 21–25 题。」/「将划线部分译成中文（第 46–50 题）。」
    const desc = `${verb}${sec.type === 'reading' ? `第 ${range} 题` : `（第 ${range} 题）`}。`;
    const directionsBtn = sec.directions
      ? h('button', { class: 'linkish', type: 'button', onclick: () => modal({ title: 'Directions', body: `<p class="directions">${esc(sec.directions)}</p>` }) }, 'Directions')
      : null;
    this.partBar.replaceChildren();
    if (sec.type === 'reading') this.readingTimeEl = h('span', { class: 'reading-time', title: '累计本篇在前台作答的时间；提交后停止。' });
    else this.readingTimeEl = null;
    const text = h(
      'div',
      { class: 'pb-text' },
      h('strong', {}, sec.title.replace(/\s+/g, ' ')),
      h('span', { class: 'pb-cn' }, nameLine),
      h('span', { class: 'pb-desc' }, desc),
      directionsBtn
    );
    this.partBar.append(text, h('div', { class: 'pb-actions' }, this.readingTimeEl, action || ''));
    // 重做那一行放在这里：不跟右栏滚，一直看得见
    const prBar = this.partRedoBar(p);
    if (prBar) this.partBar.append(prBar);
    this.renderReadingTime();
  }

  renderNav() {
    this.nav.replaceChildren();
    // 重做时底部只留这一篇（单题重做就只剩这一题），别的篇 / 别的题不显示
    const solo = this.wholeRedo || !this.batchRedo ? null : { part: this.batchRedo.part, nums: this.batchRedo.nums };
    const shown = solo ? this.parts.filter((part) => part.id === solo.part) : this.parts;
    const strip = h('div', { class: 'nav-parts' });
    for (const part of shown) {
      const active = part.id === this.atPart;
      const answered = part.qNums.filter((n) => isAnswered(this.a.answers[n])).length;
      const wrap = h('div', {
        class: classNames(
          'nav-part',
          active && 'active',
          this.isLocked(part.id) && 'submitted',
          answered && 'has-answered',
          answered && answered === part.qNums.length && 'all-done'
        ),
        dataset: { part: part.id },
      });
      wrap.append(
        h(
          'button',
          { class: 'nav-part-label', type: 'button', onclick: () => this.goto(part.qNums.includes(this.atQ) ? this.atQ : part.qNums[0]) },
          h('span', { class: 'np-name' }, part.nav),
          h('span', { class: 'np-count', dataset: { count: part.id } }, `${answered}/${part.qNums.length}`)
        )
      );
      if (active) {
        const dots = h('div', { class: 'nav-qs' });
        for (const n of solo ? solo.nums : part.qNums) dots.append(this.navButton(n));
        wrap.append(dots);
      }
      strip.append(wrap);
    }
    this.nav.append(strip);
    const marks = this.markBar();
    if (marks) this.nav.append(marks);
    this.nav.append(
      h(
        'div',
        { class: 'nav-arrows' },
        h('button', { class: 'arrow', type: 'button', 'aria-label': '上一题', onclick: () => this.step(-1) }, '◀'),
        h('button', { class: 'arrow', type: 'button', 'aria-label': '下一题', onclick: () => this.step(1) }, '▶')
      )
    );
    if (!this.finished) this.nav.append(h('button', { class: 'btn btn-finish', type: 'button', onclick: () => this.finishAll() }, '交卷'));
    strip.querySelector('.nav-part.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  navButton(n) {
    const btn = h('button', { class: 'nq', type: 'button', dataset: { q: n }, onclick: () => this.goto(n) }, String(n));
    this.styleNavButton(btn, n);
    return btn;
  }

  styleNavButton(btn, n) {
    const info = this.qMap.get(n);
    btn.classList.toggle('answered', isAnswered(this.a.answers[n]));
    btn.classList.toggle('current', n === this.atQ);
    btn.classList.remove('right', 'wrong');
    // 回顾里给客观题标对错（做题时不给，免得泄题）
    if (this.reviewVisible(info.part.id) && OBJECTIVE.has(info.part.section.type)) {
      btn.classList.add(this.a.answers[n] === info.q.answer ? 'right' : 'wrong');
    }
    btn.setAttribute('aria-label', `第 ${n} 题${isAnswered(this.a.answers[n]) ? '，已作答' : '，未作答'}`);
  }

  // ------------------------------------------------------------ 整栏重画
  refreshPart() {
    const leftTop = this.left.scrollTop;
    const rightTop = this.right.scrollTop;
    this.renderPart();
    this.left.scrollTop = leftTop;
    this.right.scrollTop = rightTop;
    this.renderNav();
    // 重画会清掉为「末几题贴顶」补的空白，落点可能被顶掉几十像素，这里重新对齐一次
    this.markCurrent(true);
  }

  renderPart() {
    const part = this.currentPart();
    this.ensurePaperRedo(part);
    this.renderPartBar();
    this.hideLocatePill();
    this.clearPassageFlash();
    this.ai?.close();
    this.left.innerHTML = '';
    this.right.innerHTML = '';
    this.right.style.paddingBottom = ''; // 清掉上一部分为「末几题贴顶」补的空白
    this.left.scrollTop = 0;
    this.right.scrollTop = 0;
    const type = part.section.type;
    const review = this.reviewVisible(part.id);
    this.root.dataset.type = type;
    this.root.classList.toggle('review', review);
    switch (type) {
      case 'cloze':
        this.renderCloze(part, review);
        break;
      case 'reading':
        this.renderReading(part, review);
        break;
      case 'partB':
        this.renderPartB(part, review);
        break;
      case 'translation':
        this.renderTranslation(part, review);
        break;
      case 'writing':
        this.renderWriting(part, review);
        break;
      default:
        break;
    }
    this.hl.applyAll(this.root);
    this.paintWordMarks();
  }

  /** 左栏顶上的「文章大意 / 结构」折叠块。 */
  summaryBox(part) {
    const text = this.expl.summaries?.[part.id];
    if (!text) return null;
    return h('details', { class: 'summary-box hl-ignore' }, h('summary', {}, '文章大意 / 结构'), h('div', { html: richText(text) }));
  }

  /** 题卡底下的「解析」折叠块；解析正文也是一个可勾画的容器（x:<题号>）。 */
  explBox(n, open) {
    const raw = this.expl.questions?.[n];
    const text = typeof raw === 'string' ? raw : raw?.analysis;
    const body = h('div', { dataset: { hl: `x:${n}` }, html: text ? richText(text) : '<p class="muted">本题解析整理中。</p>' });
    if (text) splitExplSections(body);
    return h('details', { class: 'expl', open: open || null }, h('summary', {}, '解析'), body, this.aiFoot(n));
  }
  // ------------------------------------------------------------ 成批重做
  /**
   * 成批重做（大题 / 错题 / 单题重写 / 全卷）共用一份状态：
   * { part, nums: [题号…], scope: 'part'|'wrong'|'one', picks, texts, done, ok, total, paper }
   * 只在这一页有效，不写进练习记录。
   */
  partRedoFor(partId) {
    return this.batchRedo && this.batchRedo.part === partId ? this.batchRedo : null;
  }

  partRedoHere() {
    return this.partRedoFor(this.atPart);
  }

  /** 这一篇里做错或没作答的题号。 */
  wrongNums(part) {
    return part.group.questions.filter((q) => this.a.answers?.[q.n] !== q.answer).map((q) => q.n);
  }

  canPartRedo(n) {
    const info = this.qMap.get(n);
    if (!info || !this.isLocked(info.part.id)) return false;
    return this.reviewVisible(info.part.id);
  }

  startPartRedo(n, scope = 'part') {
    const info = this.qMap.get(n);
    if (!info || !this.canPartRedo(n)) return;
    const nums = scope === 'wrong' ? this.wrongNums(info.part) : scope === 'one' ? [n] : info.part.qNums.slice();
    if (!nums.length) {
      toast('这一篇没有错的题', 'info', 2200);
      return;
    }
    this.heldLetter = null;
    this.wholeRedo = null;
    this.batchRedo = { part: info.part.id, nums, scope, picks: {}, texts: {}, done: false, ok: 0, total: nums.length };
    this.refreshPart();
    this.goto(n, { land: true });
  }

  /** 退出重做：回「这一年」的错题清单（错题本第二页），不跳回年份卡片那一页。 */
  exitRedo() {
    this.batchRedo = null;
    this.wholeRedo = null;
    location.hash = this.wrongBackTarget();
  }

  /** 从错题本进来时该退回哪一页：#/wrong/<年份>，拿不到年份才退回错题本首页。 */
  wrongBackTarget() {
    const year = this.query?.year || this.paper?.id || '';
    return year ? `#/wrong/${year}` : '#/wrong';
  }

  /** 全卷重做：从第一大题开始，每进一个大题就自动整篇重做。 */
  startPaperRedo(n) {
    this.heldLetter = null;
    this.batchRedo = null;
    this.wholeRedo = { done: {} };
    this.refreshPart();
    this.goto(n, { land: true });
  }

  /** 全卷重做时，没做过的大题一进来就是整篇重做态。 */
  ensurePaperRedo(part) {
    if (!this.wholeRedo || this.wholeRedo.done[part.id]) return;
    if (this.partRedoFor(part.id)) return;
    this.batchRedo = { part: part.id, nums: part.qNums.slice(), scope: 'part', picks: {}, texts: {}, done: false, ok: 0, total: part.qNums.length, paper: true };
  }

  /** 这一趟要「重写」而不是「重选」的大题。 */
  isWritePart(part) {
    return part.section.type === 'translation' || part.section.type === 'writing';
  }

  finishPartRedo() {
    const pr = this.partRedoHere();
    if (!pr) return;
    const part = this.currentPart();
    const qs = part.group.questions.filter((q) => pr.nums.includes(q.n));
    if (this.isWritePart(part)) {
      const filled = qs.filter((q) => String(pr.texts[q.n] || '').trim());
      if (!filled.length) {
        toast('先写一点东西，再点完成', 'info', 2200);
        return;
      }
      // 只给真写了的那几道记一次，空着的算没做
      for (const q of filled) mistakes.redo(this.paper.id, q.n, { pick: 'written', written: true });
      pr.done = true;
      pr.ok = filled.length;
    } else {
      const miss = qs.filter((q) => !pr.picks[q.n]);
      if (miss.length) {
        toast(`还有 ${miss.length} 题没选`, 'info', 2400);
        return;
      }
      let ok = 0;
      for (const q of qs) {
        const res = mistakes.redo(this.paper.id, q.n, { pick: pr.picks[q.n], answer: q.answer });
        if (res.ok) ok++;
      }
      pr.done = true;
      pr.ok = ok;
    }
    if (this.wholeRedo) this.wholeRedo.done[pr.part] = true;
    this.refreshPart();
    const label = pr.scope === 'wrong' ? '这一篇的错题重做' : pr.scope === 'one' ? '这道题的重做' : '整篇重做';
    toast(this.isWritePart(part) ? `${label}记下了（写了 ${pr.ok} 道）` : `${label}记下了：对 ${pr.ok} / ${pr.total}`, 'ok', 3200);
  }

  /** 全卷重做：跳到下一个还没做的大题。 */
  nextPaperPart() {
    const at = this.parts.findIndex((part) => part.id === this.batchRedo?.part);
    const next = this.parts.slice(at + 1).find((part) => !this.wholeRedo?.done[part.id]) || this.parts.find((part) => !this.wholeRedo?.done[part.id]);
    if (!next) {
      toast('全卷都重做完了 ✓', 'ok', 3000);
      this.wholeRedo = null;
      this.batchRedo = null;
      this.refreshPart();
      return;
    }
    this.goto(next.qNums[0], { land: true });
  }

  /** 重做那一行：说清楚这次重做的是什么范围，外加完成 / 退出 / 下一大题。 */
  partRedoBar(part) {
    const pr = this.partRedoFor(part.id);
    if (!pr) return null;
    const nums = pr.nums;
    const range = rangeText(nums);
    const write = this.isWritePart(part);
    const count = this.wholeRedo ? this.parts.length : 0;
    const idx = this.wholeRedo ? this.parts.findIndex((x) => x.id === part.id) + 1 : 0;
    let text;
    if (pr.done) {
      text = write ? `✓ 这次重做记下了（写了 ${pr.ok} 道）` : `✓ 这次重做记下了：对 ${pr.ok} / ${pr.total}`;
    } else if (pr.scope === 'wrong') {
      text = `重做这一篇的错题：第 ${nums.join('、')} 题（共 ${nums.length} 题）`;
    } else if (pr.scope === 'one') {
      text = `单题重做：第 ${nums[0]} 题`;
    } else {
      text = this.wholeRedo ? `全卷重做 · 第 ${idx}/${count} 个大题：第 ${range} 题全部重来` : `整篇重做：第 ${range} 题全部重来`;
    }
    if (!pr.done) text += write ? '，写完点「完成重做」' : '，做完点「完成重做」';
    const acts = h('div', { class: 'redo-actions' });
    if (!pr.done) acts.append(h('button', { class: 'linkish', type: 'button', onclick: () => this.finishPartRedo() }, '完成重做'));
    if (pr.done && this.wholeRedo) acts.append(h('button', { class: 'linkish', type: 'button', onclick: () => this.nextPaperPart() }, '下一大题'));
    if (pr.done && !this.wholeRedo) acts.append(h('button', { class: 'linkish', type: 'button', onclick: () => this.startPartRedo(this.atQ, pr.scope) }, '再重做一次'));
    acts.append(h('button', { class: 'linkish', type: 'button', onclick: () => this.exitRedo() }, '退出'));
    return h('div', { class: classNames('redo-bar', 'part-redo', pr.done && 'ok') }, h('span', {}, text), acts);
  }

  // ------------------------------------------------------------ AI 助手
  // 只把这一题的材料（文章、题干、选项、答案、已有解析）发出去，个人记录不离开本机。
  /** 题卡底部那两颗按钮：问 AI + 复制提问。AI 没配置时也能用复制那条。 */
  aiFoot(n) {
    return h(
      'div',
      { class: 'ai-foot' },
      h('button', { class: 'ai-foot-btn', type: 'button', onclick: () => this.askQuestion(n) }, '🤖 问 AI'),
      h('button', { class: 'ai-foot-btn', type: 'button', onclick: () => this.copyQuestionPrompt(n) }, '📋 复制提问')
    );
  }

  aiSource(n) {
    const hit = this.qMap?.get(n);
    const part = hit?.part || this.currentPart();
    const q = hit?.q || part?.group?.questions?.find((x) => x.n === n) || null;
    return { part, q };
  }

  aiWhere(part) {
    const year = `${this.paper.year} 年`;
    const name = part?.cn || part?.en || '';
    const sec = part?.section?.cn && part.section.cn !== name ? `（${part.section.cn}）` : '';
    return `${year} · ${name}${sec}`;
  }

  /** 这一题发给 AI 的材料：出处、文章、题干、选项、答案、网站已有解析。 */
  aiTopic(n) {
    const { part, q } = this.aiSource(n);
    if (!q) return null;
    const type = part?.section?.type || '';
    const where = this.aiWhere(part);
    const lines = [`【出处】${where}`, `【题号】第 ${n} 题`];
    const stem = String(q.stem || '').trim();
    if (stem) lines.push(`【题干】${stem}`);
    else if (type === 'cloze') lines.push(`【题干】第 ${n} 空应填入的词`);
    if (q.text) lines.push(`【英文原句】${q.text}`);
    if (q.prompt) lines.push(`【写作题目】${q.prompt}`);
    if (q.options && Object.keys(q.options).length) {
      lines.push(['【选项】', ...Object.entries(q.options).map(([k, v]) => `${k}. ${v}`)].join('\n'));
    }
    const pool = part?.group?.options;
    if (pool && Object.keys(pool).length) {
      lines.push(['【本部分的备选句】', ...Object.entries(pool).map(([k, v]) => `${k}. ${v}`)].join('\n'));
    }
    const passage = (part?.group?.passage || []).join('\n\n').trim();
    if (passage) lines.push(`【文章】\n${passage}`);

    const mine = this.a.answers?.[n];
    if (q.answer) {
      const word = q.options?.[q.answer];
      lines.push(`【正确答案】${q.answer}${word ? ` ${word}` : ''}`);
    }
    if (q.answer) lines.push(`【学生选择】${mine ? `${mine}${q.options?.[mine] ? ` ${q.options[mine]}` : ''}` : '未作答'}`);

    const raw = this.expl.questions?.[n];
    const expl = (typeof raw === 'string' ? raw : raw?.analysis) || '';
    if (expl) lines.push(`【网站已有的解析】\n${expl}`);

    const objective = OBJECTIVE.has(type);
    const wrong = mine && q.answer && mine !== q.answer;
    let presets;
    let copyQuestion;
    if (type === 'writing') {
      presets = [
        { label: '帮我理个提纲', text: '按考研英语一的要求，帮我理一个提纲：每段写什么、用什么例子，并给出每段可用的 2 个句型。' },
        { label: '这道题考什么', text: '这道作文题的得分点和常见扣分点是什么？阅卷老师最看重哪几点？' },
        { label: '给我几个句型', text: '给我 5 个适合这道题的高级句型，每个配一句用在本题里的示范。' },
      ];
      copyQuestion = '帮我理一个提纲，并告诉我这类题的得分点。';
    } else if (type === 'translation') {
      presets = [
        { label: '先讲结构再给译文', text: '先讲这句的主干和修饰关系，再给一个符合考研评分标准的译文，最后指出最容易译错的地方。' },
        { label: '两个版本对比', text: '给两个版本的译文（直译版 / 通顺版），并说明差别和哪个更适合考试。' },
        { label: '逐词难点', text: '把这句里容易译错的词和短语挑出来，逐个讲在句中的意思和译法。' },
      ];
      copyQuestion = '请讲这句的结构，再给一个符合考研评分标准的译文。';
    } else {
      presets = [
        wrong
          ? { label: '我为什么错', text: `我选的是 ${mine}，正确答案是 ${q.answer}。请告诉我我错在哪、当时可能被哪个干扰项骗了，以及下次怎么避免。` }
          : { label: '再讲一遍', text: `请把这道题再讲一遍：正确选项 ${q.answer} 为什么对，其他三项分别错在哪。` },
        { label: '其他项错在哪', text: '逐个说明其他三个选项为什么不对，各自错在哪个词或哪种偷换。' },
        { label: '定位句在哪', text: '这道题的定位句在原文第几段第几句？把英文原句抄出来，并说明它和正确选项是怎么对应的。' },
        { label: '大白话讲一遍', text: '用大白话讲一遍这道题，别用语法术语，就当我是个基础一般的学生。' },
        { label: '这类题的套路', text: '这类题（这种问法）的固定套路是什么？出题人一般怎么设干扰项？下次看到我该怎么下手？' },
      ];
      copyQuestion = wrong
        ? `我选的是 ${mine}，正确答案是 ${q.answer}。请告诉我我错在哪，每个选项为什么对或错。`
        : `请讲一下这道题：正确答案为什么是 ${q.answer || '这个'}，其他三项错在哪。`;
    }

    return {
      key: `q:${this.paper.year}:${n}`,
      title: `${this.paper.year} 年第 ${n} 题`,
      subtitle: where,
      intro: objective ? '这一题的文章、题干、选项、答案和解析都发给 AI 了。点下面的问题，或者自己打字追问。' : '这道题的材料已经发给 AI 了，点下面的问题或者自己打字。',
      system:
        '你是考研英语一（英语一）的辅导老师，学生正在刷真题。要求：用中文讲，先给结论再解释；引用原文时必须用英文原句，并说明在第几段；不要编造原文里没有的句子；不确定就说不确定；一般控制在 500 字以内。',
      context: lines.join('\n\n'),
      presets,
      copyQuestion,
    };
  }

  /** 长难句：选中一句 → 带上所在段落，让 AI 拆。 */
  aiSentenceTopic(info) {
    const text = String(info?.text || '').trim().replace(/\s+/g, ' ');
    if (!text) return null;
    const part = this.currentPart();
    const where = this.aiWhere(part);
    const container = info?.parts?.[0]?.container;
    const para = container ? this.hl?.sentenceFor(info) || text : text;
    const block = container ? String(container.textContent || '').replace(/\s+/g, ' ').trim() : '';
    const lines = [`【出处】${where}`, `【要拆的句子】${text}`];
    if (block && block !== text) lines.push(`【所在段落】${block.slice(0, 1200)}`);
    if (para && para !== text && para !== block) lines.push(`【原句所在的完整句】${para}`);
    return {
      key: `s:${this.paper.year}:${part?.id || ''}:${text.slice(0, 60)}`,
      title: '拆长难句',
      subtitle: where,
      intro: '把这句和它所在的段落发给 AI 了。点下面的问题，或者自己打字问。',
      system:
        '你是考研英语一的长难句解构老师。回答用中文，英文原词保留。按这个顺序输出，每项一行：①主干（主谓宾）②从句和层级 ③修饰成分挂在哪 ④难词与固定搭配 ⑤直译 ⑥顺译（符合中文习惯）⑦这句在阅读/翻译题里怎么用。不要编造原文没有的词。',
      context: lines.join('\n\n'),
      presets: [
        { label: '先主干再从句', text: '先给出主干（主谓宾），再一层层讲从句和修饰成分，画成缩进的结构。' },
        { label: '逐词讲意思', text: '逐词讲这句话里每个实词和短语在句中的意思，重点标出容易看错的。' },
        { label: '翻成中文', text: '先直译、再给一版通顺的中文译文，并说明两版差别。' },
        { label: '为什么我读不懂', text: '这句为什么难？主要难在哪个成分？给我一个拆解这类句子的通用步骤。' },
      ],
      copyQuestion: '请拆解这个长难句：主干、从句、修饰成分、难词、直译和顺译。',
    };
  }

  /** AI 面板挂在哪：这道题的那一块下面（跟着右栏滚，不遮原文和题干）。 */
  aiHost(n) {
    return document.getElementById(`q-${n}`) || this.right || document.body;
  }

  askQuestion(n) {
    const topic = this.aiTopic(n);
    if (!topic) return;
    this.ai.open(topic, this.aiHost(n));
  }

  askSentence(info) {
    const topic = this.aiSentenceTopic(info);
    if (!topic) return;
    this.ai.open(topic, this.aiHost(this.atQ));
  }

  async copyQuestionPrompt(n) {
    const topic = this.aiTopic(n);
    if (!topic) return;
    const ok = await copyText(`${topic.context}\n\n【我的问题】${topic.copyQuestion}`);
    toast(ok ? '已复制这道题的完整提问，粘到任意 AI 对话框里就能问' : '复制失败：请手动选中文字复制', ok ? 'ok' : 'err', 3600);
  }

  async copySentencePrompt(info) {
    const topic = this.aiSentenceTopic(info);
    if (!topic) return;
    const ok = await copyText(`${topic.context}\n\n【我的问题】${topic.copyQuestion}`);
    toast(ok ? '已复制这句的提问，粘到任意 AI 对话框里就能问' : '复制失败：请手动选中文字复制', ok ? 'ok' : 'err', 3600);
  }
  // ------------------------------------------------------------ 译文
  /** 某一题的译文：题干译文 + 各选项译文（完形是每空四个选项的释义）。 */
  questionTranslation(q) {
    const tr = this.tr?.questions?.[String(q.n)];
    if (!tr) return null;
    // 完形的题干译文常常只有「第 N 空」，那种就不当题干显示
    let stem = typeof tr === 'string' ? '' : String(tr.stem || '');
    if (/^第\s*\d+\s*空/.test(stem)) stem = '';
    const opts = typeof tr === 'string' ? {} : tr.options || {};
    const keys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    if (!stem && !keys.length) return null;
    return h(
      'details',
      { class: 'q-trans hl-ignore' },
      h('summary', {}, '译文'),
      h(
        'div',
        { class: 'q-trans-body' },
        stem ? h('p', { class: 'q-trans-stem' }, stem) : null,
        keys.length
          ? h(
              'div',
              { class: 'q-trans-opts' },
              keys.map((k) => h('div', { class: 'q-trans-opt' }, h('b', {}, k), h('span', {}, opts[k])))
            )
          : null
      )
    );
  }

  /** 整篇译文（左栏文章下面，默认折叠）。 */
  passageTranslation(partId) {
    const tr = this.tr;
    if (!tr) return null;
    let list = null;
    if (partId === 'cloze') list = tr.cloze;
    else if (/^text[1-4]$/.test(partId)) list = tr[partId];
    else if (partId === 'partB') list = tr.partB_passage || Object.values(tr.partB || {});
    else if (partId === 'partC') list = tr.partC;
    const paras = (list || []).filter((t) => String(t || '').trim());
    if (!paras.length) return null;
    return h(
      'details',
      { class: 'passage-trans hl-ignore' },
      h('summary', {}, '全文译文'),
      h(
        'div',
        { class: 'passage-trans-body' },
        paras.map((t) => h('p', {}, t))
      )
    );
  }

  /** 空位对应的正确选项文字（完形 / 新题型都用得上）。 */
  correctOptionText(n) {
    const info = this.qMap.get(Number(n));
    if (!info) return '';
    const letter = info.q.answer;
    if (!letter) return '';
    const own = info.q.options || {};
    const groupOpts = info.part?.group?.options || {};
    return own[letter] || groupOpts[letter] || '';
  }

  /** 长难句正文：空位只填正确选项，去掉题号与答案标记，保证读起来是一句完整的话。 */
  cleanLongText(info) {
    try {
      const holder = document.createElement('div');
      holder.append(info.range.cloneContents());
      holder.querySelectorAll('[data-hl-skip]').forEach((el) => {
        if (el.classList.contains('blank') || el.classList.contains('slot')) {
          const word = this.correctOptionText(el.dataset.q);
          el.replaceWith(document.createTextNode(word ? ` ${word} ` : ' '));
        } else {
          el.remove();
        }
      });
      return holder.textContent.replace(/\s+/g, ' ').trim();
    } catch {
      return info.text;
    }
  }

  // ------------------------------------------------------------ 复盘笔记
  // 一条 = 错因 + 整改行为 + 类别 + 具体说明；三段都可留空，也可自由输入。
  noteEntries(n) {
    const raw = this.a.notes?.[n];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' && raw.trim() ? [{ text: raw }] : [];
    return list
      .map((item) => (typeof item === 'string' ? { text: item } : item || {}))
      .map((item) => ({
        cause: String(item.cause || ''),
        action: String(item.action || ''),
        category: String(item.category || ''),
        text: String(item.text || ''),
      }))
      .filter((item) => item.cause || item.action || item.category || item.text);
  }

  // 只有「类别」给下拉建议，错因和整改行为自由书写
  static NOTE_CATEGORIES = ['单词', '句子', '逻辑', '语法', '固定搭配'];

  ensureNoteHints() {
    if (document.getElementById('dl-note-category')) return;
    const make = (id, items) => h('datalist', { id }, items.map((v) => h('option', { value: v })));
    document.body.append(make('dl-note-category', ExamView.NOTE_CATEGORIES));
  }

  noteBox(q) {
    const n = q.n;
    this.ensureNoteHints();
    const rowsWrap = h('div', { class: 'q-note-rows' });
    const status = h('span', { class: 'q-note-status' }, '');

    /** 收走这一组输入框 → 写进记录 → 显示真实的同步状态（落盘约 3.5 秒）。 */
    const commit = (note) => {
      const rows = $$('.q-note-row', rowsWrap)
        .map((row) => {
          const fields = $$('.q-note-field', row);
          return {
            cause: $('.q-note-field', row).value.trim(),
            action: fields[1].value.trim(),
            category: fields[2].value.trim(),
            text: $('.q-note-input', row).value.trim(),
          };
        })
        .filter((r) => r.cause || r.action || r.category || r.text);
      this.a.notes ||= {};
      if (rows.length) this.a.notes[n] = rows;
      else delete this.a.notes[n];
      this.save(true);
      status.textContent = note || '同步中…';
      const cleanup = () => {
        window.removeEventListener('kyen:synced', done);
        window.removeEventListener('kyen:sync-failed', fail);
      };
      const done = () => {
        status.textContent = '✅ 已同步到 Obsidian';
        cleanup();
      };
      const fail = () => {
        status.textContent = '同步失败，稍后会自动重试';
        cleanup();
      };
      window.addEventListener('kyen:synced', done, { once: true });
      window.addEventListener('kyen:sync-failed', fail, { once: true });
      setTimeout(cleanup, 15000);
      setTimeout(() => {
        if (status.textContent.startsWith('✅')) status.textContent = '';
      }, 12000);
      return rows;
    };

    const addRow = (entry = {}) => {
      const field = (key, placeholder, list) => {
        const attrs = { type: 'text', class: 'q-note-field', placeholder };
        if (list) attrs.list = list;
        const input = h('input', attrs);
        input.value = entry[key] || '';
        return input;
      };
      const cause = field('cause', '错因：具体错在哪');
      const action = field('action', '整改行为：下次怎么做');
      const category = field('category', '类别', 'dl-note-category');
      const text = h('textarea', { class: 'q-note-input', rows: 2, placeholder: '具体说明：怎么错的、下次怎么做（可只填这一栏）' });
      text.value = entry.text || '';
      const del = h('button', { type: 'button', class: 'btn btn-sm btn-ghost', title: '删除这一条' }, '删除');
      const row = h(
        'div',
        { class: 'q-note-row' },
        h('div', { class: 'q-note-fields' }, cause, action, category),
        h('div', { class: 'q-note-textrow' }, text, del)
      );
      del.addEventListener('click', () => {
        row.remove();
        // 删除立刻提交，不用再点保存；Obsidian 里那一行也会跟着消失
        commit('已删除，同步中…');
        if (!rowsWrap.querySelector('.q-note-row')) addRow({});
      });
      rowsWrap.append(row);
      return text;
    };

    this.noteEntries(n).forEach((entry) => addRow(entry));
    if (!rowsWrap.querySelector('.q-note-row')) addRow({});

    const add = h('button', { type: 'button', class: 'btn btn-sm' }, '＋ 添加复盘笔记');
    add.addEventListener('click', () => {
      const ta = addRow({});
      ta.focus();
      ta.scrollIntoView({ block: 'nearest' });
    });

    const save = h('button', { type: 'button', class: 'btn btn-sm btn-primary' }, '保存');
    save.addEventListener('click', () => {
      const rows = commit();
      if (!rows.length) return;
      rowsWrap.innerHTML = '';
      rows.forEach((r) => addRow(r));
      addRow({}).focus();
    });

    return h(
      'div',
      { class: 'q-notes hl-ignore' },
      h('div', { class: 'q-notes-title' }, '复盘笔记'),
      rowsWrap,
      h('div', { class: 'q-note-foot' }, add, save, status)
    );
  }

  /** 选项下面那一个小小的「译文」折叠。 */
  chipTransNode(text) {
    if (!text || !String(text).trim()) return null;
    return h('details', { class: 'chip-trans hl-ignore' }, h('summary', {}, '译文'), h('div', { class: 'chip-trans-body' }, String(text)));
  }

  /** 段末的「译文」折叠：标题小、颜色淡，不抢正文。 */
  paragraphTransHtml(text, index) {
    if (!text || !String(text).trim()) return '';
    return `<details class="p-trans hl-ignore" data-para="${index + 1}"><summary>译文</summary><div class="p-trans-body">${esc(text)}</div></details>`;
  }

  /**
   * 文章正文：{{n}} 展开成空位按钮，<u>…</u> 展开成下划线，
   * 每段后面按需贴一个译文折叠；新题型的「一排空位」单独包一层 .slot-line。
   */
  passageHtml(paras, ctx) {
    const zh = ctx.zh || [];
    return paras
      .map((para, index) => {
        let html = '';
        const re = /\{\{(\d+)\}\}|<u>([\s\S]*?)<\/u>/g;
        let last = 0;
        let m;
        while ((m = re.exec(para))) {
          html += esc(para.slice(last, m.index));
          html += m[1] ? ctx.blank(Number(m[1])) : ctx.underline(m[2]);
          last = re.lastIndex;
        }
        html += esc(para.slice(last));
        const trans = this.paragraphTransHtml(zh[index], index);
        if (ctx.blockSlot && /^\s*<span class="slot[^>]*>.*<\/span>\s*$/.test(html)) return `<div class="slot-line">${html}</div>${trans}`;
        return `<p>${html}</p>${trans}`;
      })
      .join('');
  }

  /**
   * 一组单选项。lock 之后 radio 起 disabled；回顾里再把对 / 错标出来，
   * 成批重做时先什么都不透露，点了「完成重做」才判。
   */
  optionList(q, review, { inline = false } = {}) {
    const info = this.qMap.get(q.n);
    const pr = this.partRedoFor(info.part.id);
    const inPr = !!(pr && pr.nums.includes(q.n));
    const judged = inPr ? !!pr.done : review;
    const chosen = inPr ? pr.picks[q.n] || null : this.a.answers[q.n];
    const locked = !inPr && this.isLocked(info.part.id);
    const showMarks = review && judged;
    const wrap = h('div', { class: classNames('opts', inline && 'opts-inline', inPr && 'opts-redo'), role: 'radiogroup' });
    let method = 'click';
    wrap.addEventListener('keydown', () => {
      method = 'keyboard';
    });
    wrap.addEventListener('pointerdown', () => {
      method = 'click';
    });
    for (const [k, text] of Object.entries(q.options)) {
      const isChosen = chosen === k;
      const input = h('input', { type: 'radio', name: `q${q.n}`, value: k, checked: isChosen, disabled: locked || judged || null });
      input.addEventListener('change', () => {
        if (inPr) {
          if (pr.done) return;
          pr.picks[q.n] = k; // 重做：先记下，最后点「完成重做」一起判
          $$('.opt', wrap).forEach((opt) => opt.classList.toggle('chosen', opt.dataset.k === k));
          this.paintBlank(q.n, k);
          return;
        }
        this.setAnswer(q.n, k, method);
        $$('.opt', wrap).forEach((opt) => opt.classList.toggle('chosen', opt.dataset.k === k));
        this.onObjectiveAnswered(q);
        // 作答后停在原题：不自动跳下一题，页面也不滚
        this.goto(q.n, { land: false });
      });
      const label = h(
        'label',
        {
          class: classNames('opt', isChosen && 'chosen', showMarks && k === q.answer && 'is-answer', showMarks && isChosen && k !== q.answer && 'is-wrong'),
          dataset: { k },
        },
        input,
        h('span', { class: 'opt-letter' }, k),
        h('span', { class: 'opt-text', dataset: { hl: `o:${q.n}:${k}` } }, text)
      );
      // 在选项上拖选文字时别顺手把答案改掉
      label.addEventListener('click', (e) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && label.contains(sel.anchorNode)) e.preventDefault();
      });
      wrap.append(label);
    }
    return wrap;
  }

  /** 做完一题客观题：把左栏那个空位的词同步过去。 */
  onObjectiveAnswered(q) {
    const blank = $(`.blank[data-q="${q.n}"] .bw`, this.left);
    if (blank) blank.textContent = q.options[this.a.answers[q.n]] || '';
    $(`.blank[data-q="${q.n}"]`, this.left)?.classList.toggle('filled', !!this.a.answers[q.n]);
  }

  /** 成批重做时选了一个词：左栏那个空位同步显示（还不判对错）。 */
  paintBlank(n, letter) {
    const blank = $(`.blank[data-q="${n}"]`, this.left);
    if (!blank) return;
    const word = $('.bw', blank);
    const q = this.qMap.get(n)?.q;
    if (word && q) word.textContent = letter ? q.options[letter] || '' : '';
    blank.classList.toggle('filled', !!letter);
  }
  // ------------------------------------------------------------ 定位句打点
  // A = 做题时标的定位句（a.locate）：浅橙底 + 橙色下划线，做题时无标签，回顾时标「我的定位句」
  // B = 回顾时标的「正确的定位句」（a.locateReview）：浅蓝底 + 蓝色虚线 + 「正确的定位句」
  /** 修掉早期版本存进去的脏定位文本（带「第 N 题·…」标签和后面一句）。 */
  fixLocateTexts() {
    const cut = (text) => {
      const raw = String(text || '');
      const at = raw.search(/第\s*\d+(\s*、\s*\d+)*\s*题·/);
      return (at > 0 ? raw.slice(0, at) : raw).trim();
    };
    let changed = false;
    for (const map of [this.a.locate, this.a.locateReview]) {
      for (const [qn, loc] of Object.entries(map || {})) {
        if (!loc || typeof loc.text !== 'string') continue;
        const fixed = cut(loc.text);
        if (!fixed || fixed === loc.text) continue;
        map[qn] = { ...loc, text: fixed };
        changed = true;
      }
    }
    if (changed) this.save();
  }

  locateMap(kind) {
    if (kind === 'correct') {
      this.a.locateReview ||= {};
      return this.a.locateReview;
    }
    this.a.locate ||= {};
    this.a.locateReview ||= {};
    this.fixLocateTexts();
    return this.a.locate;
  }

  isReviewMode() {
    return this.root.classList.contains('review');
  }

  /** 当前该标哪一种：做题标 A，回顾标 B。 */
  currentLocateKind() {
    return this.isReviewMode() ? 'correct' : 'mine';
  }

  /** 题卡头部那颗 📍。 */
  locateBtn(q) {
    const review = this.isReviewMode();
    const located = this.locateMap(review ? 'correct' : 'mine')[q.n];
    const title = located
      ? `已定位（第 ${located.para} 段）：${located.text}`
      : review
        ? '标「正确的定位句」：点它，再点文章里的一句话'
        : '给本题标记定位句：点它，再去文章里点一句话';
    return h(
      'button',
      {
        type: 'button',
        class: classNames('locate-btn', located && 'has'),
        dataset: { q: q.n },
        title,
        'aria-label': '定位',
        onclick: (e) => {
          e.stopPropagation();
          this.locateQ = this.locateQ === q.n ? null : q.n;
          this.syncLocateMode();
        },
      },
      '📍'
    );
  }

  /** 定位模式的视觉反馈：左栏高亮、按钮 armed、已有定位的按钮标 has。 */
  syncLocateMode() {
    const on = this.locateQ != null;
    this.left?.classList.toggle('locate-mode', on);
    $$('.passage', this.left || this.app).forEach((el) => el.classList.toggle('locate-mode', on));
    const review = this.isReviewMode();
    const map = this.locateMap(review ? 'correct' : 'mine');
    $$('.locate-btn', this.right || this.app).forEach((btn) => {
      const qn = Number(btn.dataset.q);
      btn.classList.toggle('armed', this.locateQ === qn);
      btn.classList.toggle('has', !!map[qn]);
      const loc = map[qn];
      if (loc) btn.title = `已定位（第 ${loc.para} 段）：${loc.text}`;
    });
    if (!on) return;
    toast(review ? '定位模式：点一句话，标成「正确的定位句」' : '定位模式：点一下文章里的一句话，作为本题的定位句', 'info', 3000);
  }

  // ------------------------------------------------------------ 解析里选中英文 → 回原文定位
  // 解析正文（details.expl）不在 [data-hl] 里，选中英文既不弹高亮菜单，也没法标长难句。
  // 做法：右栏选中一段英文 → 浮出「在原文中定位」→ 去左栏找同一句：看得见就原地闪三下，
  // 看不见就滚到左栏中间再闪。纯查看，不写记录、不改笔记，闪完自动消失。
  bindSelectionLocate() {
    if (this._selBound) return;
    this._selBound = true;
    this._onRightUp = (e) => {
      if (e?.type === 'mouseup' && e.button === 2) return;
      setTimeout(() => this.syncLocatePill(), 0);
    };
    this._onRightKey = (e) => {
      if (e.key === 'Escape') this.hideLocatePill();
      if (e.shiftKey && /^(Arrow|Home|End|Page)/.test(e.key)) setTimeout(() => this.syncLocatePill(), 0);
    };
    this._onDocDown = (e) => {
      if (this.locatePill?.contains(e.target)) return; // 点浮条自己不算「点到别处」
      this.hideLocatePill();
    };
    this._onRightScroll = () => this.hideLocatePill();
    this.right.addEventListener('mouseup', this._onRightUp);
    this.right.addEventListener('touchend', this._onRightUp);
    this.right.addEventListener('scroll', this._onRightScroll, { passive: true });
    document.addEventListener('keyup', this._onRightKey);
    document.addEventListener('mousedown', this._onDocDown, true);
  }

  unbindSelectionLocate() {
    if (!this._selBound) return;
    this.right?.removeEventListener('mouseup', this._onRightUp);
    this.right?.removeEventListener('touchend', this._onRightUp);
    this.right?.removeEventListener('scroll', this._onRightScroll);
    document.removeEventListener('keyup', this._onRightKey);
    document.removeEventListener('mousedown', this._onDocDown, true);
    this._selBound = false;
  }

  /** 选区内有英文原句时，在选区上方浮出「在原文中定位」。 */
  syncLocatePill() {
    if (this.destroyed) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return this.hideLocatePill();
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !this.right?.contains(el)) return this.hideLocatePill();
    // 题干 / 选项 / 输入框这些地方交给原来的高亮菜单，不重复弹
    if (el.closest('[data-hl], input, textarea, select, .passage-locator')) return this.hideLocatePill();
    const text = englishFragment(sel.toString());
    if (!text || (text.match(/[A-Za-z]{2,}/g) || []).length < 2) return this.hideLocatePill();
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return this.hideLocatePill();
    this.showLocatePill(text, rect);
  }

  showLocatePill(text, rect) {
    this.hideLocatePill();
    const pill = h(
      'button',
      {
        type: 'button',
        class: 'passage-locator',
        title: '在左侧原文里找到这段英文并闪一下（不改记录、不加标记）',
        'aria-label': '在原文中定位',
        // 按下时先拦一下：否则这一下会把选区清掉，后面 click 就什么都拿不到
        onmousedown: (e) => {
          e.preventDefault();
          e.stopPropagation();
        },
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.hideLocatePill();
          this.locateInPassage(text);
        },
      },
      h('span', { class: 'pl-ico', 'aria-hidden': 'true' }, '🔎'),
      '在原文中定位'
    );
    document.body.append(pill);
    const w = pill.offsetWidth;
    const hgt = pill.offsetHeight;
    const left = rect.left + rect.width / 2 - w / 2;
    let top = rect.top - hgt - 8;
    if (top < 8) top = rect.bottom + 8;
    pill.style.left = `${Math.min(Math.max(8, left), window.innerWidth - w - 8)}px`;
    pill.style.top = `${Math.min(Math.max(8, top), window.innerHeight - hgt - 8)}px`;
    this.locatePill = pill;
    requestAnimationFrame(() => pill.classList.add('show'));
  }

  hideLocatePill() {
    this.locatePill?.remove();
    this.locatePill = null;
  }

  /** 右栏选中的英文，去左栏找对应句子并闪一下。 */
  locateInPassage(rawText) {
    const text = englishFragment(rawText);
    if (!text) return;
    const hit = this.findPassageHit(text);
    if (!hit) {
      toast('原文里没找到这段英文：解析可能改写过，或这句话出自别处', 'info', 3600);
      return;
    }
    if (this.left.clientWidth === 0) this.mobilePane('left'); // 手机上先切回原文那栏
    this.showPassageHit(hit);
  }

  /** 左栏的纯英文文字块（段落 / 段落卡 / 空位行），跳过译文等 hl-ignore 折叠。 */
  passageBlocks() {
    const out = [];
    for (const passage of $$('.passage', this.left)) {
      if (passage.closest('.hl-ignore')) continue;
      for (const el of passage.querySelectorAll('p, .slot-line, .para-card, blockquote, li')) {
        if (el.closest('.hl-ignore')) continue;
        if (el.querySelector('p, .slot-line, .para-card, blockquote, li')) continue; // 只要最内层
        if (!el.textContent.trim()) continue;
        out.push(el);
      }
    }
    return out;
  }

  /**
   * 把一个文字块归一化成「可比对的小写串」，同时记住每个字符在原文里的偏移，
   * 找到位置后好换算回 surroundText 需要的字符区间。
   */
  normBlock(el) {
    const chars = [];
    const raws = [];
    let off = 0;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        const c = normChar(data[i]);
        if (!c) continue;
        if (/\s/.test(c)) {
          if (!chars.length || chars[chars.length - 1] === ' ') continue;
          chars.push(' ');
          raws.push(off + i);
          continue;
        }
        for (const ch of c.toLowerCase()) {
          chars.push(ch);
          raws.push(off + i);
        }
      }
      off += data.length;
    }
    return { s: chars.join(''), raws };
  }

  /** 在左栏找这段英文：先整句原样找，再按省略号拆片段找，最后按词兜底（解析略有改写时）。 */
  findPassageHit(text) {
    const blocks = this.passageBlocks();
    if (!blocks.length) return null;
    const prepared = blocks.map((b) => ({ b, ...this.normBlock(b) }));
    const base = normString(text);
    if (!base) return null;
    const tries = [base];
    for (const seg of base.split(/\s*\.\.\.\s*/)) {
      if (seg.length >= 12) tries.push(seg);
    }
    for (const needle of tries) {
      for (const item of prepared) {
        const at = item.s.indexOf(needle);
        if (at < 0) continue;
        return this.hitFrom(item, at, at + needle.length, blocks);
      }
    }
    // 词级兜底：解析常把原句改写几个词（或引的是带空位的句子），用最长的一段连续相同词来定位
    const words = base.match(/[a-z0-9']{2,}/g) || [];
    if (words.length < 4) return null; // 太短的引文只认原样命中，免得对到别处
    // 短引文（「the need to be touched」这种）要求对上 4 个词；长句允许只对上后半截
    const need = words.length <= 6 ? 4 : Math.max(4, Math.ceil(words.length * 0.5));
    let best = null;
    for (const item of prepared) {
      const bw = [];
      const re = /[a-z0-9']{2,}/g;
      let m;
      while ((m = re.exec(item.s))) bw.push({ w: m[0], at: m.index });
      if (!bw.length) continue;
      const run = longestWordRun(
        words,
        bw.map((x) => x.w)
      );
      if (!run.len) continue;
      if (!best || run.len > best.run.len) best = { item, bw, run };
    }
    if (!best || best.run.len < need) return null;
    const from = best.bw[best.run.j];
    const last = best.bw[best.run.j + best.run.len - 1];
    return this.hitFrom(best.item, from.at, last.at + last.w.length, blocks);
  }

  /** 归一化串里的 [at, end) 换算回原文的字符区间，顺手去掉两头的空格。 */
  hitFrom(item, at, end, blocks) {
    while (at < end && item.s[at] === ' ') at++;
    while (end > at && item.s[end - 1] === ' ') end--;
    if (end <= at) return null;
    return { block: item.b, start: item.raws[at], end: item.raws[end - 1] + 1, para: blocks.indexOf(item.b) + 1 };
  }

  /** 把命中的句子套上临时 mark：已可见就原地闪，看不见先滚到左栏中间再闪。 */
  showPassageHit(hit) {
    this.clearPassageFlash();
    surroundText(hit.block, hit.start, hit.end, 'locate-hit');
    const marks = $$('mark.locate-hit', hit.block);
    if (!marks.length) return;
    this._flashMarks = marks;
    const rect = unionClientRect(marks.map((m) => m.getBoundingClientRect()));
    const pane = this.left;
    const paneRect = pane.getBoundingClientRect();
    const pad = 8;
    const seen = rect.top >= paneRect.top + pad && rect.bottom <= paneRect.bottom - pad;
    let started = false;
    const begin = () => {
      if (started || this._flashMarks !== marks) return; // 已经换了目标（或闪完了）就不管这一处
      started = true;
      for (const m of marks) m.classList.add('on');
      clearTimeout(this._flashTimer);
      this._flashTimer = setTimeout(() => this.clearPassageFlash(), 2500);
    };
    if (seen) {
      begin();
      return;
    }
    const room = pane.clientHeight;
    const top = pane.scrollTop + (rect.top - paneRect.top) - Math.max(0, (room - Math.min(rect.height, room)) / 2);
    const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
    pane.scrollTo({ top: Math.max(0, Math.min(top, max)), behavior: 'smooth' });
    pane.addEventListener('scrollend', begin, { once: true });
    this._flashStartTimer = setTimeout(begin, 850);
  }

  /** 撤掉临时 mark 和两个定时器，把文本节点合回去。 */
  clearPassageFlash() {
    clearTimeout(this._flashTimer);
    clearTimeout(this._flashStartTimer);
    this._flashTimer = null;
    this._flashStartTimer = null;
    const marks = this._flashMarks || [];
    this._flashMarks = null;
    const blocks = new Set();
    for (const m of marks) {
      if (!m.parentNode) continue;
      blocks.add(m.parentNode);
      while (m.firstChild) m.parentNode.insertBefore(m.firstChild, m);
      m.remove();
    }
    for (const b of blocks) b.normalize?.();
  }

  /** 按「句号/问号/叹号 + 空格 + 大写字母」切句，避开 U.S. 这类缩写。 */
  splitSentences(text) {
    const out = [];
    let start = 0;
    const re = /[.!?]\s+(?=[A-Z"“])/g;
    let m;
    while ((m = re.exec(text))) {
      const end = m.index + 1;
      out.push({ text: text.slice(start, end).trim(), start, end });
      start = m.index + m[0].length;
    }
    if (start < text.length) out.push({ text: text.slice(start).trim(), start, end: text.length });
    return out.filter((s) => s.text);
  }

  /** 定位模式下点左栏：把点到的那一句记成这一题的定位句。 */
  handleLocateClick(e, passageEl) {
    if (this.locateQ == null) return;
    if (e.target.closest?.('.locate-tag')) return; // 点在标签上不算
    const p = e.target.closest?.('p');
    if (!p || !passageEl.contains(p)) return;
    // 先把段落里的定位标签摘掉：它们是额外插进来的文字，会被算进 textContent / 偏移
    $$('.locate-tag', p).forEach((tag) => tag.remove());
    p.normalize();
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (!range || !p.contains(range.startContainer)) return;
    // 点击处在 <p> 里的字符偏移
    const pre = document.createRange();
    pre.selectNodeContents(p);
    pre.setEnd(range.startContainer, range.startOffset);
    const off = pre.toString().length;
    const sents = this.splitSentences(p.textContent);
    const hit = sents.find((s) => off >= s.start && off < s.end);
    if (!hit) return;
    const para = [...p.parentElement.children].filter((el) => el.tagName === 'P').indexOf(p) + 1;
    const armed = this.locateQ;
    const kind = this.currentLocateKind();
    this.locateQ = null;
    this.applyLocate(kind, armed, { para, text: hit.text }, { undo: true });
    toast(
      kind === 'correct' ? `已标记「正确的定位句」：第 ${para} 段（Ctrl+Z 可撤销）` : `已标记定位：第 ${para} 段（Ctrl+Z 可撤销）`,
      'ok',
      2400
    );
    this.recordActivity('locate', { question: armed, value: hit.text, kind });
  }

  /** 设置或删除某一题的定位句；每次改动都进撤销栈，Ctrl+Z 可以撤回。 */
  applyLocate(kind, qn, value, { undo = true } = {}) {
    const map = this.locateMap(kind);
    const before = map[qn] ? { ...map[qn] } : null;
    if (value) map[qn] = { ...value };
    else delete map[qn];
    this.refreshLocateMarks();
    this.save();
    if (!undo) return;
    const name = kind === 'correct' ? '正确的定位句' : '定位句';
    pushUndo({
      label: value ? `已撤销第 ${qn} 题的${name}` : `已恢复第 ${qn} 题的${name}`,
      run: () => {
        this.applyLocate(kind, qn, before, { undo: false });
        toast(value ? `已撤销第 ${qn} 题的${name}` : `已恢复第 ${qn} 题的${name}`, 'info', 2000);
      },
    });
  }

  /** 画两种定位句：A 浅橙、B 浅蓝；只有回顾里才加标签。 */
  renderLocateMarks(passageEl) {
    $$('.locate-tag', passageEl).forEach((t) => t.remove());
    $$('mark.locate', passageEl).forEach((m) => {
      const parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      m.remove();
    });
    passageEl.normalize();
    const review = this.isReviewMode();
    const paras = [...passageEl.querySelectorAll('p')];
    const tagPlan = [];

    const draw = (kind, cls, label) => {
      const map = this.locateMap(kind);
      for (const [qn, loc] of Object.entries(map)) {
        if (!loc || loc.hidden) continue;
        const p = paras[Number(loc.para) - 1];
        if (!p) continue;
        const at = p.textContent.indexOf(loc.text);
        if (at < 0) continue;
        surroundText(p, at, at + loc.text.length, cls, { q: String(qn), locateKind: kind });
        const marks = [...p.querySelectorAll(`mark.locate[data-q="${qn}"][data-locate-kind="${kind}"]`)];
        for (const m of marks) {
          m.title = kind === 'correct' ? `第 ${qn} 题的「正确的定位句」（右键可处理）` : `第 ${qn} 题的定位句（右键可处理）`;
        }
        // B 压在 A 身上时别再拿蓝底盖掉橙色：只留 A 的底色，B 用靠下的蓝虚线
        if (kind === 'correct') {
          const mineMarks = [...p.querySelectorAll('mark.locate[data-locate-kind="mine"]')];
          if (mineMarks.length) {
            const probe = document.createRange();
            for (const m of marks) {
              probe.selectNodeContents(m);
              if (mineMarks.some((a) => probe.intersectsNode(a) || a.contains(m) || m.contains(a))) m.classList.add('overlap');
            }
          }
        }
        if (review && label) tagPlan.push({ p, at, kind, qn: Number(qn), mark: marks[marks.length - 1] });
      }
    };

    draw('mine', 'locate', review ? '我的定位句' : '');
    if (review) draw('correct', 'locate correct', '正确的定位句');

    // 同一句上可能有多道题、两种定位句：合成一个小胶囊，标出题号
    const pIndex = new Map(paras.map((el, i) => [el, i]));
    const groups = new Map();
    for (const item of tagPlan) {
      // 按「段落 + 句子起始位置」合并：同一句不管 A/B 文本有没有细微差别都算一句
      const key = `${pIndex.get(item.p)}|${item.at}`;
      const group = groups.get(key) || { qns: new Set(), kinds: new Set(), mark: item.mark };
      group.qns.add(item.qn);
      group.kinds.add(item.kind);
      group.mark = item.mark;
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      let anchor = group.mark;
      if (!anchor) continue;
      while (anchor && anchor.parentElement?.closest?.('mark.locate')) anchor = anchor.parentElement.closest('mark.locate');
      const qnText = `第 ${[...group.qns].sort((a, b) => a - b).join('、')} 题`;
      const parts = [h('span', { class: 'lt-q' }, qnText)];
      const both = group.kinds.has('mine') && group.kinds.has('correct');
      if (group.kinds.has('mine')) {
        parts.push(h('span', { class: 'lt-sep' }, '·'));
        parts.push(h('span', { class: 'lt-a' }, '我的定位句'));
      }
      if (group.kinds.has('correct')) {
        parts.push(h('span', { class: 'lt-sep' }, '·'));
        parts.push(h('span', { class: 'lt-b' }, '正确的定位句'));
      }
      const kindsText = ['mine', 'correct']
        .filter((k) => group.kinds.has(k))
        .map((k) => (k === 'mine' ? '我的定位句' : '正确的定位句'))
        .join(' + ');
      anchor.insertAdjacentElement(
        'afterend',
        h('span', { class: classNames('locate-tag', both && 'mixed'), title: `${qnText}：${kindsText}` }, ...parts)
      );
    }
  }

  /** 重新画定位句（改隐藏状态、删定位都走这里）。 */
  refreshLocateMarks() {
    for (const el of $$('.passage', this.left)) this.renderLocateMarks(el);
    this.syncLocateMode();
    this.paintWordMarks();
    this.syncHiddenBtn();
  }

  /** 隐藏某一题的某一种定位句（数据还在，Ctrl+Z 可恢复）。 */
  hideLocate(kind, qn) {
    const map = this.locateMap(kind);
    const loc = map[qn];
    if (!loc || loc.hidden) return;
    const before = { ...loc };
    map[qn] = { ...loc, hidden: true };
    this.refreshLocateMarks();
    this.save();
    const name = kind === 'correct' ? '正确的定位句' : '定位句';
    pushUndo({
      label: `已显示第 ${qn} 题的${name}`,
      run: () => {
        map[qn] = before;
        this.refreshLocateMarks();
        this.save();
        toast(`已显示第 ${qn} 题的${name}`, 'info', 2000);
      },
    });
    toast(`已隐藏第 ${qn} 题的${name}（Ctrl+Z 可恢复）`, 'info', 2400);
  }

  /** 生词本里的词在正文 / 题干里标浅黄色；藏在 mark 里和按钮里的不动。 */
  paintWordMarks() {
    const root = this.root;
    for (const el of $$('mark.wb-word', root)) {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      el.remove();
    }
    const all = wordbook.list();
    if (!all.length) return;
    const byName = new Map();
    for (const item of all) {
      const key = String(item.w || '').trim().toLowerCase();
      if (key.length >= 2) byName.set(key, item.w);
    }
    const names = [...byName.keys()]
      .filter((name) => !isWordHidden(name))
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!names.length) return;
    const pattern = new RegExp(`\\b(${names.join('|')})\\b`, 'gi');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const el = node.parentElement;
        if (!el || !el.closest('[data-hl]')) return NodeFilter.FILTER_REJECT;
        if (el.closest('mark, button, input, textarea, select, .hl-ignore, [data-hl-skip]')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (const textNode of nodes) {
      if (!textNode.isConnected || !textNode.data) continue;
      pattern.lastIndex = 0;
      const hits = [];
      let match;
      const text = textNode.data;
      while ((match = pattern.exec(text))) hits.push([match.index, match.index + match[0].length, byName.get(match[0].toLowerCase())]);
      if (!hits.length) continue;
      let head = textNode; // 前面的文字一直留在原节点上
      for (let i = hits.length - 1; i >= 0; i--) {
        const [start, end, word] = hits[i];
        if (start >= head.data.length) continue;
        const target = head.splitText(start);
        if (end - start < target.data.length) target.splitText(end - start);
        const mark = document.createElement('mark');
        mark.className = 'wb-word';
        mark.dataset.w = word;
        mark.title = `生词本：${word}（右键可隐藏）`;
        target.parentNode.insertBefore(mark, target);
        mark.append(target);
      }
    }
  }

  // ------------------------------------------------------------ 标记上的小右键菜单
  /** 定位句、生词共用的小菜单。 */
  openMarkMenu(title, items, x, y) {
    this.closeLocateMenu();
    const menu = h('div', { class: 'hl-menu locate-menu', role: 'menu' }, title ? h('div', { class: 'locate-menu-title' }, title) : null, ...items);
    document.body.append(menu);
    const w = menu.offsetWidth;
    const hgt = menu.offsetHeight;
    menu.style.left = `${Math.min(Math.max(8, x - w / 2), window.innerWidth - w - 8)}px`;
    menu.style.top = `${y + hgt + 8 > window.innerHeight ? Math.max(8, y - hgt - 12) : y + 8}px`;
    this._locateMenu = menu;
    this._locateOff = (e) => {
      if (!menu.contains(e.target)) this.closeLocateMenu();
    };
    this._locateEsc = (e) => {
      if (e.key === 'Escape') this.closeLocateMenu();
    };
    setTimeout(() => {
      document.addEventListener('mousedown', this._locateOff, true);
      document.addEventListener('keydown', this._locateEsc, true);
    }, 0);
  }

  /** 右键定位句 / 📍 按钮：隐藏或删除这条定位。 */
  openLocateMenu(kind, qn, x, y, loc) {
    const name = kind === 'correct' ? '正确的定位句' : '定位句';
    this.openMarkMenu(
      `第 ${qn} 题 · 第 ${loc.para} 段`,
      [
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              this.closeLocateMenu();
              this.hideLocate(kind, qn);
            },
          },
          '👁 隐藏'
        ),
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              this.closeLocateMenu();
              this.applyLocate(kind, qn, null, { undo: true });
              toast(`已删除第 ${qn} 题的${name}（Ctrl+Z 可恢复）`, 'info', 2400);
              this.recordActivity('locate_remove', { question: qn, kind });
            },
          },
          `🗑 删除这条${name}`
        ),
      ],
      x,
      y
    );
  }

  /** 右键生词本里的词：隐藏它的黄色标记，或从生词本移除。 */
  openWordMenu(word, x, y) {
    this.openMarkMenu(
      `生词：${word}`,
      [
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              this.closeLocateMenu();
              hideWord(word);
              toast(`已隐藏「${word}」的黄色标记（Ctrl+Z 可恢复）`, 'info', 2400);
            },
          },
          '👁 隐藏这个标记'
        ),
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              this.closeLocateMenu();
              const record = wordbook.list().find((item) => String(item.w).toLowerCase() === String(word).toLowerCase());
              if (!record) return;
              wordbook.remove(record.id);
              this.paintWordMarks();
              pushUndo({
                label: `已恢复生词：${record.w}`,
                run: () => {
                  wordbook.add({ ...record });
                  this.paintWordMarks();
                  toast(`已恢复生词：${record.w}`, 'info', 2000);
                },
              });
              toast(`已从生词本移除「${word}」（Ctrl+Z 可恢复）`, 'info', 2400);
            },
          },
          '🗑 从生词本移除'
        ),
      ],
      x,
      y
    );
  }

  closeLocateMenu() {
    if (this._locateOff) document.removeEventListener('mousedown', this._locateOff, true);
    if (this._locateEsc) document.removeEventListener('keydown', this._locateEsc, true);
    this._locateOff = null;
    this._locateEsc = null;
    this._locateMenu?.remove();
    this._locateMenu = null;
  }

  bindLocateMenu() {
    this.left.addEventListener('contextmenu', (e) => {
      const mark = e.target.closest?.('mark.locate');
      if (!mark) return;
      const qn = Number(mark.dataset.q);
      const kind = mark.dataset.locateKind === 'correct' ? 'correct' : 'mine';
      const loc = qn ? this.locateMap(kind)[qn] : null;
      if (!loc) return;
      e.preventDefault();
      this.openLocateMenu(kind, qn, e.clientX, e.clientY, loc);
    });
    this.right.addEventListener('contextmenu', (e) => {
      const btn = e.target.closest?.('.locate-btn');
      if (!btn) return;
      const qn = Number(btn.dataset.q);
      const kind = this.currentLocateKind();
      const loc = qn ? this.locateMap(kind)[qn] : null;
      if (!loc) return;
      e.preventDefault();
      const rect = btn.getBoundingClientRect();
      this.openLocateMenu(kind, qn, rect.left + rect.width / 2, rect.bottom, loc);
    });
    this.root.addEventListener('contextmenu', (e) => {
      const mark = e.target.closest?.('mark.wb-word');
      if (!mark || !mark.dataset.w) return;
      e.preventDefault();
      e.stopPropagation();
      this.openWordMenu(mark.dataset.w, e.clientX, e.clientY);
    });
  }
  // ------------------------------------------------------------ 完形
  renderCloze(p, review) {
    const g = p.group;
    const qOf = new Map(g.questions.map((one) => [one.n, one]));
    const redo = this.partRedoFor(p.id);
    const article = this.passagePane(g);
    article.innerHTML = this.passageHtml(g.passage, {
      blank: (n) => {
        const q = qOf.get(n);
        const inPr = !!(redo && redo.nums.includes(n));
        // 单题重做时，左栏别再露出别的空的答案（别的空本来也不在右栏列出）
        const oneOnly = !!(redo && !redo.done && redo.scope === 'one');
        // 重做时这一空按重选的结果显示，选之前留空
        const a = inPr ? redo.picks[n] || '' : oneOnly ? '' : this.a.answers[n];
        const judged = inPr ? redo.done : review && !oneOnly;
        let skin = 'blank' + (a ? ' filled' : '');
        let extra = '';
        if (q && judged) {
          // 只给「答对了」上绿底、「选错了」上红底；没作答的不算错，留灰色并写出正确词
          if (!a) skin += ' miss';
          else skin += a === q.answer ? ' right' : ' wrong';
          if (a !== q.answer) {
            const missing = a ? '' : '<span class="bmiss">未答</span>';
            extra = `${missing}<span class="bfix">${esc(q.options[q.answer])}</span>`;
          }
        }
        const shown = esc(q && a ? q.options[a] || '' : '');
        return `<button type="button" class="${skin}" data-hl-skip data-q="${n}" aria-label="第 ${n} 空"><span class="bn">${n}</span><span class="bw">${shown}</span>${extra}</button>`;
      },
      underline: underlineMark,
      zh: review ? this.tr?.cloze : null,
    });
    // 点左栏的空位 = 跳到那一题
    article.addEventListener('click', (e) => {
      const hit = e.target.closest('.blank');
      if (hit) this.goto(Number(hit.dataset.q));
    });
    this.fillLeft(p, review, [article]);

    const column = h('div', { class: 'qlist qlist-cloze' });
    for (const q of g.questions) {
      // 只重做错题 / 单题重做时，别的空不列出来
      if (redo && !redo.nums.includes(q.n)) continue;
      const inPr = !!(redo && redo.nums.includes(q.n));
      const pending = inPr && !redo.done;
      const card = this.questionCard(q, h('div', { class: 'q-head' }, h('span', { class: 'qnum' }, q.n)), this.optionList(q, review, { inline: true }));
      if (review && !pending) {
        const trans = this.questionTranslation(q);
        if (trans) card.append(trans);
        card.append(h('div', { class: 'q-review' }, this.explBox(q.n, this.a.answers[q.n] !== q.answer)));
      }
      if (review && !pending) card.append(this.noteBox(q));
      column.append(card);
    }
    this.right.append(column);
  }

  // ------------------------------------------------------------ 阅读
  renderReading(p, review) {
    const g = p.group;
    const article = this.passagePane(g);
    article.innerHTML = this.passageHtml(g.passage, { blank: () => '', underline: underlineMark, zh: review ? this.tr?.[g.id] : null });
    article.addEventListener('click', (e) => this.handleLocateClick(e, article));
    this.fillLeft(p, review, [article]);
    this.renderLocateMarks(article);
    const redo = this.partRedoFor(p.id);
    const column = h('div', { class: 'qlist' });
    for (const q of g.questions) {
      // 只重做错题 / 单题重做时，别的题不列出来
      if (redo && !redo.nums.includes(q.n)) continue;
      const inPr = !!(redo && redo.nums.includes(q.n));
      const pending = inPr && !redo.done;
      const card = this.questionCard(
        q,
        h(
          'div',
          { class: 'q-head' },
          h('span', { class: 'qnum' }, q.n),
          this.locateBtn(q),
          h('div', { class: 'q-stem', dataset: { hl: `q:${q.n}` } }, q.stem)
        ),
        this.optionList(q, review)
      );
      if (review && !pending) {
        const trans = this.questionTranslation(q);
        if (trans) card.append(trans);
        // 重做时没点「完成重做」之前不给解析
        card.append(this.explBox(q.n, this.a.answers[q.n] !== q.answer));
      }
      // 复盘笔记里有「错因」，重做时不显示
      if (review && !pending) card.append(this.noteBox(q));
      column.append(card);
    }
    this.right.append(column);
  }

  // ------------------------------------------------------------ 新题型
  renderPartB(p, review) {
    const section = p.section;
    const g = p.group;
    const sub = section.subtype;
    const isOrdering = sub === 'ordering';
    const isMatching = sub === 'matching';
    const qOf = new Map(g.questions.map((one) => [one.n, one]));
    // 这一篇里可能有几道在重做（整篇 / 只重做错的 / 单题）
    const redo = this.partRedoFor(p.id);
    const inPr = (n) => !!(redo && redo.nums.includes(n));
    const redoingAny = !!(redo && !redo.done);
    const frozenAt = (n) => this.isLocked(p.id) && !(inPr(n) && !redo.done);
    const frozen = this.isLocked(p.id) && !redoingAny;
    // 单题重做时，左栏别的空 / 别的选项槽也不显示上次的答案
    const oneOnly = redoingAny && redo.scope === 'one';
    const ans = (n) => (inPr(n) ? redo.picks[n] : oneOnly ? '' : this.a.answers[n]);
    // 重做时把「哪一空对了 / 正确答案是哪个选项」这些标记全收起来
    const hideMarks = redoingAny;
    const givenLetters = new Set((g.order || []).filter((o) => o.given).map((o) => o.given));

    // 一个空位：已作答显示字母 + 选项文字，未作答显示提示；回顾里用底色表态
    const slotMarkup = (n, block = false) => {
      const q = qOf.get(n);
      const a = ans(n);
      const frozenHere = frozenAt(n);
      let skin = `slot ${block ? 'slot-block' : ''} ${a ? 'filled' : ''}`;
      // 回顾时只靠底色表态：绿=对、红=错；没作答的不算错，留灰色
      if (review && !hideMarks && q) {
        if (!a) skin += ' miss';
        else skin += a === q.answer ? ' right' : ' wrong';
      }
      const text = a ? (isOrdering ? '' : g.options[a] || '') : '';
      let blank;
      if (!frozenHere) {
        blank = '<span class="sph">拖放/点击选择</span>';
      } else if (oneOnly) {
        blank = '<span class="sph">—</span>';
      } else if (review && !hideMarks && q && !a) {
        blank = `<span class="sph">未作答</span><b class="sl okl">${q.answer}</b>`;
      } else {
        blank = '<span class="sph">未作答</span>';
      }
      const body = a ? `<b class="sl">${a}</b><span class="st">${esc(text)}</span>` : blank;
      const clear = a && !frozenHere ? '<span class="sx" title="清除" data-clear="1">×</span>' : '';
      const label = `第 ${n} 题，${a ? '已选 ' + a : '未作答'}`;
      return `<span class="${skin}" data-hl-skip data-q="${n}" role="button" tabindex="0" aria-label="${label}"><span class="bn">${n}</span>${body}${clear}</span>`;
    };

    const article = h('div', { class: `passage partb partb-${sub}`, dataset: { hl: `p:${g.id}` } });
    if (isOrdering) {
      const trP = review ? this.tr?.partB || {} : {};
      // 回顾时每张段落卡按「有没有排在对的位置」上底色：绿=对、红=错；已给出的段落不上色
      const mark = (k) => {
        if (!review || hideMarks) return '';
        const placed = g.questions.find((q) => ans(q.n) === k);
        if (!placed) return '';
        return ans(placed.n) === placed.answer ? ' ok' : ' bad';
      };
      const cards = Object.entries(g.options).map(([k, t], i) => {
        const trans = this.paragraphTransHtml(trP[k], i);
        return `<div class="para-card${mark(k)}" data-letter="${k}"><span class="para-letter" data-hl-skip>[${k}]</span> ${esc(t)}${trans}</div>`;
      });
      article.innerHTML = `<p class="muted hl-ignore">以下段落顺序已被打乱，请在右侧排列 41–45 对应段落。</p>` + cards.join('');
    } else if (isMatching) {
      let html = g.passage?.length
        ? this.passageHtml(g.passage, { blank: (n) => slotMarkup(n), underline: underlineMark, zh: review ? this.tr?.partB_passage : null })
        : '';
      const trStems = review ? this.tr?.partB_stems || {} : {};
      for (const q of g.questions) {
        const [name, ...rest] = (q.stem || '').split('\n');
        const zh = trStems[String(q.n)] || '';
        const paras = rest.map((r) => `<p>${esc(r)}</p>`).join('');
        const trans = this.paragraphTransHtml(zh, q.n);
        html += `<div class="match-item" data-q="${q.n}"><div class="match-head">${slotMarkup(q.n)}<b>${esc(name)}</b></div>${paras}${trans}</div>`;
      }
      article.innerHTML = html;
      $$('.match-item', article).forEach((el) => this.focusQuestionClick(el, Number(el.dataset.q)));
    } else {
      article.innerHTML = this.passageHtml(g.passage || [], {
        blank: (n) => slotMarkup(n, sub === 'heading'),
        underline: underlineMark,
        blockSlot: true,
        zh: review ? this.tr?.partB_passage : null,
      });
    }
    this.fillLeft(p, review, [article]);

    // 右栏：选项卡 + 作答
    const used = new Set(g.questions.map((q) => ans(q.n)).filter(Boolean));
    const tray = h('div', { class: `bank bank-${sub}` });
    for (const [k, t] of Object.entries(g.options)) {
      const given = isOrdering && g.order?.some((o) => o.given === k);
      const excluded = this.isExcluded(p.id, k);
      const canUse = !frozen && !given && !excluded;
      // 回顾时把「正确答案是这个选项」标绿，并戳上题号——新题型没有像选择项那样的绿色高亮
      const correctFor = review && !hideMarks && !isOrdering ? g.questions.find((q) => q.answer === k) : null;
      const stamp = correctFor ? h('span', { class: 'chip-tag ok' }, `第${correctFor.n}题`) : given ? h('span', { class: 'chip-tag' }, '已给出') : null;
      // 排除按钮：已提交或整篇重做时不出现
      let rejectBtn = null;
      if (!frozen && !given && !redoingAny) {
        const verb = used.has(k) ? '先清除该选项的作答再排除' : excluded ? '恢复这个选项' : '排除这个选项';
        rejectBtn = h(
          'button',
          {
            type: 'button',
            class: 'chip-x',
            title: verb,
            disabled: used.has(k) || null,
            'aria-label': excluded ? `恢复选项 ${k}` : `排除选项 ${k}`,
            onclick: (e) => {
              e.stopPropagation();
              this.toggleExcluded(p.id, k);
            },
          },
          excluded ? '恢复' : '排除'
        );
      }
      const chip = h(
        'div',
        {
          class: classNames('chip', used.has(k) && 'used', given && 'given', excluded && 'excluded', this.heldLetter === k && 'armed', correctFor && 'ok'),
          // 整张卡都能拖（以前只有左边那个字母能拖，抓正文拖不动）
          draggable: canUse ? 'true' : null,
          dataset: { letter: k },
          tabindex: canUse ? '0' : null,
          role: 'button',
        },
        h('b', { class: 'chip-letter', draggable: canUse ? 'true' : null, title: canUse ? '拖动这张卡到左侧空位' : null }, k),
        h(
          'span',
          { class: 'chip-main' },
          h('span', { class: 'chip-text', dataset: { hl: `o:${g.id}:${k}` } }, isOrdering ? t.split(/\s+/).slice(0, 14).join(' ') + ' …' : t),
          isOrdering || !review ? null : this.chipTransNode((this.tr?.partB || {})[k])
        ),
        stamp,
        rejectBtn
      );
      if (!frozen && !given) {
        // 抓卡拖到左栏空位；在文字上拖选时不算拖卡
        chip.addEventListener('dragstart', (e) => {
          if (selectionInside(chip) || e.target.closest?.('.chip-x')) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData('text/plain', k);
          e.dataTransfer.effectAllowed = 'move';
          chip.classList.add('dragging');
        });
        chip.addEventListener('dragend', () => chip.classList.remove('dragging'));
        // 点卡片 = 拿起 / 放下这个字母
        const arm = (e) => {
          if (selectionInside(chip)) return;
          if (excluded) {
            toast(`选项 ${k} 已排除，点「恢复」后再使用`, 'info', 2000);
            return;
          }
          const previous = this.heldLetter;
          this.heldLetter = this.heldLetter === k ? null : k;
          if (!redoingAny) this.recordActivity('option_pick', { previous, value: this.heldLetter, method: e.type === 'keydown' || e.detail === 0 ? 'keyboard' : 'click' });
          $$('.chip', tray).forEach((c) => c.classList.toggle('armed', c.dataset.letter === this.heldLetter));
          if (this.heldLetter) toast(`已选中 ${k}，点击左侧或下方的空位放入`, 'info', 2000);
        };
        chip.addEventListener('click', arm);
        chip.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          arm(e);
        });
      }
      tray.append(chip);
    }

    const column = h('div', { class: 'qlist partb-answers' });
    if (isOrdering) {
      const chain = h('div', { class: 'order-seq' });
      g.order.forEach((o, i) => {
        if (i) chain.append(h('span', { class: 'seq-arrow' }, '→'));
        if (o.given) {
          chain.append(h('span', { class: 'seq-given' }, o.given));
          return;
        }
        const holder = h('span');
        holder.innerHTML = slotMarkup(o.n);
        chain.append(holder.firstChild);
      });
      column.append(h('div', { class: 'order-wrap' }, h('div', { class: 'order-title' }, '段落顺序 Order'), chain));
    }
    for (const q of g.questions) {
      if (redo && !redo.nums.includes(q.n)) continue; // 只重做错题时，别的空不列出来
      const mine = ans(q.n);
      const editing = inPr(q.n) && !redo.done;
      const letters = Object.keys(g.options).filter((k) => !(isOrdering && givenLetters.has(k)) && !this.isExcluded(p.id, k));
      const picker = h(
        'select',
        { disabled: (frozen && !editing) || null, 'aria-label': `第 ${q.n} 题答案` },
        h('option', { value: '' }, '— 选择 —'),
        letters.map((k) => h('option', { value: k, selected: mine === k || null }, k))
      );
      picker.addEventListener('change', () => this.placeLetter(q.n, picker.value || null, 'dropdown'));
      const kindLabel = isMatching && q.stem ? q.stem.split('\n')[0] : isOrdering ? '段落' : sub === 'heading' ? '小标题' : '空格';
      const hint = review && !hideMarks && mine !== q.answer ? h('span', { class: 'partb-hint' }, `应选 ${q.answer}`) : null;
      const card = this.questionCard(
        q,
        h('div', { class: 'q-head' }, h('span', { class: 'qnum' }, q.n), h('span', { class: 'q-label' }, kindLabel), picker, hint),
        { compact: true }
      );
      if (review) {
        const trans = this.questionTranslation(q);
        if (trans && !editing) card.append(trans);
        if (!editing) card.append(this.explBox(q.n, mine !== q.answer));
      }
      if (review && !editing) card.append(this.noteBox(q));
      column.append(card);
    }
    this.right.append(
      h('div', { class: 'bank-title' }, frozen ? '选项 Options' : '选项 Options · 拖动到空位，或点击选项后再点击空位'),
      tray,
      column
    );
    this.bindSlots();
  }

  bindSlots() {
    for (const slot of $$('.slot', this.root)) {
      const n = Number(slot.dataset.q);
      const info = this.qMap.get(n);
      if (!info) continue;
      const redo = this.partRedoFor(info.part.id);
      const editing = !!(redo && redo.nums.includes(n) && !redo.done);
      this.wireSlot(slot, n, this.isLocked(info.part.id) && !editing);
    }
  }

  /** 一个空位的点击 / 键盘 / 拖放行为；frozen 表示这一篇已交卷，只能围观。 */
  wireSlot(slot, n, frozen) {
    slot.addEventListener('click', (e) => {
      if (e.target.dataset.clear && !frozen) {
        e.stopPropagation();
        this.placeLetter(n, null, 'clear');
        return;
      }
      if (this.heldLetter && !frozen) {
        this.placeLetter(n, this.heldLetter, e.detail === 0 ? 'keyboard' : 'click');
        return;
      }
      if (frozen) this.goto(n);
      else this.slotPicker(slot, n);
    });
    slot.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      slot.click();
    });
    if (frozen) return;
    slot.addEventListener('dragover', (e) => {
      e.preventDefault();
      slot.classList.add('over');
    });
    slot.addEventListener('dragleave', () => slot.classList.remove('over'));
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('over');
      const letter = e.dataTransfer.getData('text/plain');
      if (letter) this.placeLetter(n, letter, 'drag');
    });
  }

  /** 没拿字母时点空位：弹一个小列表挑一个。 */
  slotPicker(slot, n) {
    const info = this.qMap.get(n);
    const group = info.part.group;
    $('.slot-picker')?.remove();
    const avail = Object.keys(group.options).filter(
      (k) => !(info.part.section.subtype === 'ordering' && group.order?.some((o) => o.given === k)) && !this.isExcluded(info.part.id, k)
    );
    const redo = this.partRedoFor(info.part.id);
    const current = redo ? redo.picks[n] : this.a.answers[n];
    const menu = h(
      'div',
      { class: 'slot-picker', role: 'menu' },
      h('div', { class: 'sp-title' }, `第 ${n} 题`),
      avail.map((k) => {
        const text = group.options[k] || '';
        return h(
          'button',
          {
            type: 'button',
            class: current === k ? 'on' : '',
            onclick: () => {
              menu.remove();
              this.placeLetter(n, k, 'picker');
            },
          },
          h('b', {}, k),
          ' ',
          text.slice(0, 48) + (text.length > 48 ? '…' : '')
        );
      }),
      current
        ? h(
            'button',
            {
              type: 'button',
              class: 'sp-clear',
              onclick: () => {
                menu.remove();
                this.placeLetter(n, null, 'clear');
              },
            },
            '清除答案'
          )
        : null
    );
    const { w } = mountMenu(menu);
    const box = slot.getBoundingClientRect();
    menu.style.left = Math.min(Math.max(8, box.left), window.innerWidth - w - 8) + 'px';
    const below = box.bottom + 4;
    menu.style.top = (below + menu.offsetHeight > window.innerHeight - 8 ? Math.max(8, box.top - menu.offsetHeight - 4) : below) + 'px';
    // 点到别处就收起
    const dismiss = (e) => {
      if (menu.contains(e.target)) return;
      menu.remove();
      document.removeEventListener('mousedown', dismiss, true);
    };
    setTimeout(() => document.addEventListener('mousedown', dismiss, true));
    this.goto(n, { land: false });
  }

  /** 新题型只重画两栏，不动底部导航（换字母不该让题号跳）。 */
  refreshPartB() {
    const l = this.left.scrollTop;
    const r = this.right.scrollTop;
    const p = this.currentPart();
    this.hideLocatePill();
    this.clearPassageFlash();
    this.ai?.close();
    this.left.replaceChildren();
    this.right.replaceChildren();
    this.renderPartB(p, this.reviewVisible(p.id));
    this.hl.applyAll(this.root);
    this.left.scrollTop = l;
    this.right.scrollTop = r;
  }

  // ------------------------------------------------------------ 翻译
  renderTranslation(p, review) {
    const g = p.group;
    const order = g.questions.map((q) => q.n);
    let seg = 0;
    const article = this.passagePane(g);
    article.innerHTML = this.passageHtml(g.passage, {
      blank: () => '',
      underline: (t) => {
        const n = order[seg++];
        return `<u class="tr-seg" data-q="${n}"><span class="tr-num" data-hl-skip>(${n})</span>${esc(t)}</u>`;
      },
      zh: review ? this.tr?.partC : null,
    });
    article.addEventListener('click', (e) => {
      const u = e.target.closest('.tr-seg');
      if (u && window.getSelection()?.isCollapsed) this.goto(Number(u.dataset.q));
    });
    this.fillLeft(p, review, [article], { translation: false });

    const redo = this.partRedoFor(p.id);
    const column = h('div', { class: 'qlist' });
    for (const q of g.questions) {
      if (redo && !redo.nums.includes(q.n)) continue; // 只重做某一句时，别的句子不列出来
      const inThis = !!(redo && redo.nums.includes(q.n));
      const redoing = inThis && !redo.done;
      const frozen = this.isLocked(p.id) && !redoing;
      const placeholder = redoing ? '重做：重新译一遍，写完点上面的「完成重做」' : '在此输入中文译文…';
      const field = h('textarea', { class: 'answer-text', rows: 4, placeholder, readonly: frozen || null, 'aria-label': `第 ${q.n} 题译文` });
      field.value = inThis ? redo.texts[q.n] || '' : this.a.answers[q.n] || '';
      const count = () => `${field.value.replace(/\s/g, '').length} 字`;
      const counter = h('span', { class: 'q-meta' }, count());
      field.addEventListener('input', () => {
        counter.textContent = count();
        if (!inThis) {
          this.setAnswer(q.n, field.value);
          return;
        }
        if (!redo.done) redo.texts[q.n] = field.value; // 重做的内容只留在内存里，不写进练习记录
      });
      field.addEventListener('focus', () => this.atQ !== q.n && this.goto(q.n, { land: false }));
      const card = this.questionCard(
        q,
        h('div', { class: 'q-head' }, h('span', { class: 'qnum' }, q.n), h('div', { class: 'q-stem en', dataset: { hl: `q:${q.n}` } }, q.text)),
        field,
        counter
      );
      if (review && !redoing) {
        const one = this.expl.questions?.[q.n] || {};
        card.append(
          h(
            'div',
            { class: 'ref hl-ignore' },
            h('div', { class: 'ref-title' }, '参考译文'),
            h('div', { html: one.ref ? richText(one.ref) : '<p class="muted">参考译文整理中。</p>' })
          ),
          one.analysis
            ? h('details', { class: 'expl', open: true }, h('summary', {}, '解析 · 难点与采分点'), h('div', { dataset: { hl: `x:${q.n}` }, html: richText(one.analysis) }))
            : '',
          this.aiFoot(q.n),
          this.selfScore(q, TRANSLATION_STEPS)
        );
      }
      if (review && !redoing) card.append(this.noteBox(q));
      column.append(card);
    }
    this.right.append(column);
  }

  selfScore(q, choices) {
    const picked = this.a.selfScores[q.n];
    const bar = h('div', { class: 'self-score hl-ignore' }, h('span', {}, '对照参考答案自评：'));
    for (const s of choices) {
      bar.append(
        h(
          'button',
          {
            type: 'button',
            class: classNames('ss', picked === s && 'on'),
            onclick: () => {
              this.a.selfScores[q.n] = s;
              this.save();
              $$('.ss', bar).forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === s));
              this.renderPartBar();
            },
            dataset: { v: s },
          },
          fmtScore(s)
        )
      );
    }
    return bar;
  }

  // ------------------------------------------------------------ 写作
  renderWriting(p, review) {
    const q = p.group.questions[0];
    const prompt = h('div', { class: 'passage prompt', dataset: { hl: `p:${p.group.id}` } });
    prompt.innerHTML = `<p class="prompt-dir hl-ignore">Directions:</p>` + promptText(q.prompt);
    const figures = (q.images || []).map((src) =>
      h(
        'figure',
        { class: 'prompt-fig' },
        h('img', {
          src,
          alt: `第 ${q.n} 题图片`,
          loading: 'lazy',
          onclick: () => modal({ title: '图片', body: h('img', { src, class: 'lightbox', alt: '' }), wide: true, buttons: [] }),
        })
      )
    );
    const promptZh = review ? ((this.tr?.writing || {})[String(q.n)] || '').replace(/^>\s?/gm, '').trim() : '';
    this.left.append(
      prompt,
      promptZh ? h('details', { class: 'p-trans hl-ignore' }, h('summary', {}, '题目译文'), h('div', { class: 'p-trans-body' }, promptZh)) : '',
      ...figures
    );

    const redo = this.partRedoFor(p.id);
    const inThis = !!(redo && redo.nums.includes(q.n));
    const redoing = inThis && !redo.done;
    const frozen = this.isLocked(p.id) && !redoing;
    const placeholder = redoing ? '重做：重新写一遍，写完点上面的「完成重做」' : 'Type your answer here… 在此输入作文';
    const field = h('textarea', { class: 'answer-text essay', placeholder, readonly: frozen || null, spellcheck: 'false', 'aria-label': `第 ${q.n} 题作文` });
    field.value = inThis ? redo.texts[q.n] || '' : this.a.answers[q.n] || '';
    const wanted = q.score === 10 ? '约 100 词' : '160–200 词';
    const words = h('div', { class: 'word-count' }, `Words: ${countWords(field.value)}`, h('span', { class: 'muted' }, ` · 要求 ${wanted}`));
    field.addEventListener('input', () => {
      words.firstChild.textContent = `Words: ${countWords(field.value)}`;
      if (!inThis) {
        this.setAnswer(q.n, field.value);
        return;
      }
      if (!redo.done) redo.texts[q.n] = field.value;
    });
    field.addEventListener('focus', () => this.atQ !== q.n && this.goto(q.n, { land: false }));
    const card = this.questionCard(
      q,
      h('div', { class: 'q-head' }, h('span', { class: 'qnum' }, q.n), h('span', { class: 'q-label' }, p.cn)),
      field,
      words,
      { writing: true }
    );
    if (review && !redoing) {
      const one = this.expl.questions?.[q.n] || {};
      card.append(
        one.analysis
          ? h('details', { class: 'expl', open: true }, h('summary', {}, '审题与写作思路'), h('div', { dataset: { hl: `x:${q.n}` }, html: richText(one.analysis) }))
          : '',
        this.aiFoot(q.n),
        h(
          'div',
          { class: 'ref hl-ignore' },
          h('div', { class: 'ref-title' }, `参考范文${one.sample ? `（${countWords(one.sample)} 词）` : ''}`),
          h('div', { class: 'sample', html: one.sample ? richText(one.sample) : '<p class="muted">范文整理中。</p>' })
        ),
        this.writingScore(q)
      );
    }
    if (review && !redoing) card.append(this.noteBox(q));
    this.right.append(card);
  }

  writingScore(q) {
    const rows = WRITING_BAND_ROWS[q.score] || WRITING_BAND_ROWS[20];
    const picked = this.a.selfScores[q.n];
    const picker = h('select', { 'aria-label': '自评分数' }, h('option', { value: '' }, '— 自评分数 —'));
    for (let score = q.score; score >= 0; score--) {
      const band = rows.find(([lo, hi]) => score >= lo && score <= hi);
      const short = band ? band[2].split('：')[0] : '';
      picker.append(h('option', { value: score, selected: picked === score || null }, `${score} 分 · ${short}`));
    }
    picker.addEventListener('change', () => {
      if (picker.value === '') delete this.a.selfScores[q.n];
      else this.a.selfScores[q.n] = Number(picker.value);
      this.save();
      this.renderPartBar();
    });
    return h(
      'div',
      { class: 'self-score writing hl-ignore' },
      h('div', {}, h('span', {}, '对照评分标准自评：'), picker),
      h(
        'ul',
        { class: 'bands' },
        rows.map(([lo, hi, desc]) => h('li', {}, h('b', {}, lo === hi ? `${lo} 分` : `${lo}–${hi} 分`), ' ', desc))
      )
    );
  }
  // ------------------------------------------------------------ 左栏排版
  /** 左栏统一排版：回顾时上方加大意、下面加全文译文，中间是正文节点。 */
  fillLeft(part, review, body, { translation = true } = {}) {
    const nodes = [];
    if (review) nodes.push(this.summaryBox(part) || '');
    nodes.push(...body);
    if (review && translation) nodes.push(this.passageTranslation(part.group.id) || '');
    this.left.append(...nodes);
  }

  // ------------------------------------------------------------ 提交 / 交卷
  async submitPart(partId) {
    const part = this.parts.find((x) => x.id === partId);
    const unit = this.unitName(part);
    const nums = part.qNums;
    const unanswered = nums.filter((n) => !isAnswered(this.a.answers[n]));
    const range = nums.length > 1 ? `–${nums[nums.length - 1]}` : '';
    const body = h(
      'div',
      {},
      h(
        'p',
        {},
        `确定提交「${unit}」吗？只提交第 ${nums[0]}${range} 题，其他部分不受影响；提交后这部分答案将被锁定${settings.get().instantFeedback ? '，并立即显示批改结果与解析' : ''}。`
      ),
      unanswered.length
        ? h('p', { class: 'warn-text' }, `还有 ${unanswered.length} 题未作答：${unanswered.join('、')}`)
        : h('p', { class: 'ok-text' }, '这部分已全部作答。')
    );
    const ok = await modal({ title: `提交 · ${unit}`, body, buttons: [{ label: '继续作答', value: false }, { label: '确认提交', value: true, primary: true }] });
    if (!ok) return;
    this.doSubmit(partId);
    const g = gradePart(this.paper, this.a, partId);
    if (settings.get().instantFeedback) {
      toast(g.objective ? `${unit}：${g.correct}/${g.total} 正确，得分 ${fmtScore(g.score)} / ${fmtScore(g.max)}` : `${unit} 已提交，请对照参考答案自评`, 'ok', 4500);
    } else {
      toast(`${unit} 已提交`, 'ok');
    }
    if (this.parts.every((x) => this.isLocked(x.id))) {
      this.finish();
      const go = await modal({ title: '全部题目已提交', body: '<p>本次练习的所有部分均已提交。</p>', buttons: [{ label: '留在此页回顾', value: false }, { label: '查看成绩报告', value: true, primary: true }] });
      if (go) {
        location.hash = `#/result/${this.a.id}`;
        return;
      }
    }
    this.refreshPart();
  }

  /** 锁定一个大题：记下交卷时刻、用时、自动/手动，以及这一篇的阅读用时。 */
  doSubmit(partId, auto = false) {
    if (this.isLocked(partId)) return;
    const readingSeconds = this.tracker.complete(partId);
    const g = gradePart(this.paper, this.a, partId);
    this.a.submitted[partId] = {
      at: Date.now(),
      elapsed: Math.round(this.elapsedNow()),
      auto,
      score: g.score,
      max: g.max,
      ...(readingSeconds == null ? {} : { readingSeconds }),
    };
    this.recordActivity('part_submit', { partId, auto, readingSeconds, phase: 'answer' });
    this.save(true);
  }

  finish() {
    if (this.a.status === 'finished') return;
    this.stopTimer(true);
    this.a.status = 'finished';
    this.a.finishedAt = Date.now();
    this.a.elapsed = Math.min(this.a.elapsed || 0, this.a.timeLimit || Infinity);
    const sum = summarize(this.paper, this.a);
    this.a.result = { objScore: sum.objScore, objMax: sum.objMax, max: sum.max };
    this.save(true);
  }

  async finishAll() {
    const pending = this.parts.filter((part) => !this.isLocked(part.id));
    const unanswered = pending.flatMap((part) => part.qNums).filter((n) => !isAnswered(this.a.answers[n]));
    const body = h(
      'div',
      {},
      h('p', {}, pending.length ? `将一并提交以下未提交的部分：${pending.map((part) => this.unitName(part)).join('、')}。` : '所有部分均已提交。'),
      unanswered.length
        ? h('p', { class: 'warn-text' }, `仍有 ${unanswered.length} 题未作答：${unanswered.slice(0, 30).join('、')}${unanswered.length > 30 ? '…' : ''}`)
        : null,
      h('p', { class: 'muted' }, '交卷后将结束计时并生成成绩报告。')
    );
    const ok = await modal({ title: '交卷', body, buttons: [{ label: '继续作答', value: false }, { label: '确认交卷', value: true, primary: true }] });
    if (!ok) return;
    for (const part of pending) this.doSubmit(part.id);
    this.finish();
    location.hash = `#/result/${this.a.id}`;
  }

  /** 离开考试页：没交卷先确认一次，然后跳到 target。 */
  async leave(target) {
    if (!this.finished) {
      const ok = await modal({
        title: '退出考试',
        body: '<p>作答进度与计时已保存，可在首页「继续作答」。确定退出吗？</p>',
        buttons: [{ label: '取消', value: false }, { label: '保存并退出', value: true, primary: true }],
      });
      if (!ok) return;
    }
    location.hash = target;
  }

  /** 顶栏「首页」：回站点的第一个页面。 */
  exit() {
    return this.leave('#/');
  }

  /** 顶栏「返回」（只在从错题本进来时出现）：回这一年的错题清单。 */
  exitToWrong() {
    return this.leave(this.wrongBackTarget());
  }

  // ------------------------------------------------------------ 查词 / 生词
  dictSource() {
    const part = this.currentPart();
    const where = part ? part.cn : '';
    const q = this.atQ;
    return `${this.paper.year} 年${where ? ` · ${where}` : ''}${q != null ? ` · 第 ${q} 题` : ''}`;
  }

  async dictLookup(text, rect, info) {
    const sentence = this.hl?.sentenceFor(info) || String(text || '').trim();
    const source = this.dictSource();
    showCard({ ok: false, word: String(text || '').trim(), reason: 'loading' }, { sentence, source, rect });
    const dict = await loadDict();
    if (!dict) {
      toast('离线词典没有加载成功，请刷新页面再试', 'err', 3200);
      return;
    }
    showCard(lookup(text), { sentence, source, rect });
  }

  /** 在「单词突围」词库里搜这个词，把第一条结果连同巧记、词根词缀、例句显示成查词卡。 */
  async dictBt(text, rect, info) {
    const word = String(text || '').trim();
    if (!word) return;
    const sentence = this.hl?.sentenceFor(info) || word;
    const source = this.dictSource();
    showCard({ ok: false, word, reason: 'bt-loading' }, { sentence, source, rect });
    let result;
    try {
      const response = await fetch(`/api/danci-word?word=${encodeURIComponent(word)}`, { cache: 'no-store' });
      result = await response.json();
    } catch (err) {
      result = { ok: false, error: `连不上本地网站服务（${err && err.message ? err.message : err}），请确认用「一键启动网站」打开` };
    }
    if (result && result.ok) showBtCard(result, { sentence, source, rect });
    else showCard({ ok: false, word, reason: 'bt-error', error: (result && result.error) || '查词失败' }, { sentence, source, rect });
  }

  async dictAdd(text, rect, info) {
    const word = String(text || '').trim();
    if (!word) return;
    if (wordbook.has(word)) {
      toast(`「${word}」已经在生词本里了`, 'info', 2000);
      return;
    }
    const sentence = this.hl?.sentenceFor(info) || word;
    const source = this.dictSource();
    const dict = await loadDict();
    const result = dict ? lookup(text) : { ok: false, word, reason: 'missing' };
    if (!result.ok) {
      showCard(result, { sentence, source, rect });
      return;
    }
    addWord({ w: result.word, p: result.phonetic || '', d: result.defs || '', pos: result.pos || '', s: sentence, src: source, t: Date.now() });
  }

  // ------------------------------------------------------------ 已隐藏的标记
  /** 目前藏起来的标记（高亮 / 笔记 / 长难句、定位句 A/B、生词）。 */
  hiddenItems() {
    const items = [];
    for (const list of Object.values(this.a.highlights || {})) {
      for (const rec of list) {
        if (!rec.hidden) continue;
        const kind = rec.note != null ? '笔记' : rec.long ? '长难句' : '高亮';
        items.push({ type: 'hl', id: rec.id, label: `${kind}：${String(rec.text || '').slice(0, 26)}` });
      }
    }
    for (const [kind, map] of [
      ['mine', this.a.locate],
      ['correct', this.a.locateReview],
    ]) {
      for (const [qn, loc] of Object.entries(map || {})) {
        if (!loc || !loc.hidden) continue;
        items.push({
          type: 'locate',
          kind,
          qn: Number(qn),
          label: `${kind === 'correct' ? '正确的定位句' : '定位句'}（第 ${qn} 题）：${String(loc.text || '').slice(0, 22)}`,
        });
      }
    }
    for (const word of hiddenWordList()) items.push({ type: 'word', word, label: `生词：${word}` });
    return items;
  }

  restoreHidden(item) {
    if (item.type === 'hl') {
      // 直接改数据，不要求「这个标记的容器此刻正好在页面上」：
      // 左栏只渲染当前这一篇，文章高亮、解析里的标记、AI 面板里的标记多半不在，
      // 以前只调 setHidden——找不到容器就什么都不做，于是「已隐藏 1」怎么点都退不掉。
      let touched = false;
      for (const key of Object.keys(this.a.highlights || {})) {
        const list = this.a.highlights[key] || [];
        if (!list.some((r) => r.id === item.id && r.hidden)) continue;
        this.a.highlights[key] = list.map((r) => (r.id === item.id ? { ...r, hidden: false } : r));
        touched = true;
      }
      if (touched) {
        this.hl?.reflow(); // 在页面上的就地重画；不在的等切到那一篇时再画
        this.save();
      }
    } else if (item.type === 'locate') {
      const map = this.locateMap(item.kind);
      if (map[item.qn]) map[item.qn] = { ...map[item.qn], hidden: false };
      this.refreshLocateMarks();
      this.save();
    } else if (item.type === 'word') {
      unhideWord(item.word);
    }
    this.syncHiddenBtn();
  }

  syncHiddenBtn() {
    if (!this.hiddenBtn) return;
    const count = this.hiddenItems().length;
    this.hiddenBtn.textContent = `已隐藏 ${count}`;
    this.hiddenBtn.style.display = count ? '' : 'none';
  }

  /** 「已隐藏」面板：把藏起来的标记列出来，点「显示」放回来。 */
  openHiddenPanel() {
    document.querySelector('.modal-wrap.hidden-panel')?.remove();
    const list = h('div', { class: 'hidden-list' });
    const fill = () => {
      const items = this.hiddenItems();
      const rows = items.length
        ? items.map((item) =>
            h(
              'div',
              { class: 'hidden-row' },
              h('span', { class: 'hidden-label' }, item.label),
              h(
                'button',
                {
                  class: 'dict-btn',
                  type: 'button',
                  onclick: () => {
                    this.restoreHidden(item);
                    fill();
                  },
                },
                '显示'
              )
            )
          )
        : [h('p', { class: 'muted' }, '没有隐藏的标记。')];
      list.replaceChildren(...rows);
    };
    const wrap = h(
      'div',
      { class: 'modal-wrap hidden-panel' },
      h(
        'div',
        { class: 'modal', role: 'dialog', 'aria-label': '已隐藏的标记' },
        h('div', { class: 'modal-head' }, h('h2', {}, '已隐藏的标记'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': '关闭', onclick: () => wrap.remove() }, '✕')),
        h('div', { class: 'modal-body' }, list),
        h(
          'div',
          { class: 'modal-foot' },
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                for (const item of this.hiddenItems()) this.restoreHidden(item);
                fill();
              },
            },
            '全部显示'
          ),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => wrap.remove() }, '关闭')
        )
      )
    );
    document.getElementById('overlay-root').append(wrap);
    fill();
  }
}
// ============================================================ 顶栏小按钮
/** 顶栏 / 工具栏里的一个按钮（统一 class=tool、type=button）；title 不给就不写属性。 */
function toolButton(label, onclick, title) {
  return h('button', { class: 'tool', type: 'button', title, onclick }, label);
}

/** 文章正文里的下划线（翻译的划线句、阅读的划线词都用它）。 */
function underlineMark(t) {
  return `<u class="u-mark">${esc(t)}</u>`;
}

/** 翻译题的自评档位（半分一档，满分 2 分）。 */
const TRANSLATION_STEPS = [0, 0.5, 1, 1.5, 2];

/** 计时器每隔这么久跳一次（毫秒）；真正落盘是每 5 秒一次。 */
const TICK_MS = 500;

/** 指针事件发生时，选区是不是落在这个元素里面（在文字上拖选时别当成点击）。 */
function selectionInside(el) {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && el.contains(sel.anchorNode);
}

/** 把弹出菜单挂到 body 上，并返回它的宽高（挂上去才量得准）。 */
function mountMenu(menu) {
  document.body.append(menu);
  return { w: menu.offsetWidth, hgt: menu.offsetHeight };
}

// ============================================================ 解析正文分段
/**
 * 把解析正文按「句意 / 解析 / 排除 / 定位 …」这类小标题切成独立小节。
 * 只重组结构，不改写、不删减任何文字；识别不到两个以上小标题时保持原样。
 */
function splitExplSections(root) {
  // 1) 先把 <br> 拆成独立块，方便按块识别标题
  for (const br of [...root.querySelectorAll('br')]) {
    const block = br.parentElement;
    if (!block || block === root || !block.parentElement) continue;
    const frag = document.createDocumentFragment();
    let cur = block.cloneNode(false);
    let node = block.firstChild;
    while (node) {
      const next = node.nextSibling;
      if (node === br) {
        if (cur.childNodes.length) frag.append(cur);
        cur = block.cloneNode(false);
      } else {
        cur.append(node);
      }
      node = next;
    }
    if (cur.childNodes.length) frag.append(cur);
    block.replaceWith(frag);
  }

  // 2) 每个块的第一个元素如果是小标题（*标签* 或 **标签**：），摘出来
  const takeLabel = (el) => {
    const first = el.firstElementChild;
    if (!first) return '';
    const isChip = first.classList && first.classList.contains('tag');
    const isBold = first.tagName === 'B';
    if (!isChip && !isBold) return '';
    const text = first.textContent.replace(/[：:]\s*$/, '').trim();
    if (!text || text.length > 8) return '';
    first.remove();
    // 去掉紧跟在标题后面的冒号、句号、逗号等顿出的标点（「答案 E。……」常见）
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const firstText = walker.nextNode();
    if (firstText) firstText.textContent = firstText.textContent.replace(/^[\s：:。．.，,、]+/, '');
    if (!el.textContent.trim()) return text;
    return text;
  };

  const sections = [];
  let cur = null;
  for (const block of [...root.children]) {
    const label = takeLabel(block);
    if (label) {
      cur = { label, nodes: [block] };
      sections.push(cur);
    } else if (cur) {
      cur.nodes.push(block);
    } else {
      cur = { label: '', nodes: [block] };
      sections.push(cur);
    }
  }
  const labelled = sections.filter((sec) => sec.label);
  // 「答案 X」即使只有一段也要留下：它是这段解析的结论，不能因为不够两段就丢掉
  const keepAnswer = labelled.length === 1 && /^答案/.test(labelled[0].label);
  if (labelled.length < 2 && !keepAnswer) return;

  root.textContent = '';
  for (const sec of sections) {
    if (!sec.nodes.length && !sec.label) continue;
    const body = sec.label === '排除' ? buildExcludeChips(sec.nodes) || sec.nodes : sec.nodes;
    root.append(h('section', { class: 'expl-sec' }, sec.label ? h('h4', { class: 'expl-sec-title' }, sec.label) : null, h('div', { class: 'expl-sec-body' }, body)));
  }
}

/**
 * 「排除」段：把 A/B/C 各自的说明拆成独立圆角小卡片。只做切分，不改文字。
 * 每条都必须以选项字母开头才算「分项说明」；否则（整段论述）原样排版，免得把句子切碎。
 */
function buildExcludeChips(nodes) {
  const text = nodes.map((n) => n.textContent).join('').trim();
  if (!text) return null;
  const parts = text
    .split(/[；;]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  // 每条都得像「A …」「A、B …」这样的分项说明；否则整段排版，不硬切
  if (!parts.every((p) => /^[A-D](?![A-Za-z])/.test(p))) return null;
  return h(
    'div',
    { class: 'expl-chips' },
    parts.map((part) => h('span', { class: 'expl-chip' }, part))
  );
}

// ============================================================ 文本归一化 / 引文定位
/**
 * 单个字符的归一化（长度尽量保持 1:1，方便把命中位置换算回原文偏移）：
 * 弯引号 / 破折号 / 省略号 / 各种空格统一成 ASCII，零宽字符直接丢掉。
 */
function normChar(ch) {
  if (ch === '\u2018' || ch === '\u2019') return "'";
  if (ch === '\u201c' || ch === '\u201d') return '"';
  if (ch === '\u2013' || ch === '\u2014' || ch === '\u2212') return '-';
  if (ch === '\u2026') return '...';
  if ('\u00a0\u2007\u2009\u202f\u3000'.includes(ch)) return ' ';
  if ('\u200b\u200c\u200d\ufeff'.includes(ch)) return '';
  return ch;
}

/** 整串归一化：小写、折叠空白、去首尾空格。 */
function normString(text) {
  const s = String(text || '');
  let out = '';
  for (const ch of s) {
    const c = normChar(ch);
    if (!c) continue;
    if (/\s/.test(c)) {
      if (!out || out.endsWith(' ')) continue;
      out += ' ';
      continue;
    }
    out += c.toLowerCase();
  }
  return out.replace(/^\.{3}\s*/, '').trim();
}

/**
 * 从选区里挑出「英文那一段」：解析常写成「The likely explanation is … 罗马人仓促撤离」，
 * 中文、全角标点都当分隔符，取最长的、至少两个英文单词的一段。
 */
function englishFragment(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const runs = s.split(/[^A-Za-z0-9'’\-–—.,;:!?"“”()\/%\s…]+/);
  let best = '';
  for (const run of runs) {
    const t = run.trim();
    if ((t.match(/[A-Za-z]{2,}/g) || []).length < 2) continue;
    if (t.length > best.length) best = t;
  }
  if (!best) return '';
  return best
    .replace(/^[\s.,;:!?"'()\-\/…]+/, '')
    .replace(/[\s.,;:!?"'()\-\/…]+$/, '')
    .trim();
}

/** 两组词里最长的连续相同片段，返回 {i, j, len}（i 是 needle 里的起点，j 是原文里的起点）。 */
function longestWordRun(needle, block) {
  let best = { i: 0, j: 0, len: 0 };
  let prev = new Array(block.length + 1).fill(0);
  for (let i = 1; i <= needle.length; i++) {
    const cur = new Array(block.length + 1).fill(0);
    for (let j = 1; j <= block.length; j++) {
      if (needle[i - 1] !== block[j - 1]) continue;
      cur[j] = prev[j - 1] + 1;
      if (cur[j] > best.len) best = { i: i - cur[j], j: j - cur[j], len: cur[j] };
    }
    prev = cur;
  }
  return best;
}

/** 几个（可能分行的）mark 的外接矩形：滚动判断用。 */
function unionClientRect(list) {
  const rects = (list || []).filter((r) => r && (r.width || r.height));
  if (!rects.length) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  const top = Math.min(...rects.map((r) => r.top));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  const left = Math.min(...rects.map((r) => r.left));
  const right = Math.max(...rects.map((r) => r.right));
  return { top, bottom, left, right, width: right - left, height: bottom - top };
}
