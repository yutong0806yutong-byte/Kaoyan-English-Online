// 网站首页（卷子列表）、专项练习的设置页、练习记录、错题本。
// 页面结构和类名必须和样式表 / 路由约定保持一致，这里只做实现层面的整理。

import { esc, h, fmtDate, fmtDuration, fmtScore, uid, modal, toast } from './util.js';
import { attempts, exportAll, importAll, practiceTime, getHistorySort, setHistorySort, mistakes } from './store.js';
import { OBJECTIVE, SUBTYPE_CN, loadIndex, loadPaper, allParts, summarize, migrateSubmitted } from './data.js';
import { page } from './shell.js';

/** 在练习记录里找「客观题得分最高的一次全真模考」；没有这样的记录就返回 null。 */
function bestOf(records) {
  let top = null;
  for (const record of records) {
    if (record.status !== 'finished' || record.mode !== 'mock' || !record.result) continue;
    if (!top || record.result.objScore > top.result.objScore) top = record;
  }
  return top;
}

/** 建一条新的练习记录并落盘，返回它。字段名是存档格式，不要改。 */
function createAttempt(paperId, options) {
  const draft = {
    id: uid('a'),
    paperId,
    mode: options.mode,
    parts: options.parts || null,
    partLabel: options.partLabel || '',
    timeLimit: options.timeLimit,
    elapsed: 0,
    status: 'new',
    createdAt: Date.now(),
    answers: {},
    flags: {},
    submitted: {},
    selfScores: {},
    highlights: {},
    activity: [],
    readingTimes: {},
  };
  attempts.save(draft);
  return draft;
}

// 首页顶部的装饰插画：悬浮的试卷 + 蓝色轨迹。纯 SVG，跟着容器缩放。
const HERO_ART = `
<svg viewBox="0 0 660 304" xmlns="http://www.w3.org/2000/svg" focusable="false">
  <defs>
    <radialGradient id="hGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#b8e2fc" stop-opacity=".5"/>
      <stop offset="55%" stop-color="#d6eefd" stop-opacity=".22"/>
      <stop offset="100%" stop-color="#eef9ff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity=".95"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hContact" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#6fa9cf" stop-opacity=".32"/>
      <stop offset="100%" stop-color="#6fa9cf" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hArc" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#d9effd" stop-opacity="0"/>
      <stop offset="40%" stop-color="#c9e6fb" stop-opacity=".9"/>
      <stop offset="75%" stop-color="#c6e4fb" stop-opacity=".55"/>
      <stop offset="100%" stop-color="#d9effd" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="hBar" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#bfe7ff"/>
      <stop offset="45%" stop-color="#7cc7f6"/>
      <stop offset="100%" stop-color="#39a8f7"/>
    </linearGradient>
    <linearGradient id="hPaper" x1="0.1" y1="0" x2="0.75" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity=".99"/>
      <stop offset="58%" stop-color="#fdfeff" stop-opacity=".97"/>
      <stop offset="100%" stop-color="#eff9ff" stop-opacity=".92"/>
    </linearGradient>
    <linearGradient id="hEdge" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#d6e6f9" stop-opacity=".55"/>
      <stop offset="100%" stop-color="#d6e6f9" stop-opacity="0"/>
    </linearGradient>
    <clipPath id="hPaperClip"><rect x="330" y="44" width="158" height="208" rx="16"/></clipPath>
    <linearGradient id="hBottom" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="100%" stop-color="#d7e7fa" stop-opacity=".8"/>
    </linearGradient>
    <linearGradient id="hSheen" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity=".9"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="hRing" x1="0" y1="0" x2="1" y2="0.35">
      <stop offset="0%" stop-color="#bfe4fd" stop-opacity=".05"/>
      <stop offset="22%" stop-color="#9ad4fb" stop-opacity=".45"/>
      <stop offset="58%" stop-color="#5fb8f3" stop-opacity=".85"/>
      <stop offset="88%" stop-color="#39a8f7" stop-opacity="1"/>
      <stop offset="100%" stop-color="#2f9be6" stop-opacity=".85"/>
    </linearGradient>
    <filter id="hSoft" x="-45%" y="-45%" width="190%" height="190%">
      <feDropShadow dx="0" dy="14" stdDeviation="20" flood-color="#5b8bd6" flood-opacity=".18"/>
    </filter>
    <filter id="hInner" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="4" stdDeviation="7" flood-color="#6f96d4" flood-opacity=".14"/>
    </filter>
    <filter id="hBlur" x="-30%" y="-80%" width="160%" height="260%">
      <feGaussianBlur stdDeviation="5"/>
    </filter>
  </defs>

  <!-- 背景：两团柔光 + 两圈很淡的渐变细弧 -->
  <circle cx="452" cy="150" r="208" fill="url(#hGlow)"/>
  <circle cx="410" cy="120" r="132" fill="url(#hHalo)" opacity=".8"/>
  <circle cx="470" cy="152" r="150" fill="none" stroke="url(#hArc)" stroke-width="1.3"/>
  <circle cx="470" cy="152" r="108" fill="none" stroke="url(#hArc)" stroke-width="1" opacity=".8"/>

  <!-- 试卷在底面上的接触阴影，让它「浮」起来 -->
  <ellipse cx="420" cy="258" rx="126" ry="17" fill="url(#hContact)"/>

  <!-- 轨迹后半圈：从左侧绕到右侧，被试卷遮住 -->
  <path d="M 240.3 227.3 A 212 62 -14 0 1 651.7 124.7" fill="none"
        stroke="url(#hRing)" stroke-width="7" opacity=".28" filter="url(#hBlur)"/>
  <path d="M 240.3 227.3 A 212 62 -14 0 1 651.7 124.7" fill="none"
        stroke="url(#hRing)" stroke-width="2.8" stroke-linecap="round" opacity=".95"/>

  <!-- 蓝色缎带：藏在试卷后面，右侧露出来 -->
  <g transform="rotate(-14 432 156)">
    <rect x="466" y="46" width="46" height="204" rx="23" fill="url(#hBar)" opacity=".95"/>
    <rect x="472" y="52" width="10" height="192" rx="5" fill="#ffffff" opacity=".22"/>
  </g>

  <!-- 主试卷：底下先垫一片浅蓝，露出 3px 的纸厚 -->
  <g transform="rotate(-14 432 156)">
    <rect x="331" y="48" width="158" height="208" rx="16" fill="#dbe9fa"/>
  </g>
  <g transform="rotate(-14 432 156)" filter="url(#hSoft)">
    <rect x="330" y="44" width="158" height="208" rx="16" fill="url(#hPaper)" stroke="#e9f2ff" stroke-width="1.1"/>
    <rect x="330" y="44" width="158" height="96" rx="16" fill="url(#hSheen)" opacity=".55"/>
    <g clip-path="url(#hPaperClip)">
      <rect x="330" y="44" width="44" height="208" fill="url(#hEdge)"/>
      <rect x="330" y="190" width="158" height="62" fill="url(#hBottom)" opacity=".7"/>
    </g>
    <rect x="352" y="72" width="70" height="8" rx="4" fill="#c9ddfa"/>
    <rect x="352" y="94" width="112" height="6.5" rx="3.25" fill="#e0ebfc"/>
    <rect x="352" y="110" width="92" height="6.5" rx="3.25" fill="#e0ebfc"/>
    <rect x="352" y="126" width="104" height="6.5" rx="3.25" fill="#e0ebfc"/>
    <rect x="352" y="142" width="70" height="6.5" rx="3.25" fill="#e0ebfc"/>
    <rect x="352" y="160" width="112" height="1" fill="#e7f0fc"/>
    <rect x="352" y="176" width="86" height="6.5" rx="3.25" fill="#e6f0fd"/>
    <rect x="352" y="192" width="56" height="6.5" rx="3.25" fill="#e6f0fd"/>
    <rect x="352" y="214" width="34" height="6.5" rx="3.25" fill="#d3e5fa"/>
  </g>

  <!-- 轨迹前半圈：压在试卷上方，形成环绕 -->
  <path d="M 651.7 124.7 A 212 62 -14 0 1 240.3 227.3" fill="none"
        stroke="url(#hRing)" stroke-width="7" opacity=".22" filter="url(#hBlur)"/>
  <path d="M 651.7 124.7 A 212 62 -14 0 1 240.3 227.3" fill="none"
        stroke="url(#hRing)" stroke-width="2.8" stroke-linecap="round" opacity=".95"/>
  <circle cx="242" cy="226.5" r="4" fill="#2f9be6"/>
  <circle cx="242" cy="226.5" r="8" fill="#39a8f7" opacity=".16"/>
</svg>`;

