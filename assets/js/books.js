// 长难句本 / 笔记本：把各份做题记录里标过的长难句、写过的笔记汇总到一起。
//
// 数据来源和自动同步到 Obsidian 的那套完全一致（obsidian_sync.py 的
// collect_long_sentences / collect_notes）：
//   长难句 = attempt.highlights 里 rec.long === true 的记录，rec.text 是句子，rec.part 是题型 id；
//   笔记   = attempt.highlights 里 rec.note 非空的记录，容器 key 决定位置：
//            q:<题号> / o:<题号>:<选项> / p:<题型> / x:<题号>（解析）/ ai:q:<年份>:<题号>（AI 面板）。
// 两个本子读的都是同一份浏览器记录，删掉标记或笔记，这里就跟着少一条。

import { h, fmtDate, modal } from './util.js';
import { attempts, practiceTime } from './store.js';
import { page } from './shell.js';
import { loadPaper } from './data.js';
import { AIDrawer } from './ai.js';

const PART_LABELS = {
  cloze: '完形填空',
  text1: '阅读 Text 1',
  text2: '阅读 Text 2',
  text3: '阅读 Text 3',
  text4: '阅读 Text 4',
  partB: '新题型',
  partC: '翻译',
  writingA: '小作文',
  writingB: '大作文',
};

/** 题型 id → 中文名（p: 开头的容器 key 也认）。 */
export function partLabel(id) {
  return PART_LABELS[partId(id)] || '';
}

/** 容器 key / 记录里的 part 都可能是 p:text1 这种，统一成 text1。 */
function partId(raw) {
  return String(raw || '').replace(/^(p:|q:)/, '');
}

/** 高亮容器的 key → 这条笔记在试卷上的位置（和同步到 Obsidian 的写法一致）。 */
export function noteWhere(key) {
  const parts = String(key || '').split(':');
  const kind = parts[0] || '';
  if (kind === 'ai') {
    const m = /^q:\d+:(\d+)$/.exec(parts.slice(1).join(':'));
    return m ? `第 ${m[1]} 题 · AI 助手` : 'AI 助手';
  }
  if (kind === 'q' && parts[1]) return `第 ${parts[1]} 题`;
  if (kind === 'x' && parts[1]) return `第 ${parts[1]} 题 · 解析`;
  if (kind === 'o' && parts[2]) return `${/^\d+$/.test(parts[1]) ? `第 ${parts[1]} 题` : '新题型'} · 选项 ${parts[2]}`;
  if (kind === 'p' && parts[1]) return PART_LABELS[parts[1]] || parts[1];
  return String(key || '');
}

const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** 遍历所有记录里的标记（隐藏的不算：用户已经把它藏起来了）。 */
function eachMark(fn) {
  const list = attempts.list().sort((a, b) => practiceTime(b) - practiceTime(a));
  for (const a of list) {
    const marks = a.highlights;
    if (!marks || typeof marks !== 'object') continue;
    for (const key of Object.keys(marks)) {
      for (const rec of marks[key] || []) {
        if (!rec || rec.hidden) continue;
        fn({ a, key, rec });
      }
    }
  }
}

/** 所有标过的长难句：同一句（不分大小写、不看空白）只留一条，记下标过几次。 */
export function collectLongs() {
  const byText = new Map();
  eachMark(({ a, key, rec }) => {
    if (!rec.long) return;
    const text = clean(rec.text);
    if (!text) return;
    const id = text.toLowerCase();
    const next = {
      text,
      year: String(a.paperId || ''),
      part: rec.part || key,
      q: rec.q != null ? rec.q : null,
      at: practiceTime(a),
      attemptId: a.id,
      times: 1,
    };
    const prev = byText.get(id);
    if (!prev) {
      byText.set(id, next);
      return;
    }
    prev.times += 1;
    if (next.at > prev.at) {
      prev.at = next.at;
      prev.year = next.year;
      prev.part = next.part;
      prev.q = next.q;
      prev.attemptId = next.attemptId;
    }
  });
  return [...byText.values()].sort((x, y) => y.at - x.at);
}

/** 所有写过的划词笔记（位置 + 原句 + 笔记内容）。 */
export function collectNotes() {
  const out = [];
  eachMark(({ a, key, rec }) => {
    const note = String(rec.note ?? '').trim();
    if (!note) return;
    out.push({
      where: noteWhere(key),
      quote: clean(rec.text),
      note,
      year: String(a.paperId || ''),
      at: practiceTime(a),
    });
  });
  return out.sort((x, y) => y.at - x.at);
}

/* ------------------------------------------------------------------ 问 AI */

// 只给「给看释义的那一版」用：做题、重做那两个弹窗里没有这颗按钮。
const passageCache = new Map();

