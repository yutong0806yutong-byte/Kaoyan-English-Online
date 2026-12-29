// 哈希路由：把 #/xxx 映射到各视图；exam 视图会返回一个清理函数。

import { h, toast } from './util.js';
import { applySettings, watchSystemTheme } from './store.js';
import { renderHome, renderPaper, renderHistory, renderWrong } from './home.js';
import { renderResult } from './result.js';
import { mountExam } from './exam.js';
import { renderWordbookPage } from './wordbook.js';
import { renderLongs, renderNotes } from './books.js';
import { initDiskBackup } from './diskbackup.js';

const root = document.getElementById('app');
let teardown = null;

/** #/exam/2020?q=21&from=wrong → { segs: ['exam', '2020'], query: { q: '21', from: 'wrong' } } */
function readHash() {
  const text = location.hash.replace(/^#/, '') || '/';
  const cut = text.indexOf('?');
  const path = cut >= 0 ? text.slice(0, cut) : text;
  const qs = cut >= 0 ? text.slice(cut + 1) : '';
  return { segs: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs)) };
}

/** 不带 exam 的普通视图；第一个路径段就是视图名。 */
const VIEWS = {
  '': (el) => renderHome(el),
  history: (el) => renderHistory(el),
  wrong: (el, id) => renderWrong(el, id),
  paper: (el, id) => renderPaper(el, id),
  result: (el, id) => renderResult(el, id),
  words: (el) => renderWordbookPage(el),
  longs: (el) => renderLongs(el),
  notes: (el) => renderNotes(el),
};

const NEEDS_ID = new Set(['paper', 'result']);

/** 换页前把上一页的残留（浮层菜单、弹窗、清理函数）都收掉。 */
function wipe() {
  if (teardown) {
    try {
      teardown();
    } catch (err) {
      console.error(err);
    }
    teardown = null;
  }
  for (const el of document.querySelectorAll('.hl-menu, .slot-picker, .modal-wrap')) el.remove();
  const tip = document.getElementById('toast');
  if (tip) tip.classList.remove('show');
}

function crash(err) {
  console.error(err);
  root.innerHTML = '';
  root.append(
    h(
      'div',
      { class: 'page narrow' },
      h('h1', {}, '加载失败'),
      h('p', {}, String(err.message || err)),
      h('p', { class: 'muted' }, '请通过本地静态服务器访问（例如在项目目录运行 python3 -m http.server），直接双击打开 HTML 文件时浏览器会阻止读取数据。'),
      h('a', { class: 'btn btn-primary', href: '#/' }, '返回首页')
    )
  );
}

async function route() {
  wipe();
  const { segs, query } = readHash();
  const [name, id] = segs;
  document.body.dataset.view = name || 'home';
  window.scrollTo(0, 0);
  try {
    if (name === 'exam' && id) {
      teardown = await mountExam(root, id, query);
      return;
    }
    const view = VIEWS[name || ''];
    if (!view || (NEEDS_ID.has(name) && !id)) {
      location.hash = '#/';
      return;
    }
    await view(root, id, query);
  } catch (err) {
    crash(err);
  }
}

applySettings();
watchSystemTheme();
window.addEventListener('hashchange', route);
try {
  if (await initDiskBackup()) toast('已从离线记录文件恢复', 'ok', 4000);
} catch {
  // 本机备份接口不可用时，localStorage 照常工作
}
route();