// ============================================================ 首页 / 卷子列表

/** 「继续作答」里的一条：点进去回到那次没做完的练习。 */
function resumeItem(record) {
  const answered = Object.keys(record.answers || {}).length;
  const modeText = record.mode === 'mock' ? '全真模考' : `专项 · ${record.partLabel || ''}`;
  return h(
    'a',
    { class: 'cont-item', href: `#/exam/${record.id}` },
    h('b', {}, `${record.paperId} 年`),
    h('span', {}, modeText),
    h('span', { class: 'muted' }, `已用 ${fmtDuration(record.elapsed || 0)} · ${answered} 题已答`),
    h('span', { class: 'go' }, '继续 →')
  );
}

/** 「继续作答」整块：最多列最近六条没交卷的记录。 */
function resumeBlock(unfinished) {
  const items = [];
  for (const record of unfinished.slice(0, 6)) items.push(resumeItem(record));
  const heading = h('h2', {}, '继续作答');
  const list = h('div', { class: 'cont-list' }, items);
  return h('section', { class: 'block' }, heading, list);
}

/** 卷子卡片底部那行统计：练了几次、模考最好考多少。 */
function practiceLine(count, best) {
  if (!count) return '尚未练习';
  if (!best) return `练习 ${count} 次`;
  return `练习 ${count} 次 · 模考最佳客观题 ${fmtScore(best.result.objScore)}/${best.result.objMax}`;
}

/** 一张卷子卡片。 */
function paperCard(meta, records) {
  const mine = records.filter((record) => record.paperId === meta.id);
  const best = bestOf(mine);
  const topics = (meta.topics || []).map((topic) => h('span', {}, topic));
  const badge = `新题型 · ${SUBTYPE_CN[meta.partB] || meta.partB}`;
  return h(
    'article',
    { class: 'paper-card' },
    h('div', { class: 'pc-year' }, meta.year),
    h('div', { class: 'pc-meta' }, h('span', { class: 'pill' }, badge)),
    h('div', { class: 'pc-topics' }, topics),
    h('div', { class: 'pc-stat muted' }, practiceLine(mine.length, best)),
    h(
      'div',
      { class: 'pc-actions' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => startMock(meta.id) }, '全真模考'),
      h('a', { class: 'btn', href: `#/paper/${meta.id}` }, '专项练习')
    )
  );
}

