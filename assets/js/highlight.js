// 划词高亮引擎：选中文字后用浮动小菜单做「高亮 / 笔记 / 长难句 / 清除 / 隐藏」，
// 右键同样能召出这套菜单。高亮记录存的是相对 [data-hl="<key>"] 容器的字符偏移；
// 标了 [data-hl-skip] 的节点（空位、拖拽槽、按钮）在数偏移时整段跳过，
// 这样它们标签文字的变化就不会把已存的区间挤偏。

import { h, uid, esc, toast } from './util.js';
import { pushUndo } from './undo.js';

// 数偏移时要跳过的节点：表单控件、按钮，以及自己标了 data-hl-skip 的占位块
const FORM_TAGS = 'input, textarea, select, button';
const SKIP = `[data-hl-skip], ${FORM_TAGS}, .hl-ignore`;
// 什么算「单词里的字」：字母数字、带音标的拉丁字母、撇号、连字符
const WORD_RE = /[A-Za-z0-9\u00C0-\u024F'’\-]/;
// 键盘快捷键分组：Alt 组、Ctrl(Cmd) 组，以及 Alt 里只对单个词生效的那几个
const ALT_KEYS = ['l', 'm', 'p', 's', 't'];
const DICT_KEYS = ['p', 's', 't'];
const CTRL_KEYS = ['m', 'l', 'b', 'i'];
const NAV_KEY_RE = /^(Arrow|Home|End)/;

/** 取下标的字符在不在词内（越界一律算不在）。 */
function wordCharAt(text, index) {
  const ch = text[index];
  return !!ch && WORD_RE.test(ch);
}

/** 把偏移推到词边界之外：dir 为 -1 往前退，为 1 往后推。
 *  注意判断看的是 offset 左右这两个字（前一个字 + 当前字），方向不同条件相同。 */
function pushToWordEdge(text, offset, dir) {
  while (offset > 0 && offset < text.length && wordCharAt(text, offset - 1) && wordCharAt(text, offset)) offset += dir;
  return offset;
}

/** 选区两头若卡在单词内部，就对到整词边界；真的挪过才返回 true。 */
function alignRangeToWords(range) {
  const head = range.startContainer;
  const tail = range.endContainer;
  if (head.nodeType !== Node.TEXT_NODE || tail.nodeType !== Node.TEXT_NODE) return false;
  const from = pushToWordEdge(head.data, range.startOffset, -1);
  const to = pushToWordEdge(tail.data, range.endOffset, 1);
  if (from === range.startOffset && to === range.endOffset) return false;
  range.setStart(head, from);
  range.setEnd(tail, to);
  return true;
}

/** 按文档顺序收集容器里参与计数的文字节点（跳过 SKIP 覆盖的部分）。 */
function collectTextNodes(container) {
  const found = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const owner = node.parentElement;
      if (!owner) return NodeFilter.FILTER_REJECT;
      return owner.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
  return found;
}

/** 把 DOM Range 换算成容器内的 [start, end) 字符偏移；没覆盖到文字就返回 null。 */
function rangeOffsets(container, range) {
  let cursor = 0;
  let from = null;
  let to = null;
  for (const node of collectTextNodes(container)) {
    const size = node.data.length;
    if (range.intersectsNode(node)) {
      const head = node === range.startContainer ? range.startOffset : 0;
      const tail = node === range.endContainer ? range.endOffset : size;
      if (tail > head) {
        if (from === null) from = cursor + head;
        to = cursor + tail;
      }
    }
    cursor += size;
  }
  if (from === null || to <= from) return null;
  return { start: from, end: to };
}

/** 把一条记录的区间切成若干片，逐一包进 <mark class="hl">。 */
function paintRecord(container, rec) {
  let cursor = 0;
  for (const node of collectTextNodes(container)) {
    const size = node.data.length;
    const sliceFrom = Math.max(rec.start, cursor);
    const sliceTo = Math.min(rec.end, cursor + size);
    if (sliceTo > sliceFrom) markPiece(node, sliceFrom - cursor, sliceTo - cursor, rec);
    cursor += size;
  }
}

/** 在单个文字节点里包住 [from, to) 这一段；空片段直接放过。 */
function markPiece(node, from, to, rec) {
  let piece = node;
  if (from > 0) piece = piece.splitText(from);
  if (to - from < piece.data.length) piece.splitText(to - from);
  if (!piece.data) return;
  const mark = document.createElement('mark');
  const classes = ['hl'];
  if (rec.note) classes.push('hl-note');
  if (rec.long) classes.push('hl-long');
  mark.className = classes.join(' ');
  mark.dataset.hlId = rec.id;
  if (rec.note) mark.title = rec.note;
  piece.parentNode.insertBefore(mark, piece);
  mark.append(piece);
}

/** 拆掉一批 <mark>，把里面的文字原地还回去。 */
function dissolveMarks(marks) {
  for (const mark of marks) mark.replaceWith(...mark.childNodes);
}

/** 拆掉某个 id 的所有标记，并把相邻文字节点合并回去。 */
function stripMarks(container, id) {
  dissolveMarks(container.querySelectorAll(`mark.hl[data-hl-id="${id}"]`));
  container.normalize();
}

/** applyAll 的入参归一化：scope 自己就是容器时只取它一个。 */
function containersIn(scope) {
  return scope.matches?.('[data-hl]') ? [scope] : [...scope.querySelectorAll('[data-hl]')];
}

/** root / scope 底下的全部高亮容器（不包含 scope 自身）。 */
function hlContainers(scope) {
  return [...scope.querySelectorAll('[data-hl]')];
}

/** 指针事件来源，用于上报 selection 的 method 字段。 */
function pointerSource(e) {
  if (e.type === 'keyup') return 'keyboard';
  return e.type === 'touchend' ? 'touch' : 'mouse';
}

/** 焦点在输入类控件里时不吃全局快捷键。 */
function isTypingTarget(target) {
  return !!target && !!target.closest?.('input, textarea, select, [contenteditable="true"]');
}

/** 弹菜单里统一格式的按钮。 */
function menuButton(label, onClick, extra = {}) {
  return h('button', { type: 'button', ...extra, onclick: onClick }, label);
}

/** 当前选区；没有非空选区时返回 null。 */
function liveSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  return { sel, range: sel.getRangeAt(0) };
}

