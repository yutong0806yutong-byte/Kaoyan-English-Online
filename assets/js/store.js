// 本地存档层：练习记录、错题留痕、生词本、设置。
// 一律走 localStorage（命名空间 kyen1:），不可用时退回内存副本，页面照常能跑。

const NS = 'kyen1:';
const memory = new Map();

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return memory.has(key) ? memory.get(key) : fallback;
    }
  },
  put(key, value) {
    memory.set(key, value);
    try {
      localStorage.setItem(NS + key, JSON.stringify(value));
    } catch {
      // 隐私模式或配额满：内存里还有一份，不影响当前这一轮使用
    }
  },
  drop(key) {
    memory.delete(key);
    try {
      localStorage.removeItem(NS + key);
    } catch {
      // 忽略
    }
  },
};

/** 通知磁盘备份那边「数据变了」。 */
function ping() {
  try {
    window.dispatchEvent(new Event('kyen:change'));
  } catch {
    // 没有 window 时（测试环境）忽略
  }
}

export const DEFAULT_SETTINGS = {
  fontSize: 'm', // s | m | l | xl
  theme: 'auto', // light | dark | auto（跟随系统）
  showTimer: true,
  instantFeedback: true, // 提交某个部分后立刻给答案和解析
  candidate: '',
};

function systemPrefersDark() {
  try {
    return !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export const settings = {
  get() {
    const saved = store.get('settings', {}) || {};
    const merged = Object.assign({}, DEFAULT_SETTINGS, saved);
    // 旧版的「配色」偏好迁移成主题
    if (!saved.theme && saved.contrast) merged.theme = saved.contrast === 'standard' ? 'light' : 'dark';
    return merged;
  },
  set(patch) {
    const merged = Object.assign(settings.get(), patch);
    store.put('settings', merged);
    applySettings(merged);
    ping();
    return merged;
  },
};

export function applySettings(current = settings.get()) {
  const root = document.documentElement;
  root.dataset.font = current.fontSize;
  const theme = current.theme;
  root.dataset.theme = theme === 'dark' || theme === 'light' ? theme : systemPrefersDark() ? 'dark' : 'light';
}

/** 「跟随系统」时，系统深浅色切换要跟着变。 */
export function watchSystemTheme() {
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((settings.get().theme || 'auto') === 'auto') applySettings();
    });
  } catch {
    // 老浏览器没有 matchMedia，就不跟随了
  }
}

/** 这次练习「算哪天的」：交卷了用交卷时间，否则用开始时间。 */
export function practiceTime(attempt) {
  return attempt.finishedAt || attempt.startedAt || attempt.createdAt || 0;
}

/** 练习记录列表的排序偏好（time|year|score + asc|desc），纯界面状态。 */
export function getHistorySort() {
  return String(store.get('history-sort', '') || '');
}

export function setHistorySort(value) {
  store.put('history-sort', String(value || ''));
}

export const attempts = {
  list() {
    const ids = store.get('attempt-ids', []);
    return ids.map((id) => store.get(`attempt:${id}`, null)).filter(Boolean);
  },
  get(id) {
    return store.get(`attempt:${id}`, null);
  },
  save(attempt) {
    attempt.updatedAt = Date.now();
    store.put(`attempt:${attempt.id}`, attempt);
    const ids = store.get('attempt-ids', []);
    if (!ids.includes(attempt.id)) {
      ids.unshift(attempt.id);
      store.put('attempt-ids', ids);
    }
    ping();
  },
  remove(id) {
    store.drop(`attempt:${id}`);
    store.drop(`review:${id}`); // 「上次看到哪一题」跟着一起清
    store.put('attempt-ids', store.get('attempt-ids', []).filter((x) => x !== id));
    ping();
  },
};

/**
 * 错题本留痕：按「年份:题号」记，和某一次练习解耦——换一条练习记录也照样认得这道题。
 * 只存三样：回顾时间点、重做结果、是否已掌握。
 */
const MISTAKE_LIMIT = 200;

function emptyMistake() {
  return { reviews: [], redos: [], mastered: false, masteredAt: 0 };
}