export async function renderHome(app) {
  const index = await loadIndex();
  const records = attempts.list();
  const unfinished = records.filter((record) => record.status !== 'finished');

  const hero = h(
    'section',
    { class: 'hero' },
    h('div', { class: 'hero-copy' }, h('h1', {}, '考研英语（一）')),
    h('div', { class: 'hero-art', 'aria-hidden': 'true', html: HERO_ART })
  );

  const grid = h('div', { class: 'paper-grid' });
  for (const meta of index.papers) grid.append(paperCard(meta, records));

  const listBlock = h('section', { class: 'block' }, h('h2', {}, '历年真题'), grid);

  app.innerHTML = '';
  app.append(page('home', hero, unfinished.length ? resumeBlock(unfinished) : null, listBlock));
}

// ============================================================ 全真模考

const MOCK_INTRO =
  '<p>完整试卷：完形填空、阅读理解 A/B/C 节、小作文、大作文，共 52 题，满分 100 分。</p>' +
  '<p>考试时间 <b>180 分钟</b>，时间到自动交卷；完形、每篇阅读、新题型、翻译、写作均可单独提交。</p>';

/** 问一句再进考场（时间到会自动交卷，先提醒）。 */
async function startMock(paperId) {
  const mockTitle = `${paperId} 年 · 全真模考`;
  const go = await modal({
    title: mockTitle,
    body: MOCK_INTRO,
    buttons: [
      { label: '取消', value: false },
      { label: '进入考试', value: true, primary: true },
    ],
  });
  if (!go) return;
  const draft = createAttempt(paperId, { mode: 'mock', parts: null, timeLimit: 180 * 60 });
  location.hash = `#/exam/${draft.id}`;
}

// ============================================================ 专项练习的设置页

/** 同一个大题里的每个部分平分这个题大题的建议时长。 */
function partMinutes(parts, part) {
  let brothers = 0;
  for (const other of parts) if (other.section.id === part.section.id) brothers += 1;
  return part.section.minutes / brothers;
}

/** 一个可勾选的部分：题号区间放在右边的小字里。 */
function partChoice(part) {
  const seq = part.qNums;
  const range = seq.length > 1 ? `${seq[0]}–${seq[seq.length - 1]}` : `${seq[0]}`;
  return h(
    'label',
    { class: 'chk' },
    h('input', { type: 'checkbox', name: 'part', value: part.id }),
    h('span', {}, part.en === part.cn ? part.cn : `${part.en}`),
    h('small', { class: 'muted' }, `第 ${range} 题`)
  );
}

/** 一个大题（完形 / 阅读 A 节 / 翻译 ……）的分组框。 */
function sectionFieldset(parts, section) {
  const mine = parts.filter((part) => part.section.id === section.id);
  const sub = section.subtype ? ` · ${SUBTYPE_CN[section.subtype]}` : '';
  const note = ` · ${section.score} 分 · 建议 ${section.minutes} 分钟${sub}`;
  return h(
    'fieldset',
    { class: 'cfg-sec' },
    h('legend', {}, section.cn, h('span', { class: 'muted' }, note)),
    h('div', { class: 'cfg-parts' }, mine.map((part) => partChoice(part)))
  );
}

export async function renderPaper(app, paperId) {
  const paper = await loadPaper(paperId);
  const parts = allParts(paper);
  const form = h('form', { class: 'cfg' });

  const groups = paper.sections.map((section) => sectionFieldset(parts, section));

  // 快速选择：只换勾选状态，不改其它东西
  const presetSpecs = [
    { name: '全卷', ids: parts.map((part) => part.id) },
    { name: '客观题（完形+阅读 A/B）', ids: parts.filter((part) => OBJECTIVE.has(part.section.type)).map((part) => part.id) },
    { name: '完形填空', ids: ['cloze'] },
    { name: '阅读 A 节四篇', ids: ['text1', 'text2', 'text3', 'text4'] },
    { name: '新题型', ids: ['partB'] },
    { name: '翻译', ids: ['partC'] },
    { name: '写作', ids: ['writingA', 'writingB'] },
  ];
  const presetButtons = presetSpecs.map((preset) =>
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm',
        onclick: () => {
          form.querySelectorAll('input[name=part]').forEach((box) => {
            box.checked = preset.ids.includes(box.value);
          });
          delete form.dataset.touched;
          update();
        },
      },
      preset.name
    )
  );

  // 计时开关：倒计时（默认）或者正计时
  const timerOption = (value, label, checked) =>
    h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: 'timer', value, checked }), h('span', {}, label));

  const minutesInput = h('input', { type: 'number', name: 'minutes', min: 1, max: 300, class: 'num', value: 20 });
  const timerSel = h('div', { class: 'seg' }, timerOption('down', '倒计时', true), timerOption('up', '不限时（正计时）'));
  const summary = h('p', { class: 'cfg-summary' });

  /** 按当前勾选刷新「建议时长」和底部那行汇总。 */
  const update = () => {
    const picked = new FormData(form).getAll('part');
    let minutes = 0;
    let questionCount = 0;
    let points = 0;
    for (const part of parts) {
      if (!picked.includes(part.id)) continue;
      minutes += partMinutes(parts, part);
      questionCount += part.qNums.length;
      for (const question of part.group.questions) points += question.score;
    }
    const suggest = Math.round(minutes);
    if (!form.dataset.touched) minutesInput.value = suggest || 20;
    summary.textContent = picked.length
      ? `已选 ${picked.length} 个部分 · ${questionCount} 题 · ${fmtScore(points)} 分 · 建议用时约 ${suggest} 分钟`
      : '请至少选择一个部分';
  };

  minutesInput.addEventListener('input', () => {
    form.dataset.touched = '1';
  });

  form.addEventListener('change', (event) => {
    if (event.target.name === 'part') delete form.dataset.touched;
    const timerMode = new FormData(form).get('timer');
    minutesInput.disabled = timerMode === 'up';
    update();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const filled = new FormData(form);
    const picked = filled.getAll('part');
    if (!picked.length) return toast('请至少选择一个部分', 'warn');
    const chosen = parts.filter((part) => picked.includes(part.id));
    const whole = chosen.length === parts.length;
    const timeLimit = filled.get('timer') === 'up' ? 0 : Math.max(1, Number(filled.get('minutes')) || 20) * 60;
    const label = whole ? '全卷' : chosen.map((part) => part.cn).join('+');
    const draft = createAttempt(paperId, {
      mode: whole ? 'full' : 'practice',
      parts: whole ? null : picked,
      timeLimit,
      partLabel: label,
    });
    location.hash = `#/exam/${draft.id}`;
  });

  const clockBox = h(
    'fieldset',
    { class: 'cfg-sec' },
    h('legend', {}, '计时'),
    timerSel,
    h('label', { class: 'mins' }, '时长 ', minutesInput, ' 分钟')
  );
  const backHome = h('a', { class: 'btn', href: '#/' }, '返回');
  const submitBtn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, '开始练习');
  const footRow = h('div', { class: 'cfg-actions' }, backHome, submitBtn);

  form.append(
    h('div', { class: 'presets' }, h('span', { class: 'muted' }, '快速选择：'), presetButtons),
    ...groups,
    clockBox,
    summary,
    footRow
  );

  // 默认先勾完形，省得每次从零开始点
  const clozeBox = form.querySelector('input[value="cloze"]');
  clozeBox.checked = true;
  update();

  const heading = h('h1', {}, `${paper.year} 年考研英语（一）· 专项练习`);
  const blurb = h('p', { class: 'muted' }, '自由组合要练习的部分。每一部分（如单篇阅读）可单独提交，提交后立即批改并显示解析。');
  const narrow = h('div', { class: 'narrow' }, heading, blurb, form);

  app.innerHTML = '';
  app.append(page('home', narrow));
}