export class Highlighter {
  /**
   * @param {HTMLElement} root  需要划词的根节点
   * @param {{get:(key:string)=>Array, set:(key:string, list:Array)=>void, onChange?:()=>void, onEvent?:Function}} store 高亮记录的存取口
   */
  constructor(root, store) {
    this.root = root;
    this.store = store;
    this.menu = null;
    this._onUp = (e) => this.onPointerUp(e);
    this._onCtx = (e) => this.onContext(e);
    this._onDown = (e) => this._documentDown(e);
    this._onKey = (e) => this._documentKey(e);
    this._onSelection = () => this._selectionChanged();
    this._onSelectionKey = (e) => {
      if (e.shiftKey && NAV_KEY_RE.test(e.key)) this.onPointerUp(e);
    };
    this._bindEvents(true);
  }

  /** 统一登记 / 注销监听，构造和 destroy 共用一份清单。 */
  _bindEvents(on) {
    const method = on ? 'addEventListener' : 'removeEventListener';
    const bind = (el, type, fn, capture) => el[method](type, fn, capture);
    bind(this.root, 'mouseup', this._onUp);
    bind(this.root, 'touchend', this._onUp);
    bind(this.root, 'contextmenu', this._onCtx);
    bind(document, 'mousedown', this._onDown, true);
    bind(document, 'keydown', this._onKey);
    bind(document, 'selectionchange', this._onSelection);
    bind(document, 'keyup', this._onSelectionKey);
  }

  destroy() {
    clearTimeout(this._pointerTimer);
    clearTimeout(this._selTimer);
    this._bindEvents(false);
    this.closeMenu();
  }

  /** 把存下来的高亮重新画到 scope 下的每个容器里。 */
  applyAll(scope = this.root) {
    for (const box of containersIn(scope)) this._paintContainer(box);
  }

  /** 单个容器按存储记录重画一遍（隐藏的不画）。 */
  _paintContainer(box) {
    for (const rec of this.store.get(box.dataset.hl)) {
      if (!rec.hidden) paintRecord(box, rec);
    }
  }

  selectionInfo() {
    const live = liveSelection();
    if (!live) return null;
    const { range } = live;
    const parts = [];
    for (const box of hlContainers(this.root)) {
      if (!range.intersectsNode(box)) continue;
      const offsets = rangeOffsets(box, range);
      if (offsets) parts.push({ container: box, ...offsets });
    }
    return parts.length ? { range, parts, text: live.sel.toString() } : null;
  }

  onPointerUp(e) {
    if (e.button === 2) return;
    if (e.type !== 'keyup' && !e.target.closest?.('[data-hl]')) return;
    const trusted = !!e.isTrusted;
    // 等选区落定再读，别读到一半
    clearTimeout(this._pointerTimer);
    this._pointerTimer = setTimeout(() => {
      if (trusted) this.snapSelectionToWords();
      const info = this.selectionInfo();
      if (!info) return;
      this.recordSelection(info, pointerSource(e));
      const rect = info.range.getBoundingClientRect();
      this.openMenu(rect.left + rect.width / 2, rect.bottom + 6, info, null);
    }, 10);
  }

