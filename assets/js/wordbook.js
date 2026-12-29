// 生词本：划词查词（离线词典）、美音朗读、收藏生词。

import { h, toast, modal, fmtDate } from './util.js';
import { wordbook } from './store.js';
import { pushUndo } from './undo.js';
import { page } from './shell.js';

let dict = null;
let dictLoading = null;

/** 首次查词时再下载词典（约 1.2MB，本地服务器瞬间返回）。 */
export function loadDict() {
  if (dict) return Promise.resolve(dict);
  if (!dictLoading) {
    dictLoading = fetch('data/dict.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        dict = data && data.words ? data : null;
        return dict;
      })
      .catch(() => {
        dictLoading = null;
        return null;
      });
  }
  return dictLoading;
}

const SUFFIXES = [
  ['ies', 'y'],
  ['ied', 'y'],
  ['ing', ''],
  ['ing', 'e'],
  ['ed', ''],
  ['ed', 'e'],
  ['es', ''],
  ['s', ''],
  ['er', ''],
  ['er', 'e'],
  ['est', ''],
  ['ly', ''],
  ['ness', ''],
  ['ment', ''],
  ['ful', ''],
];

function norm(text) {
  return String(text || '')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z'\-]+$/g, '');
}

function candidates(word) {
  const out = [word];
  const push = (w) => {
    if (w && w.length > 1 && !out.includes(w)) out.push(w);
  };
  for (const [suf, rep] of SUFFIXES) {
    if (word.length > suf.length + 2 && word.endsWith(suf)) {
      const stem = word.slice(0, -suf.length) + rep;
      push(stem);
      // running → runn → run；stopped → stopp → stop
      if (/([b-df-hj-np-tv-z])\1$/.test(stem)) push(stem.slice(0, -1));
    }
  }
  if (word.endsWith('e')) push(word.slice(0, -1));
  return out;
}

/** 查一个词（自动处理变形）。返回 {ok, word, phonetic, defs, pos, phrase}。 */
export function lookup(text) {
  const raw = norm(text);
  if (!raw) return { ok: false, word: String(text || '').trim(), phrase: true };
  const lower = raw.toLowerCase();
  const phrase = /\s/.test(lower);
  if (!dict) return { ok: false, word: raw, reason: 'loading', phrase };

  const find = (key) => {
    if (dict.words[key]) return key;
    const base = dict.forms[key];
    if (base && dict.words[base]) return base;
    return null;
  };

  let hit = phrase ? null : find(lower);
  if (!hit && !phrase) {
    for (const cand of candidates(lower)) {
      hit = find(cand);
      if (hit) break;
    }
  }
  if (!hit) return { ok: false, word: raw, reason: 'missing', phrase };
  const [phonetic, defs, pos] = dict.words[hit];
  return { ok: true, word: hit, query: raw, phonetic, defs, pos, phrase: false };
}

/* ------------------------------------------------------------------ 朗读 */

let audio = null;

function localSpeak(text) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = 0.92;
    const voices = synth.getVoices();
    const pick =
      voices.find((v) => /zira/i.test(v.name)) ||
      voices.find((v) => /aria|jenny|guy|david/i.test(v.name) && /en-US/i.test(v.lang)) ||
      voices.find((v) => /en-US/i.test(v.lang));
    if (pick) utter.voice = pick;
    synth.speak(utter);
  } catch {
    /* ignore */
  }
}