// ============================================================ 练习记录
// 点表头换排序字段，再点一次换方向；选择记在本机（getHistorySort / setHistorySort）。

const SORT_COLUMNS = [
  { key: 'time', label: '练习时间', first: 'desc' },
  { key: 'year', label: '试卷', first: 'desc' },
  { key: 'score', label: '得分', first: 'desc' },
];

/** 读出本机记住的排序；不认识的键和方向一律退回「练习时间 · 倒序」。 */
function currentSort() {
  const [savedKey, savedDir] = String(getHistorySort() || '').split('-');
  const known = SORT_COLUMNS.find((column) => column.key === savedKey);
  return { key: known ? known.key : 'time', dir: savedDir === 'asc' ? 'asc' : 'desc' };
}

/** 打平时一律新记录在前；按得分排时没有分数的（没交卷）永远沉底。 */
function sortHistory(items, sort) {
  const sign = sort.dir === 'asc' ? 1 : -1;
  const yearOf = (item) => Number(item.a.paperId) || 0;
  const compare = (left, right) => {
    if (sort.key === 'score') {
      const leftBlank = left.score == null;
      const rightBlank = right.score == null;
      if (leftBlank !== rightBlank) return leftBlank ? 1 : -1;
    }
    let diff = 0;
    if (sort.key === 'year') {
      diff = (yearOf(left) - yearOf(right)) * sign;
    } else if (sort.key === 'score') {
      if (left.score != null) diff = (left.score - right.score) * sign;
    } else {
      diff = (left.t - right.t) * sign;
    }
    return diff || right.t - left.t;
  };
  return items.slice().sort(compare);
}

/** 一条练习记录占一行。 */
function historyRow(entry, app) {
  const record = entry.a;
  const scoreCell =
    record.status === 'finished'
      ? entry.label || '—'
      : h('span', { class: 'pill' }, record.status === 'new' ? '未开始' : '进行中');
  const openCell =
    record.status === 'finished'
      ? h('a', { class: 'btn btn-sm', href: `#/result/${record.id}` }, '报告')
      : h('a', { class: 'btn btn-sm btn-primary', href: `#/exam/${record.id}?from=history` }, '继续');
  const removeBtn = h(
    'button',
    {
      class: 'btn btn-sm btn-ghost',
      type: 'button',
      onclick: async () => {
        const sure = await modal({
          title: '删除记录',
          body: '<p>删除后无法恢复，确定吗？</p>',
          buttons: [
            { label: '取消', value: false },
            { label: '删除', value: true, danger: true, primary: true },
          ],
        });
        if (!sure) return;
        attempts.remove(record.id);
        renderHistory(app);
      },
    },
    '删除'
  );
  return h(
    'tr',
    {},
    h('td', {}, fmtDate(practiceTime(record))),
    h('td', {}, `${record.paperId}`),
    h('td', {}, record.mode === 'mock' ? '全真模考' : record.partLabel || '专项'),
    h('td', {}, fmtDuration(record.elapsed || 0)),
    h('td', {}, scoreCell),
    h('td', { class: 'actions' }, openCell, removeBtn)
  );
}