  onContext(e) {
    const mark = e.target.closest?.('mark.hl');
    if (e.isTrusted) this.snapSelectionToWords();
    let info = this.selectionInfo();
    // 右键点在某个标记上、而当前选区并不包括它：按「只处理这个标记」来
    if (mark && info && !info.range.intersectsNode(mark)) info = null;
    if (!mark && !info) return;
    e.preventDefault();
    if (info) this.recordSelection(info, 'context');
    this.openMenu(e.clientX, e.clientY + 4, info, mark);
  }

  /** 把当前选区两头扩到整词边界。 */
  snapSelectionToWords() {
    const live = liveSelection();
    if (!live) return false;
    const { sel, range } = live;
    const anchorNode = sel.anchorNode;
    const anchorOffset = sel.anchorOffset;
    const startsFirst = anchorNode === range.startContainer && anchorOffset === range.startOffset;
    if (!alignRangeToWords(range)) return false;
    try {
      if (startsFirst) {
        sel.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
      } else {
        sel.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
      }
    } catch {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  }

  selectionDetails(info) {
    const ranges = info.parts.map((part) => {
      const box = part.container;
      const paras = [...box.querySelectorAll('p, .para-card')].filter((el) => !el.closest(SKIP));
      return {
        containerKey: box.dataset.hl,
        start: part.start,
        end: part.end,
        paragraphs: paras.flatMap((el, index) => (info.range.intersectsNode(el) ? [index + 1] : [])),
      };
    });
    return { text: info.text, ranges };
  }

  recordSelection(info, method) {
    const details = this.selectionDetails(info);
    const fingerprint = JSON.stringify(details);
    if (fingerprint === this.lastSelection) return;
    this.lastSelection = fingerprint;
    this.store.onEvent?.('selection', { ...details, method });
  }

  /** 与当前选区有重叠的高亮 id。 */
  highlightIdsInSelection(info) {
    const ids = new Set();
    for (const part of info.parts) {
      const key = part.container.dataset.hl;
      for (const rec of this.store.get(key)) {
        if (rec.start < part.end && rec.end > part.start) ids.add(rec.id);
      }
    }
    return ids;
  }

  clearSelection(info) {
    for (const id of this.highlightIdsInSelection(info)) this.clear(id);
    window.getSelection()?.removeAllRanges();
    this.closeMenu();
  }

  /** 选中内容所在的那一句，供生词本记录「原句」。 */
  sentenceFor(info) {
    const part = info?.parts?.[0];
    if (!part) return String(info?.text || '').trim();
    const full = collectTextNodes(part.container)
      .map((node) => node.data)
      .join('');
    let from = Math.max(0, part.start - 160);
    let to = Math.min(full.length, part.end + 200);
    const before = full.slice(from, part.start);
    const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('? '), before.lastIndexOf('! '), before.lastIndexOf('\n'));
    if (cut >= 0) from += cut + (before[cut] === '\n' ? 1 : 2);
    const after = full.slice(part.end, to);
    const stop = after.search(/[.?!](\s|$)/);
    if (stop >= 0) to = part.end + stop + 1;
    const body = full.slice(from, to).replace(/\s+/g, ' ').trim();
    return `${from > 0 ? '…' : ''}${body}${to < full.length ? '…' : ''}`;
  }

  /** 把容器里的高亮全部拆掉再按当前数据重画（数据改了之后用，避免重复包裹）。 */
  reflow() {
    for (const box of hlContainers(this.root)) {
      dissolveMarks(box.querySelectorAll('mark.hl'));
      box.normalize();
      this._paintContainer(box);
    }
  }

  /** 选中范围内各类标记的数量（高亮/笔记/长难句/生词/定位句）。 */
  marksInSelection(info) {
    const groups = { hl: [], note: [], long: [] };
    for (const id of this.highlightIdsInSelection(info)) {
      const found = this.findRecord(id);
      if (!found || found.rec.hidden) continue;
      const bucket = found.rec.note != null ? 'note' : found.rec.long ? 'long' : 'hl';
      groups[bucket].push(id);
    }
    return {
      hl: groups.hl,
      note: groups.note,
      long: groups.long,
      words: this.store.words?.inText?.(info.text) || [],
      locate: this.store.locate?.inRange?.(info.range) || [],
    };
  }

  /** 隐藏/显示一条高亮（含笔记、长难句）记录；隐藏只是不再画出来，数据还在。 */
  setHidden(id, hidden) {
    let touched = false;
    for (const box of hlContainers(this.root)) {
      const list = this.store.get(box.dataset.hl);
      if (!list.some((rec) => rec.id === id)) continue;
      this.store.set(
        box.dataset.hl,
        list.map((rec) => (rec.id === id ? { ...rec, hidden } : rec))
      );
      touched = true;
    }
    if (!touched) return false;
    this.reflow();
    this.store.onChange?.();
    return true;
  }

