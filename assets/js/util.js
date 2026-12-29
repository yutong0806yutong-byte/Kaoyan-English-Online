// 通用小工具：转义、轻量 Markdown、DOM 构造、格式化、弹窗、剪贴板。

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

export function esc(value) {
  return String(value ?? '').replace(/[&<>"]/g, (ch) => HTML_ESCAPES[ch]);
}

function inlineMd(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/【([^】]{1,12})】/g, '<span class="tag">$1</span>');
}

const TABLE_RULE = /^[\s|:\-]+$/;
const BULLET = /^\s*[-*]\s+/;
const NUMBERED = /^\s*\d+[.、)]\s+/;

function splitCells(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim());
}

function startsTable(lines, idx) {
  const line = lines[idx];
  if (!line.trim().startsWith('|')) return false;
  const rule = lines[idx + 1];
  return !!rule && TABLE_RULE.test(rule) && rule.includes('-');
}

function startsBlock(lines, idx) {
  const line = lines[idx] || '';
  if (!line.trim()) return true;
  if (startsTable(lines, idx)) return true;
  if (line.trim().startsWith('>')) return true;
  return BULLET.test(line) || NUMBERED.test(line);
}

/** 说明类富文本：表格、引用、有序/无序列表、**加粗**、【标签】、段落。 */
export function richText(source) {
  if (!source) return '';
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  const takeTable = () => {
    const head = splitCells(lines[i]);
    i += 2; // 表头 + 分隔行
    const body = [];
    while (i < lines.length && lines[i].trim().startsWith('|')) body.push(splitCells(lines[i++]));
    const th = head.map((c) => `<th>${inlineMd(c)}</th>`).join('');
    const tr = body.map((r) => '<tr>' + r.map((c) => `<td>${inlineMd(c)}</td>`).join('') + '</tr>').join('');
    blocks.push(`<table class="md-table"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`);
  };

  const takeQuote = () => {
    const rows = [];
    while (i < lines.length && lines[i].trim().startsWith('>')) {
      rows.push(lines[i++].trim().replace(/^>\s?/, ''));
    }
    blocks.push('<blockquote class="md-quote">' + rows.map((r) => inlineMd(r)).join('<br>') + '</blockquote>');
  };

  const takeList = (pattern, tag) => {
    const items = [];
    while (i < lines.length && pattern.test(lines[i])) items.push(inlineMd(lines[i++].replace(pattern, '')));
    blocks.push(`<${tag} class="md-list">` + items.map((x) => `<li>${x}</li>`).join('') + `</${tag}>`);
  };

  const takeParagraph = () => {
    const rows = [];
    while (i < lines.length && !startsBlock(lines, i)) rows.push(lines[i++]);
    if (rows.length) blocks.push('<p>' + rows.map((r) => inlineMd(r)).join('<br>') + '</p>');
  };

  while (i < lines.length) {
    if (!lines[i].trim()) {
      i += 1;
    } else if (startsTable(lines, i)) {
      takeTable();
    } else if (lines[i].trim().startsWith('>')) {
      takeQuote();
    } else if (BULLET.test(lines[i])) {
      takeList(BULLET, 'ul');
    } else if (NUMBERED.test(lines[i])) {
      takeList(NUMBERED, 'ol');
    } else {
      takeParagraph();
    }
  }
  return blocks.join('');
}

/** 写作题干：按行处理，支持 "> " 引用块（邮件）和 "|" 表格。 */
export function promptText(source) {
  const lines = String(source || '').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('|')) {
      const raw = [];
      while (i < lines.length && lines[i].startsWith('|')) raw.push(lines[i++]);
      const rows = raw
        .filter((r) => !/^\|\s*:?-{2,}/.test(r))
        .map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      const head = rows.shift() || [];
      const body = rows.map((r) => '<tr>' + r.map((c) => `<td>${esc(c)}</td>`).join('') + '</tr>').join('');
      blocks.push(
        `<table class="prompt-table"><thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>` +
          `<tbody>${body}</tbody></table>`
      );
      continue;
    }
    if (line.startsWith('>')) {
      const quoted = [];
      while (i < lines.length && lines[i].startsWith('>')) quoted.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push(
        `<blockquote class="prompt-mail">${quoted.map((l) => `<p>${esc(l) || '&nbsp;'}</p>`).join('')}</blockquote>`
      );
      continue;
    }
    if (line.startsWith('## ')) blocks.push(`<p class="prompt-caption">${esc(line.slice(3))}</p>`);
    else if (line.trim()) blocks.push(`<p>${esc(line)}</p>`);
    i += 1;
  }
  return blocks.join('');
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const key of Object.keys(attrs || {})) {
    const value = attrs[key];
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function $(selector, root = document) {
  return root.querySelector(selector);
}

export function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function countWords(text) {
  const words = String(text || '').match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g);
  return words ? words.length : 0;
}