/** 可点排序的表头。 */
function sortHeader(key, sort, app) {
  const column = SORT_COLUMNS.find((each) => each.key === key);
  const active = sort.key === key;
  const ascending = sort.dir === 'asc';
  const nextDir = active ? (ascending ? 'desc' : 'asc') : column.first;
  const title = active ? `当前按${column.label}${ascending ? '正序' : '倒序'}，再点一次切换` : `按${column.label}排序`;
  return h(
    'th',
    { class: active ? 'th-sorted' : '', 'aria-sort': active ? (ascending ? 'ascending' : 'descending') : 'none' },
    h(
      'button',
      {
        type: 'button',
        class: `th-sort${active ? ' on' : ''}`,
        title,
        onclick: () => {
          setHistorySort(`${key}-${nextDir}`);
          renderHistory(app);
        },
      },
      column.label,
      h('span', { class: 'th-arrow', 'aria-hidden': 'true' }, active ? (ascending ? '▲' : '▼') : '⇅')
    )
  );
}

export async function renderHistory(app) {
  // 先把每条记录算成一个可排序的小对象：t 用来排时间，score / label 是分数那一列
  const entries = [];
  for (const record of attempts.list()) {
    const entry = { a: record, t: practiceTime(record), score: null, label: null };
    if (record.status === 'finished') {
      try {
        const totals = summarize(await loadPaper(record.paperId), record);
        entry.score = totals.total;
        entry.label = `${fmtScore(totals.total)} / ${fmtScore(totals.max)}${totals.pending ? '（含待自评）' : ''}`;
      } catch {
        // 卷子文件读不出来就当这条记录没有分数
      }
    }
    entries.push(entry);
  }

  const sort = currentSort();
  const rows = sortHistory(entries, sort).map((entry) => historyRow(entry, app));

  const importInput = h('input', { hidden: true, type: 'file', accept: 'application/json' });
  importInput.addEventListener('change', async () => {
    const file = importInput.files[0];
    if (!file) return;
    try {
      const count = importAll(JSON.parse(await file.text()));
      toast(`已导入 ${count} 条记录`, 'ok');
      renderHistory(app);
    } catch (error) {
      toast('导入失败：' + error.message, 'warn');
    }
  });

  const exportBtn = h(
    'button',
    {
      class: 'btn',
      type: 'button',
      onclick: () => {
        const payload = JSON.stringify(exportAll(), null, 1);
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const stamp = new Date().toISOString().slice(0, 10);
        h('a', { href: url, download: `kaoyan-english-backup-${stamp}.json` }).click();
        const drop = () => URL.revokeObjectURL(url);
        setTimeout(drop, 1000);
      },
    },
    '导出备份'
  );

  const importBtn = h('button', { class: 'btn', type: 'button', onclick: () => importInput.click() }, '导入备份');

  const headTools = h('div', { class: 'row-between' }, h('h1', {}, '练习记录'), h('div', { class: 'row' }, exportBtn, importBtn, importInput));

  const hints =
    '点表头「练习时间 / 试卷 / 得分」排序，再点一次换正序、倒序（选择会记住）。按得分排序时，还没交卷的记录排在最后。';

  const table = h(
    'div',
    { class: 'tbl-wrap' },
    h(
      'table',
      { class: 'tbl tbl-history' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          sortHeader('time', sort, app),
          sortHeader('year', sort, app),
          h('th', {}, '模式'),
          h('th', {}, '用时'),
          sortHeader('score', sort, app),
          h('th', {})
        )
      ),
      h('tbody', {}, rows)
    )
  );

  const emptyNote = h('p', { class: 'muted' }, '还没有练习记录。');

  app.innerHTML = '';
  app.append(
    page(
      'history',
      headTools,
      h('p', { class: 'muted sort-hint' }, hints),
      entries.length ? table : emptyNote
    )
  );
}

// ============================================================ 错题本
// 一年一张卡片：卡上只汇总数字（错几题、丢几分、做错 / 回顾 / 重做过几次），
// 点进去看这一年的错题清单，再点具体一道题进入回顾或重做。

const wbKey = (paperId, n) => `${paperId}:${n}`;

// 卡片和年份页上的数字只算完形 + 阅读这两类「做题」。新题型 / 翻译 / 写作**不算错题**：
// 单独列一块，只为了能从错题本进去回顾、重做、标掌握，不占卡片任何数字。
const WB_CARD_TYPES = new Set(['cloze', 'reading']);
const WB_EXTRA_TYPES = new Set(['partB', 'translation', 'writing']); // 不算错题那三类
const WB_JUDGE_TYPES = new Set(['cloze', 'reading', 'partB']); // 有标准答案、能被重做判对错的

// 年份页顶部的两个模式：review = 点题进去回顾（看解析），redo = 点题就是遮住答案重做。
// 只在这一个页面里记住，切年份也保持。
let wbYearMode = 'review';

/** 标了「已掌握」之后又做错过一次：这题重新回到待掌握（翻译 / 写作没有对错，掌握了就一直掌握）。 */
function wbIsMastered(item) {
  const mark = item.mk;
  if (!mark || !mark.mastered) return false;
  if (!item.judged) return true;
  return !(item.at > (Number(mark.masteredAt) || 0));
}