  recordHidden(id) {
    const found = this.findRecord(id);
    if (!found || found.rec.hidden) return false;
    this.setHidden(id, true);
    pushUndo({
      label: '已恢复隐藏的标记',
      run: () => {
        this.setHidden(id, false);
        toast('已恢复隐藏的标记', 'info', 2000);
      },
    });
    return true;
  }

  hideRecord(id) {
    if (!this.recordHidden(id)) return;
    toast('已隐藏这个标记（Ctrl+Z 可恢复）', 'info', 2400);
    this.closeMenu();
  }

  /** 「清除 / 隐藏」范围内的某一类标记；all=false 时只处理第一个。 */
  runBulk(action, type, all, info, kindFilter = null) {
    const marks = this.marksInSelection(info);
    if (type === 'words') {
      const picked = all ? marks.words : marks.words.slice(0, 1);
      for (const word of picked) {
        if (action === 'clear') this.store.words?.clear?.(word);
        else this.store.words?.hide?.(word);
      }
      return picked.length;
    }
    if (type === 'locate') {
      const pool = kindFilter ? marks.locate.filter((item) => item.kind === kindFilter) : marks.locate;
      const picked = all ? pool : pool.slice(0, 1);
      for (const item of picked) {
        if (action === 'clear') this.store.locate?.clear?.(item);
        else this.store.locate?.hide?.(item);
      }
      return picked.length;
    }
    const picked = all ? marks[type] : marks[type].slice(0, 1);
    for (const id of picked) {
      if (action === 'clear') this.clear(id, { keepMenu: true });
      else this.recordHidden(id);
    }
    return picked.length;
  }