const two = (n) => String(n).padStart(2, '0');

export function fmtClock(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return hh ? `${hh}:${two(mm)}:${two(ss)}` : `${two(mm)}:${two(ss)}`;
}

export function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  if (hh) return `${hh} 小时 ${mm} 分`;
  if (mm) return `${mm} 分 ${ss} 秒`;
  return `${ss} 秒`;
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function fmtScore(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function uid(prefix = 'id') {
  const stamp = Date.now().toString(36);
  const noise = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${stamp}${noise}`;
}

let toastTimer = 0;

export function toast(msg, kind = 'info', ms = 3200) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', role: 'status' });
    document.body.append(el);
  }
  el.className = `toast show ${kind}`;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/** 弹窗：resolve 出被点按钮的 value（关掉或点背景是 null）。 */
export function modal({
  title,
  body,
  buttons = [{ label: '确定', value: true, primary: true }],
  wide = false,
  dismissible = true,
  className = '',
}) {
  return new Promise((resolve) => {
    const host = document.getElementById('overlay-root');
    const lastFocus = document.activeElement;

    const dialogClass = ['modal', wide ? 'modal-wide' : '', className].filter(Boolean).join(' ');

    const bodyEl =
      typeof body === 'string'
        ? h('div', { class: 'modal-body', html: body })
        : h('div', { class: 'modal-body' }, body);

    const finish = (value) => {
      wrap.remove();
      document.removeEventListener('keydown', onEsc, true);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
      resolve(value);
    };

    const onEsc = (e) => {
      if (e.key !== 'Escape' || !dismissible) return;
      e.stopPropagation();
      finish(null);
    };

    const footerButtons = buttons.map((b) => {
      const cls = ['btn', b.primary ? 'btn-primary' : '', b.danger ? 'btn-danger' : ''].filter(Boolean).join(' ');
      return h(
        'button',
        {
          class: cls,
          type: 'button',
          onclick: () => finish(typeof b.value === 'function' ? b.value(bodyEl) : b.value),
        },
        b.label
      );
    });

    const head = title
      ? h(
          'div',
          { class: 'modal-head' },
          h('h2', {}, title),
          dismissible
            ? h('button', { class: 'icon-btn', 'aria-label': '关闭', type: 'button', onclick: () => finish(null) }, '✕')
            : null
        )
      : null;

    const wrap = h(
      'div',
      {
        class: 'modal-wrap',
        onmousedown: (e) => {
          if (e.target === wrap && dismissible) finish(null);
        },
      },
      h(
        'div',
        { class: dialogClass, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || '' },
        head,
        bodyEl,
        footerButtons.length ? h('div', { class: 'modal-foot' }, footerButtons) : null
      )
    );

    host.append(wrap);
    document.addEventListener('keydown', onEsc, true);
    const focusable =
      footerButtons.find((b) => b.classList.contains('btn-primary')) || footerButtons[0] || wrap.firstChild;
    if (focusable) focusable.focus();
  });
}

/** 复制到剪贴板：优先 Clipboard API，被拒时退回隐藏 textarea + execCommand。 */
export async function copyText(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 没权限或非安全上下文，走下面的老办法
  }
  try {
    const sink = h('textarea', { class: 'copy-sink', 'aria-hidden': 'true', tabindex: '-1' });
    sink.value = value;
    document.body.append(sink);
    sink.select();
    const ok = document.execCommand('copy');
    sink.remove();
    return ok;
  } catch {
    return false;
  }
}