/** 汇总所有已提交大题里的错题；同一题以最近一次作答为准。 */
async function collectWrong() {
  const paperCache = new Map();
  const latest = new Map();
  const wrongTimes = new Map();

  for (const record of attempts.list()) {
    const submittedIds = Object.keys(migrateSubmitted(record).submitted);
    if (!submittedIds.length) continue;
    if (!paperCache.has(record.paperId)) {
      paperCache.set(record.paperId, await loadPaper(record.paperId).catch(() => null));
    }
    const paper = paperCache.get(record.paperId);
    if (!paper) continue;

    for (const part of allParts(paper)) {
      if (record.parts && !record.parts.includes(part.id)) continue;
      if (!submittedIds.includes(part.id)) continue;
      const kind = part.section.type;
      const counted = WB_CARD_TYPES.has(kind);
      if (!counted && !WB_EXTRA_TYPES.has(kind)) continue;
      const at = record.submitted[part.id]?.at || practiceTime(record);
      const judged = WB_JUDGE_TYPES.has(kind);

      for (const question of part.group.questions) {
        const key = wbKey(record.paperId, question.n);
        const wrong = counted ? record.answers?.[question.n] !== question.answer : false;
        if (counted && wrong) wrongTimes.set(key, (wrongTimes.get(key) || 0) + 1);
        const kept = latest.get(key);
        if (kept && kept.at > at) continue;
        latest.set(key, { key, a: record, paper, part, q: question, at, type: kind, wrong, card: counted, judged });
      }
    }
  }

  // 错的才算错题；翻译 / 写作 / 新题型没有「错」这回事，做过就列出来
  const items = [...latest.values()].filter((item) => (item.card ? item.wrong : true));
  for (const item of items) {
    item.mk = mistakes.get(item.paper.id, item.q.n);
    item.wrongTimes = wrongTimes.get(item.key) || 1;
    item.missed = item.judged ? item.a.answers?.[item.q.n] !== item.q.answer : false;
    item.mastered = wbIsMastered(item);
  }
  return items;
}

/** 错题本上的各种数字：只统计「算错题」的那两类，另外三类单独一组。 */
function wbStats(items) {
  const card = items.filter((item) => item.card);
  const extra = items.filter((item) => !item.card);
  const active = card.filter((item) => !item.mastered);
  const extraActive = extra.filter((item) => !item.mastered);

  let lost = 0;
  for (const item of active) lost += Number(item.q.score) || 0;

  let wrongTimes = 0;
  let reviews = 0;
  let redos = 0;
  let redoOk = 0;
  for (const item of card) {
    wrongTimes += item.wrongTimes;
    const mark = item.mk;
    reviews += mark?.reviews?.length || 0;
    const tries = mark?.redos || [];
    redos += tries.length;
    for (const attempt of tries) if (attempt.ok === true) redoOk += 1;
  }

  return {
    card,
    extra,
    extraActive,
    active,
    total: card.length,
    mastered: card.length - active.length,
    extraMastered: extra.length - extraActive.length,
    lost,
    wrongTimes,
    reviews,
    redos,
    redoOk,
  };
}