  /** 悬停「清除 / 隐藏」时在旁边展开的类型列表（高亮、笔记、长难句、生词、定位句、全部）。 */
  openSubMenu(action, button, info) {
    this.closeSubMenu();
    const marks = this.marksInSelection(info);
    const rows = [
      ['高亮', 'hl', marks.hl.length],
      ['笔记', 'note', marks.note.length],
      ['长难句', 'long', marks.long.length],
      ['生词', 'words', marks.words.length],
      ['定位句', 'locate', marks.locate.length],
    ].filter((row) => row[2] > 0);
    if (!rows.length) return;
    const sub = h('div', { class: 'hl-menu hl-sub', role: 'menu' });
    const locateKinds = new Set(marks.locate.map((item) => item.kind));
    rows.forEach(([label, type]) => {
      const btn = menuButton(label, null);
      if (type === 'locate' && locateKinds.size > 1) {
        // 两种定位句都在：悬停再展开「我的定位句 / 正确的定位句」
        btn.classList.add('has-sub');
        btn.addEventListener('mouseenter', () => this.openSubMenu2(action, btn, info, marks));
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openSubMenu2(action, btn, info, marks);
        });
      } else {
        btn.addEventListener('click', () => {
          const done = this.runBulk(action, type, true, info);
          toast(`${action === 'clear' ? '已清除' : '已隐藏'}${label} ${done} 处`, 'ok', 1900);
          this.closeMenu();
        });
      }
      sub.append(btn);
    });
    sub.append(
      menuButton('全部', () => {
        let done = 0;
        for (const [label, type] of rows) done += this.runBulk(action, type, true, info);
        toast(`${action === 'clear' ? '已清除' : '已隐藏'} ${done} 处标记`, 'ok', 1900);
        this.closeMenu();
      })
    );
    for (const item of sub.querySelectorAll(':scope > button')) {
      if (item.classList.contains('has-sub')) continue;
      item.addEventListener('mouseenter', () => this.closeSubMenu2());
    }
    document.body.appendChild(sub);
    // 列表放在按钮正下方（宽度、行高和原来一样）
    const anchor = button.getBoundingClientRect();
    const width = sub.offsetWidth;
    const height = sub.offsetHeight;
    const left = Math.min(Math.max(8, anchor.left), window.innerWidth - width - 8);
    const below = anchor.bottom + 3;
    const up = Math.max(8, anchor.top - height - 3);
    sub.style.left = `${left}px`;
    sub.style.top = `${below + height > window.innerHeight - 8 ? up : below}px`;
    sub.addEventListener('mousedown', (e) => e.stopPropagation());
    sub.addEventListener('mouseenter', () => this.cancelHoverClose());
    sub.addEventListener('mouseleave', () => this.scheduleHoverClose());
    this._sub = sub;
  }

  /** 定位句的第三级菜单：单独处理「我的定位句」或「正确的定位句」。 */
  openSubMenu2(action, button, info, marks) {
    this.closeSubMenu2();
    const sub = h('div', { class: 'hl-menu hl-sub hl-sub2', role: 'menu' });
    const counts = {
      mine: marks.locate.filter((item) => item.kind === 'mine').length,
      correct: marks.locate.filter((item) => item.kind === 'correct').length,
    };
    const entries = [
      ['mine', '我的定位句', counts.mine],
      ['correct', '正确的定位句', counts.correct],
    ].filter((entry) => entry[2] > 0);
    for (const [kind, label] of entries) {
      sub.append(
        menuButton(label, () => {
          const done = this.runBulk(action, 'locate', true, info, kind);
          toast(`${action === 'clear' ? '已清除' : '已隐藏'}${label} ${done} 处`, 'ok', 1900);
          this.closeMenu();
        })
      );
    }
    if (entries.length > 1) {
      sub.append(
        menuButton('两种都处理', () => {
          const done = this.runBulk(action, 'locate', true, info);
          toast(`${action === 'clear' ? '已清除' : '已隐藏'}定位句 ${done} 处`, 'ok', 1900);
          this.closeMenu();
        })
      );
    }
    document.body.appendChild(sub);
    const anchor = button.getBoundingClientRect();
    const width = sub.offsetWidth;
    const height = sub.offsetHeight;
    let left = anchor.right + 3;
    if (left + width > window.innerWidth - 8) left = Math.max(8, anchor.left - width - 3);
    sub.style.left = `${left}px`;
    sub.style.top = `${Math.min(Math.max(8, anchor.top - 2), window.innerHeight - height - 8)}px`;
    sub.addEventListener('mousedown', (e) => e.stopPropagation());
    sub.addEventListener('mouseenter', () => this.cancelHoverClose());
    sub.addEventListener('mouseleave', () => this.scheduleHoverClose());
    this._sub2 = sub;
  }

  /** 鼠标离开菜单后稍等一下再收，避免从主菜单移到浮窗时闪断。 */
  scheduleHoverClose() {
    this.cancelHoverClose();
    this._hoverTimer = setTimeout(() => {
      this._hoverTimer = null;
      this.closeSubMenu();
    }, 170);
  }

  cancelHoverClose() {
    if (this._hoverTimer) clearTimeout(this._hoverTimer);
    this._hoverTimer = null;
  }

  closeSubMenu2() {
    this._sub2?.remove();
    this._sub2 = null;
  }

  closeSubMenu() {
    this.closeSubMenu2();
    this._sub?.remove();
    this._sub = null;
  }

  /** 选区是不是在 AI 助手面板里（那里只给「添加笔记」）。 */
  inAiPanel(info) {
    return !!info?.parts?.[0]?.container?.closest?.('.ai-drawer');
  }

  /** 文档上的 mousedown：点菜单外就收起，点了划词区就作废上次的选区指纹。 */
  _documentDown(e) {
    const layers = [this.menu, this._sub, this._sub2];
    const inside = layers.some((layer) => !!layer && layer.contains(e.target));
    if (!inside) this.closeMenu();
    if (e.target.closest?.('[data-hl]') && this.root.contains(e.target)) this.lastSelection = null;
  }

  /** 文档上的 keydown：Esc 收菜单，其余按快捷键分派。 */
  _documentKey(e) {
    if (e.key === 'Escape') {
      this.closeMenu();
      return;
    }
    // 快捷键：Ctrl/Cmd+M 高亮，Alt+M 笔记（选中后直接写），Alt+L 或 Ctrl/Cmd+I 长难句（Ctrl/Cmd+L 也行，没选中时会落到地址栏），Ctrl/Cmd+B 加入生词本
    const withCtrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    const withAlt = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (!withCtrl && !withAlt) return;
    if (isTypingTarget(e.target)) return;
    const key = String(e.key || '').toLowerCase();
    const allowed = withAlt ? ALT_KEYS.includes(key) : CTRL_KEYS.includes(key);
    if (!allowed) return;
    const info = this.selectionInfo();
    if (!info) return;
    if (withAlt && key === 'm') {
      // Alt+M：选中句子直接写笔记；选中的是高亮里的文字且已经带笔记，就改那一条
      e.preventDefault();
      this.closeMenu();
      this._noteOnSelection(info);
      return;
    }
    if (withAlt && DICT_KEYS.includes(key)) {
      // 朗读(Alt+P) / 释义(Alt+S) / 单词突围(Alt+T)：只对单个词，且只在回顾（做题时不给任何释义）
      if (!this.store.dict?.enabled?.()) return;
      const word = String(info.text || '').trim();
      if (!word || /\s/.test(word)) return;
      e.preventDefault();
      this.closeMenu();
      const rect = info.range.getBoundingClientRect();
      if (key === 'p') this.store.dict.speak(word);
      else if (key === 's') this.store.dict.lookup(word, rect, info);
      else this.store.dict.bt(word, rect, info);
      return;
    }
    if (key === 'b') {
      // 只有回顾模式才允许加生词本
      if (!this.store.dict?.enabled?.()) return;
      e.preventDefault();
      this.closeMenu();
      this.store.dict.add(String(info.text || ''), info.range.getBoundingClientRect(), info);
      return;
    }
    e.preventDefault();
    this.closeMenu();
    if (this.inAiPanel(info)) return; // AI 面板里不给高亮 / 长难句，笔记走 Alt+M
    if (key === 'm') this.add(info);
    else this.addLong(info);
  }

  /** Alt+M 的落地：选中的是高亮且带笔记就编辑，否则新建一条带笔记的高亮。 */
  _noteOnSelection(info) {
    // commonAncestorContainer 可能正好是 <mark> 本身（整段选中时），也可能是里面的文字节点；
    // 高亮可以嵌套，所以取最近的那一层，别往外多跳一级。
    const node = info.range.commonAncestorContainer;
    const host = node.nodeType === 1 ? node : node.parentElement;
    const markEl = host?.closest?.('mark.hl');
    const found = markEl ? this.findRecord(markEl.dataset.hlId) : null;
    if (found?.rec.note != null) this.editNote(markEl.dataset.hlId);
    else this.addWithNote(info);
  }

  /** 选区变化后记一次「用户选了什么」，150ms 防抖。 */
  _selectionChanged() {
    clearTimeout(this._selTimer);
    if (!this.selectionInfo()) {
      this.lastSelection = null;
      return;
    }
    this._selTimer = setTimeout(() => {
      const info = this.selectionInfo();
      if (info) this.recordSelection(info, 'selection');
    }, 150);
  }

  openMenu(x, y, info, mark) {
    this.closeMenu();
    const items = [];
    const text = info ? String(info.text || '').trim() : '';
    const multiWord = text.split(/\s+/).filter(Boolean).length >= 2;
    // 只有「一个英文单词」才给朗读 / 释义 / 单词突围 / 生词本；
    // 中文、短语、带标点的选区都不给（以前只看有没有空格，中文整句没空格也会冒出这四项）
    const singleWord = /^[A-Za-z][A-Za-z'’\-]{0,30}$/.test(text);
    // AI 助手面板里的选区：只给「✎ 添加笔记」，不给高亮 / 长难句 / 拆这句
    // （拆这句会把正在看的这段对话整个换成另一个话题）
    const inAi = this.inAiPanel(info);
    // 解析正文（.expl）里选中英文：除了高亮/笔记/长难句，也给「定位原文」
    const inExpl = !!info?.parts?.[0]?.container?.closest?.('.expl');
    if (info) {
      if (!inAi) {
        items.push(
          h('button', { type: 'button', onclick: () => this.add(info) }, h('span', { class: 'hl-swatch' }), '高亮')
        );
      }
      // AI 面板 / 解析里：把选中的英文原句拿去左栏原文里定位（只闪一下，不加标记、不改记录）
      if ((inAi || inExpl) && this.store.locateText) {
        items.push(
          menuButton('🔎 定位原文', () => {
            this.closeMenu();
            this.store.locateText(info.text);
          })
        );
      }
      items.push(menuButton(inAi ? '✎ 添加笔记' : '✎ 笔记', () => this.addWithNote(info)));
      // 长难句是整句功能，只选一个词时不出现
      if (multiWord && !inAi) items.push(menuButton('〰 长难句', () => this.addLong(info)));
      // 英文整句：问 AI 拆句 / 复制成一段提问（粘到任意 AI 对话框）
      // 做题（还没提交、看不到解析）时这两项不出现，避免做题中被 AI 带路
      const aiReady = !this.store.ai?.available || this.store.ai.available();
      if (multiWord && !inAi && aiReady && this.store.ai && /[A-Za-z]{2,}/.test(text)) {
        if (this.store.ai.ask) {
          items.push(
            menuButton('🤖 拆这句', () => {
              this.closeMenu();
              this.store.ai.ask(info);
            })
          );
        }
        if (this.store.ai.copy) {
          items.push(
            menuButton('📋 复制提问', () => {
              this.closeMenu();
              this.store.ai.copy(info);
            })
          );
        }
      }
      if (singleWord) {
        const rect = info.range.getBoundingClientRect();
        // 朗读 / 释义 / 单词突围 只在回顾出现；生词本做题、回顾都能加
        if (this.store.dict?.enabled?.()) {
          items.push(
            menuButton('🔊 朗读', () => {
              this.closeMenu();
              this.store.dict.speak(text);
            })
          );
          items.push(
            menuButton('📖 释义', () => {
              this.closeMenu();
              this.store.dict.lookup(text, rect, info);
            })
          );
          items.push(
            menuButton('🔍 单词突围', () => {
              this.closeMenu();
              this.store.dict.bt(text, rect, info);
            })
          );
        }
        items.push(
          menuButton('＋ 生词本', () => {
            this.closeMenu();
            this.store.dict.add(text, rect, info);
          })
        );
      }
    }
    const markEl = mark || (info && info.range.commonAncestorContainer.parentElement?.closest?.('mark.hl'));
    if (markEl) {
      const hlId = markEl.dataset.hlId;
      const rec = this.findRecord(hlId);
      if (rec?.rec.note != null) items.push(menuButton('✎ 编辑笔记', () => this.editNote(hlId)));
      if (!info) {
        items.push(menuButton('✕ 清除 Clear', () => this.clear(hlId)));
        items.push(menuButton('👁 隐藏', () => this.hideRecord(hlId)));
      }
    }
    if (items.length === 0) return;

    // 只有选中范围里真的存在标记，才显示「清除 / 隐藏」（和上面这些同一行，悬停展开类型列表）
    let clearBtn = null;
    let hideBtn = null;
    if (info && text) {
      const marks = this.marksInSelection(info);
      const total = marks.hl.length + marks.note.length + marks.long.length + marks.words.length + marks.locate.length;
      if (total > 0) {
        hideBtn = h('button', { type: 'button', class: 'hl-menu-more' }, '👁 隐藏');
        clearBtn = h('button', { type: 'button', class: 'hl-menu-more' }, '✕ 清除');
        items.push(hideBtn, clearBtn);
      }
    }

    const menu = h('div', { class: 'hl-menu', role: 'menu' }, items);
    document.body.appendChild(menu);
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;

    // 位置：优先放在所选内容的上方，放不下再放下面
    const anchor = info?.range?.getBoundingClientRect?.() || markEl?.getBoundingClientRect?.();
    let left = x - width / 2;
    let top = y - height - 30;
    if (anchor && (anchor.width || anchor.height)) {
      left = anchor.left + anchor.width / 2 - width / 2;
      top = anchor.top - height - 10;
      if (top < 8) top = anchor.bottom + 10;
    }
    menu.style.left = `${Math.min(Math.max(8, left), window.innerWidth - width - 8)}px`;
    menu.style.top = `${Math.min(Math.max(8, top), window.innerHeight - height - 8)}px`;
    this.menu = menu;
    menu.addEventListener('mouseenter', () => this.cancelHoverClose());
    menu.addEventListener('mouseleave', () => this.scheduleHoverClose());
    menu.addEventListener('mousedown', (e) => {
      if (!e.target.closest?.('.hl-menu-more')) this.closeSubMenu();
    });

    for (const btn of items) {
      if (btn === clearBtn || btn === hideBtn) continue;
      btn.addEventListener('mouseenter', () => this.closeSubMenu());
    }
    if (clearBtn) clearBtn.addEventListener('mouseenter', () => this.openSubMenu('clear', clearBtn, info));
    if (hideBtn) hideBtn.addEventListener('mouseenter', () => this.openSubMenu('hide', hideBtn, info));
    for (const btn of [clearBtn, hideBtn]) {
      if (!btn) continue;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn === clearBtn ? 'clear' : 'hide';
        if (this._sub) this.closeSubMenu();
        else this.openSubMenu(action, btn, info);
      });
    }
  }

  closeMenu() {
    this.cancelHoverClose();
    this.closeSubMenu();
    this.closeSubMenu2();
    this.menu?.remove();
    this.menu = null;
    this._keepMenu = false;
  }

  findRec(container, id) {
    return this.store.get(container.dataset.hl).find((rec) => rec.id === id) || null;
  }

  findRecord(id) {
    for (const box of hlContainers(this.root)) {
      const list = this.store.get(box.dataset.hl);
      const rec = list.find((item) => item.id === id);
      if (rec) return { container: box, list, rec };
    }
    return null;
  }

  addLong(info) {
    return this.add(info, null, { long: true });
  }

  add(info, note = null, options = {}) {
    const id = uid(options.long ? 'ls' : 'hl');
    const details = this.selectionDetails(info);
    for (const part of info.parts) {
      const key = part.container.dataset.hl;
      let text = info.text;
      if (options.long) {
        // 长难句：空位只保留正确选项，并去掉空位编号和前后缀
        const cleaned = this.store.cleanLongText?.(info);
        if (cleaned) text = cleaned;
        text = String(text).slice(0, 600);
      } else {
        text = String(text).slice(0, 200);
      }
      const rec = { id, start: part.start, end: part.end, text };
      if (note != null) rec.note = note;
      if (options.long) {
        rec.long = true;
        const ctx = this.store.context?.();
        if (ctx) {
          if (ctx.q != null) rec.q = ctx.q;
          if (ctx.part) rec.part = ctx.part;
        }
      }
      this.store.set(key, [...this.store.get(key), rec]);
      paintRecord(part.container, rec);
    }
    window.getSelection()?.removeAllRanges();
    this.closeMenu();
    this._pushUndoAdd(id, info);
    this.store.onEvent?.('highlight_add', { ...details, highlightId: id, ...(note == null ? {} : { note }) });
    this.store.onChange?.();
    return id;
  }

  /** 登记「撤销这次新增」：把刚写进存储的几条记录删掉并拆掉对应的 mark。 */
  _pushUndoAdd(id, info) {
    const touched = info.parts
      .map((part) => ({ key: part.container.dataset.hl, rec: this.findRec(part.container, id) }))
      .filter((item) => item.rec);
    pushUndo({
      label: '已撤销标记',
      run: () => {
        for (const { key, rec } of touched) {
          const list = this.store.get(key);
          if (!list.some((item) => item.id === rec.id)) continue;
          this.store.set(
            key,
            list.filter((item) => item.id !== rec.id)
          );
          for (const box of hlContainers(this.root)) {
            if (box.dataset.hl === key) stripMarks(box, rec.id);
          }
        }
        this.store.onChange?.();
        this.closeMenu();
        toast('已撤销标记', 'info', 1500);
      },
    });
  }

  async addWithNote(info) {
    this.closeMenu();
    const typed = await notePrompt('', info.text);
    if (typed != null) this.add(info, typed);
  }

  async editNote(id) {
    this.closeMenu();
    const found = this.findRecord(id);
    if (!found) return;
    const typed = await notePrompt(found.rec.note || '', found.rec.text || '');
    if (typed == null) return;
    const previousNote = found.rec.note ?? null;
    for (const box of hlContainers(this.root)) {
      const list = this.store.get(box.dataset.hl);
      if (!list.some((item) => item.id === id)) continue;
      this.store.set(
        box.dataset.hl,
        list.map((item) => (item.id === id ? { ...item, note: typed } : item))
      );
      for (const mark of box.querySelectorAll(`mark.hl[data-hl-id="${id}"]`)) {
        mark.title = typed;
        mark.classList.add('hl-note');
      }
    }
    if (previousNote !== typed) {
      this.store.onEvent?.('note_edit', { highlightId: id, text: found.rec.text, previousNote, note: typed });
    }
    this.store.onChange?.();
  }

  /** 登记「撤销这次清除」：把删掉的记录按原样写回去并重新画出来。 */
  _pushUndoClear(removed) {
    pushUndo({
      label: '已恢复标记',
      run: () => {
        for (const { key, rec } of removed) {
          const list = this.store.get(key);
          if (list.some((item) => item.id === rec.id)) continue;
          this.store.set(key, [...list, rec]);
          for (const box of hlContainers(this.root)) {
            if (box.dataset.hl === key) paintRecord(box, rec);
          }
        }
        this.store.onChange?.();
        toast('已恢复标记', 'info', 1500);
      },
    });
  }

  clear(id, { keepMenu = false } = {}) {
    const found = this.findRecord(id);
    const removed = [];
    for (const box of hlContainers(this.root)) {
      const list = this.store.get(box.dataset.hl);
      const rec = list.find((item) => item.id === id);
      if (!rec) continue;
      removed.push({ key: box.dataset.hl, rec });
      this.store.set(
        box.dataset.hl,
        list.filter((item) => item.id !== id)
      );
      stripMarks(box, id);
    }
    if (removed.length) this._pushUndoClear(removed);
    if (!keepMenu && !this._keepMenu) this.closeMenu();
    if (found) this.store.onEvent?.('highlight_remove', { highlightId: id, text: found.rec.text });
    this.store.onChange?.();
  }
}