/** 美音朗读：优先有道真人发音，断网或失败时回落到系统自带美音。 */
export function speak(text) {
  const sentence = norm(text) || String(text || '').trim();
  if (!sentence) return;
  const target = sentence.split(/\s+/).slice(0, 12).join(' ');
  try {
    if (audio) {
      audio.pause();
      audio = null;
    }
  } catch {
    /* ignore */
  }
  let fellBack = false;
  const fallback = () => {
    if (fellBack) return;
    fellBack = true;
    localSpeak(target);
  };
  try {
    const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(target)}&type=2`;
    audio = new Audio(url);
    audio.addEventListener('error', fallback);
    const playing = audio.play();
    if (playing && typeof playing.catch === 'function') playing.catch(fallback);
  } catch {
    fallback();
  }
}

/* ------------------------------------------------------------------ 收藏 / 撤销 */

/* ------------------------------------------------------------------ 收藏 */

/** 加入生词本，并记进统一的撤销栈（Ctrl+Z 撤销）。 */
export function addWord(entry) {
  const record = wordbook.add(entry);
  if (!record) {
    toast(`「${String(entry.w || '').trim()}」已经在生词本里了`, 'info', 1800);
    return null;
  }
  pushUndo({
    label: `已撤销收藏：${record.w}`,
    run: () => {
      wordbook.remove(record.id);
      window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
      toast(`已撤销收藏：${record.w}`, 'info', 1800);
    },
  });
  toast(`已加入生词本：${record.w}（Ctrl+Z 可撤销）`, 'ok', 2400);
  window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
  return record;
}

/* ------------------------------------------------------------------ 查词卡 */

/* ------------------------------------------------------------------ 生词标记的隐藏 */

const HIDDEN_WORD_KEY = 'kyen1:hidden-words';

function readHiddenWords() {
  try {
    const list = JSON.parse(localStorage.getItem(HIDDEN_WORD_KEY) || '[]');
    return new Set(Array.isArray(list) ? list.map((w) => String(w).toLowerCase()) : []);
  } catch {
    return new Set();
  }
}

function writeHiddenWords(set) {
  try {
    localStorage.setItem(HIDDEN_WORD_KEY, JSON.stringify([...set]));
  } catch {
    /* 隐私模式下写不进去就算了 */
  }
}

export function isWordHidden(word) {
  return readHiddenWords().has(String(word || '').trim().toLowerCase());
}

/** 隐藏生词本里的某个词的浅黄标记（Ctrl+Z 可恢复）。 */
export function hideWord(word, { undo = true } = {}) {
  const key = String(word || '').trim().toLowerCase();
  if (!key) return;
  const set = readHiddenWords();
  if (set.has(key)) return;
  set.add(key);
  writeHiddenWords(set);
  if (undo) {
    pushUndo({
      label: `已恢复「${word}」的生词标记`,
      run: () => {
        const now = readHiddenWords();
        now.delete(key);
        writeHiddenWords(now);
        toast(`已恢复「${word}」的生词标记`, 'info', 2000);
        window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
      },
    });
  }
  window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
}

/** 当前被隐藏的生词标记列表（小写）。 */
export function hiddenWordList() {
  return [...readHiddenWords()];
}

export function unhideWord(word) {
  const key = String(word || '').trim().toLowerCase();
  const set = readHiddenWords();
  if (!set.delete(key)) return;
  writeHiddenWords(set);
  window.dispatchEvent(new CustomEvent('kyen:wordmarks'));
}

/** 把一段文字里出现的生词本词（去掉隐藏的）挑出来。 */
export function wordbookWordsIn(text) {
  const found = [];
  const seen = new Set();
  const hidden = readHiddenWords();
  const words = String(text || '').match(/[A-Za-z][A-Za-z'’\-]*/g) || [];
  for (const raw of words) {
    const w = raw.toLowerCase();
    if (seen.has(w) || hidden.has(w)) continue;
    if (wordbook.has(raw) || wordbook.has(w)) {
      seen.add(w);
      found.push(w);
    }
  }
  return found;
}

/* ------------------------------------------------------------------ 查词卡 */

let card = null;

function closeCard() {
  card?.remove();
  card = null;
  btCloseAll();
}

export function showCard(result, options = {}) {
  closeCard();
  const { sentence = '', source = '', rect = null } = options;
  const inBook = result.ok ? wordbook.has(result.word) : false;

  const speakBtn = h('button', { class: 'dict-btn', type: 'button', onclick: (e) => { e.stopPropagation(); speak(result.word); } }, '🔊 朗读');
  const addBtn = h(
    'button',
    {
      class: `dict-btn ${inBook ? 'on' : ''}`,
      type: 'button',
      onclick: (e) => {
        e.stopPropagation();
        if (wordbook.has(result.word)) return;
        const saved = addWord({
          w: result.word,
          p: result.phonetic || '',
          d: result.defs || '',
          pos: result.pos || '',
          s: sentence,
          src: source,
          t: Date.now(),
        });
        if (!saved) return;
        addBtn.textContent = '✓ 已在生词本';
        addBtn.classList.add('on');
      },
    },
    inBook ? '✓ 已在生词本' : '＋ 加入生词本'
  );

  const bt = result.bt || null;
  const altList =
    bt && Array.isArray(bt.alternatives) && bt.alternatives.length
      ? h(
          'div',
          { class: 'dict-alts' },
          h('div', { class: 'dict-alts-title' }, '搜索结果里的其他词'),
          bt.alternatives.map((item) =>
            h('div', { class: 'dict-alt' }, h('b', {}, item.word), ' ', (item.definition || '').slice(0, 70))
          )
        )
      : null;

  const body = result.ok
    ? h(
        'div',
        { class: 'dict-body' },
        h('div', { class: 'dict-head' }, h('span', { class: 'dict-word' }, result.word), result.phonetic ? h('span', { class: 'dict-phon' }, `/${result.phonetic}/`) : null),
        bt && bt.book ? h('div', { class: 'dict-badge' }, `单词突围 · ${bt.book}`) : null,
        result.pos ? h('div', { class: 'dict-pos' }, result.pos) : null,
        h('div', { class: 'dict-defs' }, result.defs || '（无释义）'),
        bt && bt.note ? h('div', { class: 'dict-note' }, bt.note) : null,
        altList
      )
    : h(
        'div',
        { class: 'dict-body' },
        h('div', { class: 'dict-head' }, h('span', { class: 'dict-word' }, result.word.slice(0, 60))),
        h(
          'div',
          { class: 'dict-defs muted' },
          result.reason === 'bt-loading'
            ? '正在「单词突围」里查…'
            : result.reason === 'bt-error'
              ? result.error || '单词突围查词失败'
              : result.reason === 'loading'
                ? '词典还没加载好，再点一次试试。'
                : result.phrase
                  ? '这里选中的是一个短语，离线词典只收单词。可以朗读，也可以先收藏。'
                  : '离线词典里没有收录这个词（多半是专有名词或合成词）。'
        )
      );

  const el = h(
    'div',
    { class: 'dict-card', role: 'dialog', 'aria-label': '查词' },
    h('button', { class: 'dict-close', type: 'button', 'aria-label': '关闭', onclick: closeCard }, '✕'),
    body,
    sentence ? h('div', { class: 'dict-quote' }, `“${sentence.slice(0, 160)}”`) : null,
    h('div', { class: 'dict-foot' }, speakBtn, result.reason === 'loading' || result.reason === 'bt-loading' ? null : addBtn)
  );
  document.body.append(el);
  card = el;

  if (rect) {
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - w - 8);
    const top = rect.bottom + hgt + 8 > window.innerHeight ? Math.max(8, rect.top - hgt - 8) : rect.bottom + 8;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  setTimeout(() => {
    const onDown = (e) => {
      if (!card || card.contains(e.target)) return;
      closeCard();
      document.removeEventListener('mousedown', onDown, true);
    };
    document.addEventListener('mousedown', onDown, true);
  }, 0);
  return el;
}

/* ------------------------------------------------------------------ 单词突围查词卡 */

const BT_MAX_CARDS = 4;
const BT_BASE_WIDTH = 430;
let btCards = [];

/** 卡片被关掉时顺手停掉缩放监听。 */
function btKill(el) {
  el?._btObserver?.disconnect();
  el?.remove();
}

function btCloseAll() {
  for (const el of btCards) btKill(el);
  btCards = [];
}

function btRegister(el) {
  btCards.push(el);
  while (btCards.length > BT_MAX_CARDS) btKill(btCards.shift());
  return el;
}

/**
 * 卡片跟着大小智能缩放：右下角拖大到什么宽度，字号（和留白）就等比放大，拖小就缩小。
 * 用 ResizeObserver 监听尺寸变化，写一个 CSS 变量 --bt-scale 给样式用。
 */
function btAutoScale(el) {
  const apply = () => {
    const width = el.offsetWidth || BT_BASE_WIDTH;
    const scale = Math.min(1.7, Math.max(0.8, width / BT_BASE_WIDTH));
    el.style.setProperty('--bt-scale', scale.toFixed(3));
  };
  apply();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    el._btObserver = observer;
  }
}

/** 新卡片放在参照物右边；右边放不下就放左边，都不行就排在下面。 */
function btPlace(el, anchor) {
  const width = el.offsetWidth || 420;
  const height = el.offsetHeight || 320;
  const gap = 14;
  let left = 24;
  let top = 96;
  if (anchor) {
    const roomRight = window.innerWidth - anchor.right - gap;
    const roomLeft = anchor.left - gap;
    if (roomRight >= 300) left = anchor.right + gap;
    else if (roomLeft >= 300) left = anchor.left - width - gap;
    else left = anchor.left;
    top = roomRight >= 300 || roomLeft >= 300 ? anchor.top : anchor.bottom + gap;
  }
  left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - width - 8));
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - Math.min(height, window.innerHeight - 20) - 8));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

/** 按住卡片顶部那条 grip 拖动整张卡。 */
function btDraggable(el, grip) {
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = el.getBoundingClientRect();
    const dx = e.clientX - box.left;
    const dy = e.clientY - box.top;
    el.classList.add('dragging');
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      /* 老浏览器没有也能拖 */
    }
    const move = (ev) => {
      const left = Math.min(Math.max(4, ev.clientX - dx), window.innerWidth - 80);
      const top = Math.min(Math.max(4, ev.clientY - dy), window.innerHeight - 48);
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    };
    const up = () => {
      el.classList.remove('dragging');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
}

/** 所有卡片共用的外壳：顶部拖动条 + 关闭 + 内容 + 底部按钮，右下角可拖拽缩放（CSS resize）。 */
function btShell(extraClass = '') {
  const grip = h('div', { class: 'bt-grip', title: '按住拖动' }, h('span', { class: 'bt-grip-line' }));
  const close = h('button', { class: 'dict-close', type: 'button', 'aria-label': '关闭', onclick: closeCard }, '✕');
  const body = h('div', { class: 'dict-body' });
  const foot = h('div', { class: 'dict-foot' });
  const el = h('div', { class: `dict-card bt-card ${extraClass}`.trim(), role: 'dialog', 'aria-label': '单词突围' }, grip, close, body, foot);
  btDraggable(el, grip);
  btAutoScale(el);
  return { el, body, foot };
}

/** 把 [[标识|显示]] / [[标识]] 变成可点的词条或词根词缀，其余原样保留。 */
function btMarkup(text, data) {
  const frag = document.createDocumentFragment();
  const source = String(text || '');
  const re = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    if (match.index > last) frag.append(document.createTextNode(source.slice(last, match.index)));
    const ident = match[1].trim();
    const label = (match[2] || ident).trim();
    const link = (data.links || []).find((item) => item.id === ident);
    const isWord = link && link.kind === 'word';
    const root = link && !isWord ? (data.roots || []).find((item) => item.id === link.target) : null;
    if (isWord) {
      frag.append(h('button', { class: 'bt-link', type: 'button', dataset: { btWord: ident }, title: `查 ${label}` }, label));
    } else if (link) {
      // 词根 / 词缀（base / root / prefix / suffix）都做成可点；本地没有它的资料时点了去搜这个词
      frag.append(
        h(
          'button',
          {
            class: 'bt-link bt-link-root',
            type: 'button',
            dataset: root ? { btRoot: root.id } : { btWord: ident.replace(/^[-]|[-]$|-(基|根|前缀|后缀)$/g, '') || ident },
            title: `${label}：点开看这个词根/词缀`,
          },
          label
        )
      );
    } else {
      frag.append(document.createTextNode(label));
    }
    last = match.index + match[0].length;
  }
  if (last < source.length) frag.append(document.createTextNode(source.slice(last)));
  return frag;
}

function btSection(title, content) {
  if (!content) return null;
  return h('div', { class: 'dict-sec' }, h('div', { class: 'dict-sec-title' }, title), h('div', { class: 'dict-sec-body' }, content));
}

function btBackRow() {
  return h('div', { class: 'bt-back-row' }, h('button', { class: 'bt-back', type: 'button', dataset: { btBack: '1' } }, '← 返回'));
}

function btRootLabel(type) {
  if (type === 'base' || type === 'root') return '词根';
  if (type === 'prefix') return '前缀';
  if (type === 'suffix') return '后缀';
  return '词根词缀';
}

/**
 * 单词突围查词卡：单词 / 音标 / 释义 / 巧记 / 词根词缀（词根词缀都能点开）。
 * 卡片可以按住顶部拖动、右下角拖拽缩放；底部「搜索」会在旁边再开一张结果卡。
 */
export function showBtCard(result, options = {}) {
  if (card) {
    card.remove();
    card = null;
  }
  const { el, body, foot } = btShell();
  const stack = [{ kind: 'word', data: result }];
  const anchorRect = options.anchorEl ? options.anchorEl.getBoundingClientRect() : options.rect || null;

  const wordNodes = (data, deep) => {
    if (data.loading) {
      return [deep ? btBackRow() : null, h('div', { class: 'dict-head' }, h('span', { class: 'dict-word' }, data.word)), h('div', { class: 'dict-defs muted' }, '正在单词突围里查…')];
    }
    if (!data.ok) {
      return [
        deep ? btBackRow() : null,
        h('div', { class: 'dict-head' }, h('span', { class: 'dict-word' }, String(data.word || '').slice(0, 40))),
        h('div', { class: 'dict-defs muted' }, data.error || '查词失败'),
      ];
    }
    return [
      deep ? btBackRow() : null,
      h('div', { class: 'dict-head' }, h('span', { class: 'dict-word' }, data.word), data.phonetic ? h('span', { class: 'dict-phon' }, `/${data.phonetic}/`) : null),
      h('div', { class: 'dict-defs' }, data.definition || '（单词突围没有给释义）'),
      data.note ? h('div', { class: 'dict-note' }, data.note) : null,
      data.detail_error ? h('div', { class: 'dict-note' }, data.detail_error) : null,
      btSection('巧记', data.memory ? btMarkup(data.memory, data) : null),
      btSection('词根词缀', data.etymology ? btMarkup(data.etymology, data) : null),
      data.alternatives?.length
        ? h(
            'div',
            { class: 'dict-alts' },
            h('div', { class: 'dict-alts-title' }, '搜索结果里的其他词'),
            data.alternatives.map((item) => h('div', { class: 'dict-alt' }, h('b', {}, item.word), ' ', (item.definition || '').slice(0, 70)))
          )
        : null,
    ];
  };

  const rootNodes = (entry) => {
    const { root, data } = entry;
    return [
      btBackRow(),
      h(
        'div',
        { class: 'dict-head' },
        h('span', { class: 'dict-word' }, root.spelling),
        root.phonetic ? h('span', { class: 'dict-phon' }, `/${root.phonetic}/`) : null,
        h('span', { class: 'dict-badge' }, btRootLabel(root.type))
      ),
      h('div', { class: 'dict-defs' }, root.meaning || root.definitions || '（没有单独释义）'),
      btSection('巧记', root.memory ? btMarkup(root.memory, data) : null),
      h('div', { class: 'dict-note' }, `来自「${data.word}」的词根词缀拆解`),
    ];
  };

  const paint = () => {
    const entry = stack[stack.length - 1];
    const deep = stack.length > 1;
    const nodes = entry.kind === 'root' ? rootNodes(entry) : wordNodes(entry.data, deep);
    body.replaceChildren(...nodes.filter(Boolean));

    const data = entry.data;
    const word = entry.kind === 'root' ? entry.root.spelling : data.word;
    const buttons = [h('button', { class: 'dict-btn', type: 'button', onclick: () => speak(word) }, '🔊 朗读')];
    if (entry.kind === 'word' && data.ok && data.word) {
      const inBook = wordbook.has(data.word);
      const addBtn = h('button', { class: 'dict-btn' + (inBook ? ' on' : ''), type: 'button' }, inBook ? '✓ 已在生词本' : '＋ 加入生词本');
      addBtn.addEventListener('click', () => {
        if (wordbook.has(data.word)) return;
        const saved = addWord({
          w: data.word,
          p: data.phonetic || '',
          d: data.definition || '',
          pos: '',
          s: options.sentence || '',
          src: options.source || '',
          t: Date.now(),
        });
        if (!saved) return;
        addBtn.textContent = '✓ 已在生词本';
        addBtn.classList.add('on');
      });
      buttons.push(addBtn);
    }
    buttons.push(h('button', { class: 'dict-btn', type: 'button', onclick: () => openSearchCard(el) }, '🔍 搜索'));
    foot.replaceChildren(...buttons);
  };

  const openWord = async (word) => {
    const entry = { kind: 'word', data: { ok: true, loading: true, word } };
    stack.push(entry);
    paint();
    try {
      const response = await fetch(`/api/danci-word?word=${encodeURIComponent(word)}`, { cache: 'no-store' });
      const data = await response.json();
      entry.data = data && data.ok ? data : { ok: false, word, error: (data && data.error) || '查词失败' };
    } catch (err) {
      entry.data = { ok: false, word, error: `连不上本地网站服务（${err && err.message ? err.message : err}）` };
    }
    if (btCards.includes(el)) paint();
  };

  el.addEventListener('click', (e) => {
    const wordBtn = e.target.closest?.('[data-bt-word]');
    if (wordBtn) {
      e.preventDefault();
      openWord(wordBtn.dataset.btWord);
      return;
    }
    const rootBtn = e.target.closest?.('[data-bt-root]');
    if (rootBtn) {
      e.preventDefault();
      const current = stack[stack.length - 1];
      const data = current.kind === 'root' ? current.data : current.data;
      const root = (data.roots || []).find((item) => item.id === rootBtn.dataset.btRoot);
      if (!root) return;
      stack.push({ kind: 'root', root, data });
      paint();
      return;
    }
    if (e.target.closest?.('[data-bt-back]')) {
      e.preventDefault();
      if (stack.length > 1) {
        stack.pop();
        paint();
      }
    }
  });

  paint();
  document.body.append(el);
  btRegister(el);
  btPlace(el, anchorRect);

  setTimeout(() => {
    const onDown = (e) => {
      if (btCards.some((item) => item.contains(e.target)) || (card && card.contains(e.target))) return;
      closeCard();
      document.removeEventListener('mousedown', onDown, true);
    };
    document.addEventListener('mousedown', onDown, true);
  }, 0);

  return el;
}

/** 底部「搜索」：在单词突围里搜别的词，结果单独一张卡，放在当前卡旁边。 */
export function openSearchCard(anchorEl) {
  const { el, body } = btShell('bt-search');
  const input = h('input', { class: 'bt-search-input', type: 'search', placeholder: '在单词突围里搜词，回车', 'aria-label': '搜索单词' });
  const list = h('div', { class: 'bt-results' }, h('div', { class: 'dict-note' }, '输入单词后回车，看搜索结果'));
  const run = async () => {
    const query = input.value.trim();
    if (!query) return;
    list.replaceChildren(h('div', { class: 'dict-note' }, '搜索中…'));
    try {
      const response = await fetch(`/api/danci-search?word=${encodeURIComponent(query)}`, { cache: 'no-store' });
      const data = await response.json();
      if (!data || !data.ok) {
        list.replaceChildren(h('div', { class: 'dict-note' }, (data && data.error) || '没有搜到'));
        return;
      }
      const items = Array.isArray(data.results) && data.results.length ? data.results : [{ word: data.word, phonetic: data.phonetic, definition: data.definition }];
      list.replaceChildren(
        ...items.slice(0, 12).map((item) =>
          h(
            'button',
            { class: 'bt-result', type: 'button' },
            h('span', { class: 'bt-result-word' }, item.word),
            item.phonetic ? h('span', { class: 'bt-result-phon' }, `/${item.phonetic}/`) : null,
            h('span', { class: 'bt-result-def' }, (item.definition || '').slice(0, 80))
          )
        )
      );
      for (const row of list.querySelectorAll('.bt-result')) {
        row.addEventListener('click', async () => {
          const word = row.querySelector('.bt-result-word').textContent;
          row.classList.add('on');
          try {
            const res = await fetch(`/api/danci-word?word=${encodeURIComponent(word)}`, { cache: 'no-store' });
            const detail = await res.json();
            if (detail && detail.ok) showBtCard(detail, { anchorEl: el, sentence: '', source: '' });
            else toast((detail && detail.error) || '查词失败', 'err', 2600);
          } catch (err) {
            toast(`连不上本地网站服务（${err && err.message ? err.message : err}）`, 'err', 2600);
          }
          row.classList.remove('on');
        });
      }
    } catch (err) {
      list.replaceChildren(h('div', { class: 'dict-note' }, `连不上本地网站服务（${err && err.message ? err.message : err}）`));
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      run();
    }
  });
  body.append(input, list);
  document.body.append(el);
  btRegister(el);
  btPlace(el, anchorEl ? anchorEl.getBoundingClientRect() : null);
  input.focus();
  return el;
}

/* ------------------------------------------------------------------ 生词本列表 */

/** 这个词是从哪一年的卷子里收的（来源串是「2025 年 · 阅读 Text 1 · 第 21 题」）。 */
function yearOf(item) {
  const m = /(\d{4})/.exec(String(item.src || ''));
  return m ? m[1] : '';
}

/**
 * 生词本面板：网站里是整页（#/words），题目界面里是弹窗，两边共用这一套。
 * - full：整页版多出「全选 / 批量删除 / 同步到单词突围」那一排；
 * - spoiler：做题中（含重做），只列单词本身，不给释义、音标、原句和出处，免得剧透。
 */
function buildWordbook({ spoiler = false, full = false, pageMode = false } = {}) {
  const state = {
    filter: '',
    selected: new Set(),
    listEl: h('div', { class: 'wb-list' }),
    countEl: h('span', { class: 'muted' }),
  };
  let shown = [];

  const matches = (item) => {
    const q = state.filter.trim().toLowerCase();
    return !q || `${item.w} ${item.d || ''}`.toLowerCase().includes(q);
  };

  const refreshBar = () => {
    state.countEl.textContent = `${wordbook.list().length} 个`;
    if (!full) return;
    const n = state.selected.size;
    state.bulkEl.textContent = n ? `删除选中 ${n} 个` : '批量删除';
    state.bulkEl.disabled = !n;
    state.bulkEl.classList.toggle('danger', n > 0);
    state.syncEl.disabled = n === 0;
    state.allEl.disabled = !shown.length;
    state.allEl.checked = shown.length > 0 && shown.every((x) => state.selected.has(x.id));
  };

  const removeOne = (item) => {
    wordbook.remove(item.id);
    state.selected.delete(item.id);
    renderList();
    toast(`已删除：${item.w}`, 'info', 1500);
  };

  const row = (item) => {
    const checked = state.selected.has(item.id);
    const head = h('div', { class: 'wb-head' }, h('b', {}, item.w));
    if (!spoiler) {
      if (item.p) head.append(h('span', { class: 'dict-phon' }, `/${item.p}/`));
      if (item.pos) head.append(h('span', { class: 'dict-pos' }, item.pos));
    }
    const meta = [item.src, item.t ? fmtDate(item.t) : ''].filter(Boolean).join(' · ');
    return h(
      'div',
      { class: `wb-row${checked ? ' on' : ''}` },
      full
        ? h('input', {
            class: 'wb-check',
            type: 'checkbox',
            checked,
            'aria-label': `选择 ${item.w}`,
            onchange: (e) => {
              if (e.target.checked) state.selected.add(item.id);
              else state.selected.delete(item.id);
              e.target.closest('.wb-row')?.classList.toggle('on', e.target.checked);
              refreshBar();
            },
          })
        : null,
      h(
        'div',
        { class: 'wb-main' },
        head,
        spoiler ? null : h('div', { class: 'wb-defs' }, item.d || ''),
        !spoiler && item.s ? h('div', { class: 'wb-quote' }, `“${item.s}”`) : null,
        !spoiler && meta ? h('div', { class: 'wb-meta' }, meta) : null
      ),
      h(
        'div',
        { class: 'wb-actions' },
        h('button', { class: 'dict-btn', type: 'button', title: '朗读', onclick: () => speak(item.w) }, '🔊'),
        h('button', { class: 'dict-btn', type: 'button', title: '删除', onclick: () => removeOne(item) }, '✕')
      )
    );
  };

  const renderList = () => {
    const all = wordbook.list();
    const ids = new Set(all.map((x) => x.id));
    for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
    shown = all.filter(matches);
    if (!shown.length) {
      state.listEl.replaceChildren(
        h('p', { class: 'muted' }, state.filter.trim() ? '没有匹配的单词。' : '还没有生词。在原文或题目里选中单词，点「＋ 生词本」即可收藏。')
      );
      refreshBar();
      return;
    }
    // 整页版按「收词的那一年」分组；弹窗里就是一串（做题时不想给任何定位信息）
    if (!pageMode) {
      state.listEl.replaceChildren(...shown.map(row));
      refreshBar();
      return;
    }
    const groups = new Map();
    for (const item of shown) {
      const year = yearOf(item);
      if (!groups.has(year)) groups.set(year, []);
      groups.get(year).push(item);
    }
    const sections = [...groups.entries()]
      .sort((a, b) => (!a[0] ? 1 : !b[0] ? -1 : 0) || String(b[0]).localeCompare(String(a[0])))
      .map(([year, list]) =>
        h(
          'section',
          { class: 'book-year' },
          h(
            'h2',
            {},
            h('span', { class: 'book-year-n' }, year ? `${year} 年` : '未记录年份'),
            h('span', { class: 'muted book-count' }, `${list.length} 个`)
          ),
          h('div', { class: 'wb-list-rows' }, list.map(row))
        )
      );
    state.listEl.replaceChildren(...sections);
    refreshBar();
  };

  const searchEl = h('input', {
    class: 'wb-search',
    type: 'search',
    placeholder: '搜索生词或释义…',
    oninput: (e) => {
      state.filter = e.target.value;
      renderList();
    },
  });

  let bar = null;
  if (full) {
    state.allEl = h('input', {
      class: 'wb-check',
      type: 'checkbox',
      'aria-label': '全选',
      onchange: (e) => {
        for (const item of shown) {
          if (e.target.checked) state.selected.add(item.id);
          else state.selected.delete(item.id);
        }
        renderList();
      },
    });
    state.bulkEl = h(
      'button',
      {
        class: 'dict-btn',
        type: 'button',
        disabled: true,
        onclick: () => {
          const ids = [...state.selected];
          if (!ids.length) return;
          const n = wordbook.removeMany(ids);
          state.selected.clear();
          renderList();
          toast(n ? `已删除 ${n} 个生词` : '没有可删除的词', 'info', 1800);
        },
      },
      '批量删除'
    );
    state.syncEl = h(
      'button',
      {
        class: 'dict-btn',
        type: 'button',
        disabled: true,
        title: '把勾选的生词批量加入「单词突围」的生词本（需要应用正在运行）',
        onclick: async () => {
          if (!state.selected.size) return;
          const words = wordbook.list().filter((x) => state.selected.has(x.id)).map((x) => x.w);
          if (!words.length) return;
          state.syncEl.disabled = true;
          state.syncEl.textContent = `同步中… (${words.length})`;
          try {
            const res = await fetch('/api/danci-sync', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ words }),
            });
            const data = await res.json().catch(() => null);
            if (!data) throw new Error('接口不可用');
            if (data.ok) {
              toast(`单词突围：${String(data.summary || '已同步').replace(/^完成：/, '')}`, 'ok', 6000);
            } else {
              toast(`同步失败：${(data && data.error) || '未知错误'}`, 'err', 6000);
            }
          } catch {
            toast('同步失败：请用「一键启动网站」打开网站后再试', 'err', 5000);
          } finally {
            state.syncEl.textContent = '同步到单词突围';
            state.syncEl.disabled = state.selected.size === 0;
          }
        },
      },
      '同步到单词突围'
    );
    bar = h(
      'div',
      { class: 'wb-bar' },
      h('label', { class: 'wb-all' }, state.allEl, '全选'),
      h('div', { class: 'wb-bar-right' }, state.syncEl, state.bulkEl)
    );
  }

  const el = h(
    'div',
    { class: `wb wb-panel${pageMode ? ' wb-page' : ''}` },
    h('div', { class: 'wb-tools' }, searchEl, state.countEl),
    bar,
    full ? h('p', { class: 'wb-hint muted' }, '「同步到单词突围」只同步勾选的词：先勾选（或点全选）再点按钮；需要单词突围正在运行。') : null,
    spoiler ? h('p', { class: 'wb-hint muted' }, '做题中只显示单词，不显示释义、例句和出处（交卷后看解析、错题本里回顾时会给全）。') : null,
    state.listEl
  );

  renderList();
  return el;
}

/** 题目界面里的生词本：弹窗。spoiler=true 时不给任何释义和提示。 */
export function openWordbook({ spoiler = false } = {}) {
  return modal({
    title: '生词本',
    body: buildWordbook({ spoiler }),
    wide: true,
    buttons: [{ label: '关闭', value: true, primary: true }],
  });
}

/** 网站里的生词本：整页（#/words）。 */
export function renderWordbookPage(app) {
  app.innerHTML = '';
  app.append(
    page(
      'words',
      h('div', { class: 'row-between book-head' }, h('h1', {}, '生词本')),
      h(
        'p',
        { class: 'muted book-hint' },
        '读文章或题目时选中一个词，点「＋ 生词本」（或按 Ctrl+B）就收进来；按收词那一年分组，可以搜索、朗读、删除，也能批量同步到「单词突围」。题目界面里点「生词本」打开的是弹窗，做题时只显示单词。'
      ),
      buildWordbook({ full: true, pageMode: true })
    )
  );
}

/** 供外部（快捷键/顶栏）调用。 */
export { closeCard };