/** 列表里显示的题干摘录：太长截断，换行压成空格。 */
function wbStem(item, max = 72) {
  const question = item.q;
  // 新题型没有题干：拿这个空对应的那句话来代替
  const pool = item.part?.group?.options || {};
  const shorthand = question.options ? Object.values(question.options).join(' / ') : pool[question.answer] || '';
  const raw = question.stem || shorthand || question.text || question.prompt || '';
  const text = String(raw).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 进去之后 ← → 只在同一年、同一份练习记录的错题之间跳。 */
function wbLink(item, items) {
  const numbers = [];
  for (const other of items) {
    if (other.a.id !== item.a.id || other.mastered) continue;
    numbers.push(other.q.n);
  }
  return `#/exam/${item.a.id}?q=${item.q.n}&from=wrong&wrong=${numbers.join(',')}&year=${item.paper.id}`;
}

/** 卡片上的一个小格子：失分 / 做错 / 回顾 / 重做。 */
function wbStatCell(label, value, unit) {
  return h(
    'div',
    { class: 'wb-stat' },
    h('span', { class: 'wb-k' }, label),
    h('span', { class: 'wb-v' }, value, unit ? h('span', { class: 'wb-u' }, unit) : null)
  );
}

/** 一年的错题卡片。 */
function wbCard(pid, items) {
  const stats = wbStats(items);
  return h(
    'a',
    { class: 'wb-card', href: `#/wrong/${pid}` },
    h(
      'div',
      { class: 'wb-head' },
      h('span', { class: 'wb-year' }, String(pid)),
      h('span', { class: 'wb-tag' }, `${stats.active.length} 题待掌握`)
    ),
    h(
      'div',
      { class: 'wb-stats' },
      wbStatCell('失分', fmtScore(stats.lost)),
      wbStatCell('做错', stats.wrongTimes, '次'),
      wbStatCell('回顾', stats.reviews, '次'),
      wbStatCell('重做', stats.redos, '次')
    ),
    h(
      'div',
      { class: 'wb-foot' },
      h('span', { class: 'wb-mastered' }, `已掌握 ${stats.mastered} / ${stats.total}`),
      h('span', { class: 'wb-go' }, '进去看 →')
    )
  );
}

const backToBook = () => h('a', { class: 'back-link', href: '#/wrong' }, '← 错题本');

export async function renderWrong(app, year) {
  const items = await collectWrong();
  if (year) return renderWrongYear(app, year, items);

  const byPaper = new Map();
  for (const item of items) {
    const bucket = byPaper.get(item.paper.id);
    if (bucket) bucket.push(item);
    else byPaper.set(item.paper.id, [item]);
  }
  const cards = [...byPaper.entries()]
    .sort((left, right) => right[0].localeCompare(left[0]))
    .map(([pid, list]) => wbCard(pid, list));

  const total = wbStats(items);
  const hint = cards.length
    ? `共 ${cards.length} 年 · ${total.active.length} 道待掌握 · 已掌握 ${total.mastered} 道。点年份进去看这一年的错题，可以直接回顾，也可以重新做一遍。`
    : '汇总已提交大题中做错或未作答的客观题（同一题以最近一次作答为准）。';

  app.innerHTML = '';
  app.append(
    page(
      'wrong',
      h('h1', {}, '错题本'),
      h('p', { class: 'muted wb-hint' }, hint),
      cards.length ? h('div', { class: 'wb-grid' }, cards) : h('p', { class: 'muted' }, '暂无错题，继续保持！')
    )
  );
}

/** 行尾那一列：能判对错的写「你选的 → 正确的」，翻译 / 写作只能写自评。 */
function wbAnswer(item) {
  if (item.judged) {
    const picked = item.a.answers?.[item.q.n];
    const right = !!picked && picked === item.q.answer;
    return h(
      'span',
      { class: 'wb-ans' },
      h('b', { class: right ? 'okl' : '' }, picked || '未答'),
      ' → ',
      h('b', { class: 'okl' }, item.q.answer)
    );
  }
  const self = item.a.selfScores?.[item.q.n];
  return h('span', { class: 'wb-ans' }, self == null ? '未自评' : `自评 ${fmtScore(self)} / ${fmtScore(item.q.score)}`);
}

/** 行尾那个「掌握 / 恢复」按钮。 */
function wbMasterButton(item, rerender) {
  if (item.mastered) {
    return h(
      'button',
      {
        class: 'wb-btn',
        type: 'button',
        title: '放回错题本（重新列进待掌握）',
        onclick: async () => {
          mistakes.setMastered(item.paper.id, item.q.n, false);
          toast(`第 ${item.q.n} 题已放回错题本`, 'info', 2200);
          await rerender();
        },
      },
      '恢复'
    );
  }
  return h(
    'button',
    {
      class: 'wb-btn',
      type: 'button',
      title: '这题我会了：标成「已掌握」，从待掌握里划掉',
      onclick: async () => {
        mistakes.setMastered(item.paper.id, item.q.n, true);
        toast(`第 ${item.q.n} 题已标为掌握`, 'ok', 2200);
        await rerender();
      },
    },
    '掌握'
  );
}

function renderWrongYear(app, year, all) {
  const items = all.filter((item) => String(item.paper.id) === String(year)).sort((left, right) => left.q.n - right.q.n);
  if (!items.length) {
    app.innerHTML = '';
    app.append(
      page(
        'wrong',
        backToBook(),
        h('h1', {}, `${year} 年`),
        h('p', { class: 'muted' }, '这一年没有待掌握的错题（可能还没做过这一年的卷子，或者已经全部掌握）。')
      )
    );
    return;
  }

  const stats = wbStats(items);
  const first = stats.active[0];
  const rerender = async () => {
    const offset = window.scrollY;
    await renderWrong(app, year);
    window.scrollTo(0, offset);
  };
  const redoMode = wbYearMode === 'redo';

  /** 一整行：题号 + 大题名 + 题干 + 答案列 + 小标签。 */
  const buildRow = (item) => {
    const reviews = item.mk?.reviews?.length || 0;
    const redos = item.mk?.redos?.length || 0;
    const last = redos ? item.mk.redos[redos - 1] : null;

    // 重做模式下不显示「回顾 / 未回顾」这类计数：重做这趟不记回顾
    const chips = [];
    if (!redoMode) {
      chips.push(reviews ? h('span', { class: 'wb-chip on' }, `回顾 ${reviews}`) : h('span', { class: 'wb-chip' }, '未回顾'));
    }
    if (last) {
      const mark = last.ok === true ? 'ok' : last.ok === false ? 'bad' : '';
      const tail = last.ok === true ? ' · 上次对' : last.ok === false ? ' · 上次错' : '';
      chips.push(h('span', { class: `wb-chip ${mark}` }, `重做 ${redos}${tail}`));
    } else if (redos) {
      chips.push(h('span', { class: 'wb-chip' }, `重做 ${redos}`));
    }
    if (item.mastered) chips.push(h('span', { class: 'wb-chip ok' }, '已掌握'));

    const href = wbLink(item, items);
    // 重做模式下整行就是一个「单题重做」入口（翻译是单句重写），答案先遮住
    const redoHref = `${href}&redo=${item.type === 'translation' ? 'one' : '1'}`;
    const useRedo = redoMode && !item.mastered;

    return h(
      'div',
      { class: `wb-row${item.mastered ? ' done' : ''}${useRedo ? ' redo-mode' : ''}` },
      h(
        'a',
        { class: 'wb-main', href: useRedo ? redoHref : href },
        h('span', { class: 'wb-n' }, String(item.q.n)),
        h('span', { class: 'wb-part' }, item.part.nav || item.part.cn),
        h('span', { class: 'wb-stem' }, wbStem(item)),
        useRedo ? h('span', { class: 'wb-ans wb-ans-hidden' }, '答案已遮住 · 点进去重做') : wbAnswer(item),
        h('div', { class: 'wb-chips' }, chips)
      ),
      wbMasterButton(item, rerender),
      useRedo
        ? h(
            'a',
            { class: 'wb-btn wb-btn-redo', href: redoHref, title: item.type === 'translation' ? '单句重写' : '遮住答案，重做这一题' },
            '重做'
          )
        : null
    );
  };

  const done = items.filter((item) => item.mastered && item.card);

  // 按大题分组：每个大题头上「整篇重做」和「只重做错的 N 题」
  const groupsOf = (list) => {
    const map = new Map();
    for (const item of list) {
      const bucket = map.get(item.part.id);
      if (bucket) bucket.push(item);
      else map.set(item.part.id, [item]);
    }
    return [...map.values()];
  };

  const groupHead = (list) => {
    const nums = list[0].part.qNums;
    const span = nums.length > 1 ? `${nums[0]}–${nums[nums.length - 1]}` : `${nums[0]}`;
    const active = list.filter((item) => !item.mastered);
    const missed = active.filter((item) => item.missed);
    const base = wbLink(active[0] || list[0], items);
    const wideButton = (href, label, title) => h('a', { class: 'wb-btn wb-btn-wide', href, title }, label);
    const tail = redoMode
      ? h(
          'div',
          { class: 'wb-group-acts' },
          active.length ? wideButton(`${base}&redo=part`, '整篇重做', '这个大题全部重来一遍') : null,
          missed.length ? wideButton(`${base}&redo=wrong`, `只重做错的 ${missed.length} 题`, '只把这一篇里做错的题重做一遍') : null
        )
      : h('span', { class: 'muted wb-group-count' }, `${active.length} 题待掌握`);
    return h(
      'div',
      { class: `wb-group-head${redoMode ? ' redo' : ''}` },
      h('span', { class: 'wb-group-name' }, `${list[0].part.nav || list[0].part.cn} · 第 ${span} 题`),
      tail
    );
  };

  const group = (list) => {
    const active = list.filter((item) => !item.mastered);
    const mastered = list.filter((item) => item.mastered);
    return h(
      'div',
      { class: 'wb-group' },
      groupHead(list),
      h('div', { class: 'wb-rows' }, active.map((item) => buildRow(item))),
      mastered.length
        ? h(
            'details',
            { class: 'wb-done' },
            h('summary', {}, `已掌握 ${mastered.length} 题`),
            h('div', { class: 'wb-rows' }, mastered.map((item) => buildRow(item)))
          )
        : null
    );
  };

  const cardGroups = groupsOf(stats.card);
  const extraGroups = groupsOf(stats.extra);
  const paperStart = stats.active[0] || stats.extraActive[0] || items[0];

  // 顶部两个模式按钮：已经在这个模式里就什么都不做
  const modeButton = (value, mark, desc) => {
    const on = redoMode === (value === 'redo');
    return h(
      'button',
      {
        type: 'button',
        class: `wb-mode${on ? ' on' : ''}`,
        'aria-pressed': on ? 'true' : 'false',
        onclick: () => {
          if (wbYearMode === value) return;
          wbYearMode = value;
          rerender();
        },
      },
      h('b', {}, mark),
      h('span', { class: 'wb-mode-desc' }, desc)
    );
  };

  const titleRow = h(
    'div',
    { class: 'row-between wb-title' },
    h('h1', {}, `${year} 年`),
    h(
      'span',
      { class: 'muted' },
      `失 ${fmtScore(stats.lost)} 分 · 做错 ${stats.wrongTimes} 次 · ${redoMode ? '' : `回顾 ${stats.reviews} 次 · `}重做 ${stats.redos} 次（对 ${stats.redoOk}）`
    )
  );

  const subHint = redoMode
    ? '重做模式：点任意一道题就是单题重做（答案已经遮住）；每个大题头上还能「整篇重做」或「只重做错的 N 题」。'
    : '回顾模式：点任意一道题进去看解析、译文和定位句，右下角可以标「回顾」。这题已经会了，就直接点行尾的「掌握」，它就从待掌握里划掉（在页面底部能恢复）。要重做就切到上面的「🔁 重做」。';

  const yearBar = h(
    'div',
    { class: 'wb-yearbar' },
    redoMode
      ? paperStart
        ? h('a', { class: 'btn btn-primary', href: `${wbLink(paperStart, items)}&redo=paper` }, '▶ 全卷重做')
        : null
      : first
        ? h('a', { class: 'btn btn-primary', href: wbLink(first, items) }, '▶ 从第一题开始回顾')
        : null,
    h('span', { class: 'muted' }, `${stats.active.length} 道待掌握`)
  );

  const extraBlock = extraGroups.length
    ? h(
        'section',
        { class: 'wb-extra' },
        h('h2', {}, '新题型 / 翻译 / 写作'),
        h(
          'p',
          { class: 'muted' },
          redoMode
            ? '这三类不算错题，也不进卡片上的数字；重做时可以整篇或单句重做。'
            : '这三类不算错题，也不进卡片上的数字；点题同样能回顾，切到「🔁 重做」后可以整篇或单句重做。'
        ),
        extraGroups.map((list) => group(list))
      )
    : null;

  const doneBlock = done.length
    ? h(
        'details',
        { class: 'wb-done' },
        h('summary', {}, `已掌握 ${done.length} 题`),
        h('div', { class: 'wb-rows' }, done.map((item) => buildRow(item)))
      )
    : null;

  app.innerHTML = '';
  app.append(
    page(
      'wrong',
      backToBook(),
      titleRow,
      h('div', { class: 'wb-modes' }, modeButton('review', '👁 回顾', '点一道题 → 看解析、译文'), modeButton('redo', '🔁 重做', '点一道题 → 遮住答案重做')),
      h('p', { class: 'muted wb-sub' }, subHint),
      yearBar,
      h('div', { class: 'wb-groups' }, cardGroups.map((list) => group(list))),
      extraBlock,
      doneBlock
    )
  );
}

export { esc };