/** 这一篇的原文段落（只在点「问 AI」时现取，用来说明这句在哪一段里；data.js 自己也会缓存文件）。 */
async function passageOf(year, part) {
  const key = `${year}:${part}`;
  if (passageCache.has(key)) return passageCache.get(key);
  let value = null;
  try {
    const paper = await loadPaper(year);
    const group = ((paper && paper.sections) || []).flatMap((s) => s.groups || []).find((g) => g.id === part);
    const paras = group && Array.isArray(group.passage) ? group.passage.map((x) => String(x)) : null;
    if (paras && paras.length) value = { paras };
  } catch {
    value = null;
  }
  passageCache.set(key, value);
  return value;
}

const normText = (text) =>
  String(text || '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** 这句落在第几段（0 起的下标，找不到是 -1）。先整句比，再退到句子开头一段。 */
function paragraphIndex(paras, text) {
  const target = normText(text);
  if (!target) return -1;
  const needles = [target, target.slice(0, 60), target.slice(0, 40), target.slice(0, 24)].filter((x) => x.length >= 12);
  for (const needle of needles) {
    const i = paras.findIndex((p) => normText(p).includes(needle));
    if (i >= 0) return i;
  }
  return -1;
}

const AI_SYSTEM =
  '你是考研英语一的长难句解构老师。回答用中文，英文原词保留。按这个顺序输出，每项一行：①主干（主谓宾）②从句和层级 ③修饰成分挂在哪 ④难词与固定搭配 ⑤直译 ⑥顺译（符合中文习惯）⑦这句在阅读/翻译题里怎么用。不要编造原文没有的词。';

let sentenceAi = null;
let sentenceAiWrap = null;
let sentenceAiItem = null;

function sentenceTopic(item, para) {
  const where = [item.year ? `${item.year} 年` : '', partLabel(item.part), item.q != null ? `第 ${item.q} 题` : ''].filter(Boolean).join(' · ');
  const lines = [`【出处】${where || '长难句本'}`, `【要拆的句子】${item.text}`];
  if (para && normText(para) !== normText(item.text)) lines.push(`【所在段落】${para.slice(0, 1200)}`);
  return {
    key: `s:${item.year}:${partId(item.part)}:${item.text.slice(0, 60)}`,
    title: '拆长难句',
    subtitle: where || '长难句本',
    intro: '把这句和它所在的段落发给 AI 了。点下面的问题，或者自己打字问。',
    system: AI_SYSTEM,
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

/** AI 面板开在一个单独的弹窗里（长难句本自己也是弹窗，不叠在试卷上）。 */
function openSentenceAi(topic) {
  sentenceAiWrap?.remove();
  const body = h('div', { class: 'modal-body book-ai-body' });
  sentenceAiWrap = h(
    'div',
    { class: 'modal-wrap book-ai-wrap' },
    h('div', { class: 'modal book-ai-modal', role: 'dialog', 'aria-label': 'AI 助手' }, body)
  );
  document.getElementById('overlay-root').append(sentenceAiWrap);
  if (!sentenceAi) {
    // 独立窗口里写笔记要写回这条记录，所以把 attemptId 给它
    sentenceAi = new AIDrawer({ attemptId: () => sentenceAiItem?.attemptId || '' });
    const close = sentenceAi.close.bind(sentenceAi);
    sentenceAi.close = () => {
      close();
      sentenceAiWrap?.remove();
      sentenceAiWrap = null;
    };
  }
  sentenceAiWrap.addEventListener('mousedown', (e) => {
    if (e.target === sentenceAiWrap) sentenceAi.close();
  });
  sentenceAi.open(topic, body);
}

async function askSentence(item) {
  sentenceAiItem = item;
  const data = await passageOf(item.year, partId(item.part));
  const index = data ? paragraphIndex(data.paras, item.text) : -1;
  openSentenceAi(sentenceTopic(item, index >= 0 ? data.paras[index] : ''));
}

/* ------------------------------------------------------------------ 渲染 */

function byYear(items) {
  const map = new Map();
  for (const it of items) {
    const year = it.year || '';
    if (!map.has(year)) map.set(year, []);
    map.get(year).push(it);
  }
  return [...map.entries()].sort((a, b) => {
    if (a[0] === b[0]) return 0;
    if (!a[0]) return 1; // 没有年份的沉底
    if (!b[0]) return -1;
    return String(b[0]).localeCompare(String(a[0]));
  });
}

function emptyBox(title, hint) {
  return h('div', { class: 'book-empty' }, h('b', {}, title), h('p', { class: 'muted' }, hint));
}

function longRow(it) {
  const meta = [
    it.q != null ? h('span', { class: 'book-chip' }, `第 ${it.q} 题`) : null,
    partLabel(it.part) ? h('span', { class: 'book-chip' }, partLabel(it.part)) : null,
    it.times > 1 ? h('span', { class: 'book-chip' }, `标过 ${it.times} 次`) : null,
  ].filter(Boolean);
  const row = h(
    'li',
    { class: 'book-row' },
    h('p', { class: 'book-quote' }, it.text),
    h('div', { class: 'book-meta' }, ...meta, it.at ? h('span', { class: 'book-when' }, fmtDate(it.at)) : null)
  );
  // 「问 AI」只在给看释义的那一版出现（做题、重做那两个弹窗里不给）
  const aiBtn = h('button', { class: 'dict-btn', type: 'button', title: '让 AI 拆这句：主干、从句、修饰、直译和顺译' }, '🤖 问 AI');
  aiBtn.addEventListener('click', () => askSentence(it));
  row.querySelector('.book-meta').append(h('div', { class: 'book-acts' }, aiBtn));
  return row;
}

function noteRow(it) {
  return h(
    'li',
    { class: 'book-row' },
    it.where ? h('div', { class: 'book-where' }, it.where) : null,
    it.quote ? h('blockquote', { class: 'book-quote' }, it.quote) : null,
    h('p', { class: 'book-note' }, it.note)
  );
}

/** 弹窗里用的长难句列表；spoiler = 做题中，只给句子本身（不给题号、题型、日期）。 */
function longsBody(items, { spoiler = false } = {}) {
  if (!items.length) {
    return emptyBox('还没有长难句', '读原文时选中一整句，点菜单里的「〰 长难句」（或按 Alt+L），那句就收进来。');
  }
  if (spoiler) {
    return h('ul', { class: 'book-rows' }, items.map((it) => h('li', { class: 'book-row' }, h('p', { class: 'book-quote' }, it.text))));
  }
  return h(
    'div',
    { class: 'book' },
    byYear(items).map(([year, list]) =>
      h(
        'section',
        { class: 'book-year' },
        h('h2', {}, h('span', { class: 'book-year-n' }, year ? `${year} 年` : '未记录年份'), h('span', { class: 'muted book-count' }, `${list.length} 句`)),
        h('ul', { class: 'book-rows' }, list.map((it) => longRow(it)))
      )
    )
  );
}

function notesBody(items) {
  if (!items.length) {
    return emptyBox('还没有笔记', '选中原文或题干里的文字，点「✎ 笔记」（或按 Alt+M），写下的内容都会收进这里。');
  }
  return h(
    'div',
    { class: 'book' },
    byYear(items).map(([year, list]) =>
      h(
        'section',
        { class: 'book-year' },
        h('h2', {}, h('span', { class: 'book-year-n' }, year ? `${year} 年` : '未记录年份'), h('span', { class: 'muted book-count' }, `${list.length} 条`)),
        h('ul', { class: 'book-rows' }, list.map((it) => noteRow(it)))
      )
    )
  );
}

/* ------------------------------------------------------------------ 整页 */

export function renderLongs(app) {
  const items = collectLongs();
  const groups = byYear(items);
  app.innerHTML = '';
  app.append(
    page(
      'longs',
      h(
        'div',
        { class: 'row-between book-head' },
        h('h1', {}, '长难句本'),
        items.length ? h('span', { class: 'muted' }, `共 ${items.length} 句 · ${groups.length} 个年份`) : null
      ),
      h(
        'p',
        { class: 'muted book-hint' },
        '读文章时选中一整句，点「〰 长难句」（或按 Alt+L），这句就收进来，按年份排在这里；同一句只留一条。在题目界面里点「长难句本」打开的是弹窗，做题时只显示句子本身。'
      ),
      longsBody(items)
    )
  );
}

export function renderNotes(app) {
  const items = collectNotes();
  const groups = byYear(items);
  app.innerHTML = '';
  app.append(
    page(
      'notes',
      h(
        'div',
        { class: 'row-between book-head' },
        h('h1', {}, '笔记本'),
        items.length ? h('span', { class: 'muted' }, `共 ${items.length} 条 · ${groups.length} 个年份`) : null
      ),
      h(
        'p',
        { class: 'muted book-hint' },
        '选中原文、题干、解析或 AI 回答里的文字，点「✎ 笔记」（或按 Alt+M），写下的内容都收在这里，按年份分组；位置跟在 Obsidian 同步里写的一样。'
      ),
      notesBody(items)
    )
  );
}

/* ------------------------------------------------------------------ 弹窗（题目界面里用） */

export function openLongsDialog({ spoiler = false } = {}) {
  return modal({
    title: '长难句本',
    wide: true,
    className: 'book-modal',
    body: h(
      'div',
      {},
      h(
        'p',
        { class: 'muted book-hint' },
        spoiler
          ? '做题中只显示句子本身，不显示题号、题型和日期（交卷后看解析、错题本里回顾时会给全）。'
          : '按年份分组；同一句只留一条。'
      ),
      longsBody(collectLongs(), { spoiler })
    ),
    buttons: [{ label: '关闭', value: true, primary: true }],
  });
}

export function openNotesDialog() {
  return modal({
    title: '笔记本',
    wide: true,
    className: 'book-modal',
    body: h('div', {}, h('p', { class: 'muted book-hint' }, '按年份分组，位置 + 原句 + 你写的内容。'), notesBody(collectNotes())),
    buttons: [{ label: '关闭', value: true, primary: true }],
  });
}