function allMistakes() {
  const raw = store.get('mistakes', {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function mistakeKey(paperId, n) {
  return `${paperId}:${n}`;
}

function mistakeOf(paperId, n) {
  const raw = allMistakes()[mistakeKey(paperId, n)] || {};
  return Object.assign(emptyMistake(), raw, {
    reviews: Array.isArray(raw.reviews) ? raw.reviews : [],
    redos: Array.isArray(raw.redos) ? raw.redos : [],
  });
}

function commitMistake(key, value) {
  const all = allMistakes();
  all[key] = value;
  store.put('mistakes', all);
  ping();
  return value;
}

export const mistakes = {
  all: allMistakes,
  get(paperId, n) {
    return allMistakes()[mistakeKey(paperId, n)] || null;
  },
  /** 记一次「这题回顾过了」。 */
  review(paperId, n) {
    const cur = mistakeOf(paperId, n);
    const at = Date.now();
    const reviews = [...cur.reviews, at].slice(-MISTAKE_LIMIT);
    commitMistake(mistakeKey(paperId, n), Object.assign({}, cur, { reviews }));
    return { count: reviews.length, at };
  },
  /** 撤销上一次回顾（点错了）。 */
  undoReview(paperId, n) {
    const cur = mistakeOf(paperId, n);
    if (!cur.reviews.length) return { count: 0, at: 0 };
    const reviews = cur.reviews.slice(0, -1);
    commitMistake(mistakeKey(paperId, n), Object.assign({}, cur, { reviews }));
    return { count: reviews.length, at: reviews[reviews.length - 1] || 0 };
  },
  /** 记一次重做：选了什么、对不对（翻译/写作没有唯一答案，ok 记 null）。 */
  redo(paperId, n, { pick, answer, written }) {
    const cur = mistakeOf(paperId, n);
    const chosen = String(pick || '');
    const entry = { at: Date.now(), pick: chosen, ok: written ? null : chosen === String(answer || '') };
    const redos = [...cur.redos, entry].slice(-MISTAKE_LIMIT);
    commitMistake(mistakeKey(paperId, n), Object.assign({}, cur, { redos }));
    return { count: redos.length, ok: entry.ok, okCount: redos.filter((r) => r.ok === true).length };
  },
  /** 标记「已掌握」，之后不出现在待掌握里（可恢复）。 */
  setMastered(paperId, n, on) {
    const cur = mistakeOf(paperId, n);
    const next = Object.assign({}, cur, { mastered: !!on, masteredAt: on ? Date.now() : 0 });
    commitMistake(mistakeKey(paperId, n), next);
    return next;
  },
};

/** 生词本：全局一份，不按年份分。 */
const WORD_LIMIT = 3000;

function sameWord(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

export const wordbook = {
  list() {
    const raw = store.get('wordbook', []);
    return Array.isArray(raw) ? raw.filter((x) => x && x.w) : [];
  },
  has(word) {
    const key = String(word || '').trim().toLowerCase();
    if (!key) return false;
    return wordbook.list().some((x) => sameWord(x.w, key));
  },
  add(entry) {
    const list = wordbook.list();
    const word = String(entry.w || '').trim();
    if (!word || list.some((x) => sameWord(x.w, word))) return null;
    const record = Object.assign({}, entry, {
      id: `w_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      w: word,
    });
    list.unshift(record);
    store.put('wordbook', list.slice(0, WORD_LIMIT));
    store.put('wordbook-touched', true);
    ping();
    return record;
  },
  remove(id) {
    const list = wordbook.list();
    const left = list.filter((x) => x.id !== id);
    if (left.length === list.length) return false;
    store.put('wordbook', left);
    store.put('wordbook-touched', true);
    ping();
    return true;
  },
  /** 批量删除：一次写入、一次通知。 */
  removeMany(ids) {
    const doomed = new Set(ids || []);
    const list = wordbook.list();
    const left = list.filter((x) => !doomed.has(x.id));
    const removed = list.length - left.length;
    if (!removed) return 0;
    store.put('wordbook', left);
    store.put('wordbook-touched', true);
    ping();
    return removed;
  },
};

/** 这台浏览器动过生词本没有：动过就别再从磁盘恢复，免得删掉的词又冒出来。 */
export function wordbookTouched() {
  return store.get('wordbook-touched', false) === true;
}

export function exportAll() {
  return {
    version: 2,
    exportedAt: Date.now(),
    settings: settings.get(),
    attempts: attempts.list(),
    wordbook: wordbook.list(),
    mistakes: mistakes.all(),
  };
}

export function importAll(data) {
  if (!data || !Array.isArray(data.attempts)) throw new Error('文件格式不正确');
  let restored = 0;
  for (const attempt of data.attempts) {
    if (attempt && attempt.id && attempt.paperId) {
      attempts.save(attempt);
      restored += 1;
    }
  }
  if (Array.isArray(data.wordbook) && data.wordbook.length) {
    const have = new Set(wordbook.list().map((x) => String(x.w || '').toLowerCase()));
    for (const entry of data.wordbook) {
      if (entry && entry.w && !have.has(String(entry.w).toLowerCase())) wordbook.add(entry);
    }
  }
  mergeMistakes(data.mistakes);
  if (data.settings) settings.set(data.settings);
  return restored;
}

/** 备份里的留痕并进本地：同一道题按时间合并，谁都不覆盖谁。 */
function mergeMistakes(incoming) {
  if (!incoming || typeof incoming !== 'object') return 0;
  const base = mistakes.all();
  let touched = 0;
  for (const [key, raw] of Object.entries(incoming)) {
    if (!raw || typeof raw !== 'object' || !/^\d+:\d+$/.test(key)) continue;
    const mine = Object.assign(emptyMistake(), base[key] || {});
    const reviews = [...new Set([...(mine.reviews || []), ...(raw.reviews || [])].filter((x) => typeof x === 'number'))].sort(
      (a, b) => a - b
    );
    const redos = Array.isArray(mine.redos) ? [...mine.redos] : [];
    for (const item of raw.redos || []) {
      if (!item || typeof item.at !== 'number') continue;
      if (!redos.some((x) => x.at === item.at)) redos.push(item);
    }
    redos.sort((a, b) => a.at - b.at);
    const masteredAt = Math.max(Number(mine.masteredAt) || 0, Number(raw.masteredAt) || 0);
    base[key] = {
      reviews,
      redos: redos.slice(-MISTAKE_LIMIT),
      mastered: !!(mine.mastered || raw.mastered),
      masteredAt,
    };
    touched += 1;
  }
  if (touched) {
    store.put('mistakes', base);
    ping();
  }
  return touched;
}