/** 笔记编辑弹窗：返回用户写的内容；取消返回 null。 */
function notePrompt(initial, quote) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('overlay-root');
    const input = h('textarea', { class: 'note-input', rows: 4, placeholder: '写下你的笔记…' });
    input.value = initial;
    const quoteBox = quote ? h('blockquote', { class: 'note-quote', html: esc(quote.slice(0, 160)) }) : null;
    const head = h('div', { class: 'modal-head' }, h('h2', {}, '笔记 Notes'));
    const body = h('div', { class: 'modal-body' }, quoteBox, input);
    const finish = (value) => {
      dialog.remove();
      resolve(value);
    };
    const cancel = h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, '取消');
    const save = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => finish(input.value.trim()) }, '保存');
    const foot = h('div', { class: 'modal-foot' }, cancel, save);
    const dialog = h('div', { class: 'modal-wrap' }, h('div', { class: 'modal', role: 'dialog', 'aria-label': '笔记' }, head, body, foot));
    overlay.append(dialog);
    // 笔记框自己也收键盘：Esc 取消、回车保存（焦点在 textarea 里，外面 exam.js 的换题键不会触发）
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === 'Enter' && !e.shiftKey) {
        // 回车保存；Shift+Enter 换行
        e.preventDefault();
        e.stopPropagation();
        finish(input.value.trim());
      }
    });
    input.focus();
  });
}
