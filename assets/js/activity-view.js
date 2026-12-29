// 成绩报告里的「各题型用时」与「操作记录」弹窗。

import { h, modal, fmtClock, fmtDate } from './util.js';
import { partsFor } from './data.js';

const TYPE_LABEL = {
  selection: '划词',
  answer_change: '答案变更',
  option_pick: '选择选项',
  option_exclude: '排除选项',
  highlight_add: '添加高亮 / 笔记',
  highlight_remove: '清除高亮',
  note_edit: '编辑笔记',
  part_submit: '提交',
};

const METHOD_LABEL = {
  mouse: '鼠标',
  touch: '触屏',
  selection: '文字选择',
  context: '右键',
  click: '点击',
  keyboard: '键盘',
  drag: '拖放',
  dropdown: '下拉框',
  picker: '空位菜单',
  clear: '清除',
  auto_clear: '选项移至其他题',
};

const TYPE_MARK = {
  selection: '⌁',
  answer_change: '↔',
  option_pick: '○',
  option_exclude: '⊘',
  highlight_add: '+',
  highlight_remove: '−',
  note_edit: '✎',
  part_submit: '✓',
};

const STATE_LABEL = { done: '已提交', active: '进行中', idle: '未开始' };

const pad = (n) => String(n).padStart(2, '0');

function stamp(at) {
  const d = new Date(at);
  return `${fmtDate(at)}:${pad(d.getSeconds())}`;
}

function timeEl(at, precise = false) {
  const d = new Date(at);
  const tip = precise ? `${stamp(at)}.${String(d.getMilliseconds()).padStart(3, '0')}` : null;
  return h('time', { datetime: d.toISOString(), title: tip }, stamp(at));
}

/** 每个部分（完形/每篇阅读/新题型/翻译/作文）的累计用时卡片。 */
export function readingTimesView(paper, attempt) {
  const parts = partsFor(paper, attempt);
  if (!parts.length) return null;
  const times = attempt.readingTimes || {};
  const submitted = attempt.submitted || {};

  const cards = parts.map((p) => {
    const timing = times[p.id];
    const state = submitted[p.id] ? 'done' : timing && timing.startedAt ? 'active' : 'idle';
    const span =
      timing && (timing.startedAt || timing.completedAt)
        ? h(
            'details',
            { class: 'reading-dates' },
            h('summary', {}, '起止时间'),
            h(
              'dl',
              {},
              h('dt', {}, '首次进入'),
              h('dd', {}, timing.startedAt ? timeEl(timing.startedAt) : '未进入'),
              h('dt', {}, '提交时间'),
              h('dd', {}, timing.completedAt ? timeEl(timing.completedAt) : '尚未提交')
            )
          )
        : null;
    return h(
      'article',
      { class: 'reading-card', dataset: { part: p.id } },
      h(
        'header',
        { class: 'reading-card-head' },
        h('h3', {}, p.nav || p.en),
        h('span', { class: 'reading-status', dataset: { state } }, STATE_LABEL[state])
      ),
      h(
        'div',
        { class: 'reading-clock' },
        timing ? h('strong', { class: 'reading-duration' }, fmtClock(timing.seconds)) : h('span', { class: 'reading-empty' }, '暂无记录'),
        timing ? h('span', { class: 'reading-unit' }, '累计用时') : null
      ),
      span
    );
  });

  return h(
    'section',
    { class: 'block reading-times' },
    h('div', { class: 'reading-heading' }, h('h2', {}, '各题型用时'), h('p', {}, '累计前台作答时间 · 提交后定格')),
    h('div', { class: 'reading-cards' }, cards)
  );
}

/** 一条事件发生在哪儿：篇目 · 第几题 · 原文第几段。 */
function whereText(event, labels) {
  const marks = (event.ranges || []).map((r) => {
    const [kind, id, letter] = r.containerKey.split(':');
    if (kind === 'q') return `第 ${id} 题${r.paragraphs && r.paragraphs.length ? `第 ${r.paragraphs.join('、')} 段` : ''}`;
    if (kind === 'o') {
      const owner = /^\d+$/.test(id) ? `第 ${id} 题` : '新题型';
      return `${owner}选项 ${letter}${r.paragraphs && r.paragraphs.length ? `第 ${r.paragraphs.join('、')} 段` : ''}`;
    }
    return `原文${r.paragraphs && r.paragraphs.length ? `第 ${r.paragraphs.join('、')} 段` : ''}`;
  });
  return [labels.get(event.partId) || event.partId, event.question ? `第 ${event.question} 题` : '', ...marks]
    .filter(Boolean)
    .join(' · ');
}

function answerChangeBlock(event) {
  const before = event.previous ?? '未选';
  const after = event.value ?? '未选';
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'activity-answer-change', 'aria-label': `${before} → ${after}` },
      h('div', { class: 'activity-answer activity-answer-before' }, h('span', {}, '变更前'), h('strong', {}, before)),
      h('span', { class: 'activity-change-arrow', 'aria-hidden': true }, '→'),
      h('div', { class: 'activity-answer activity-answer-after' }, h('span', {}, '变更后'), h('strong', {}, after))
    ),
    event.movedTo ? h('p', { class: 'activity-detail' }, `选项已移至第 ${event.movedTo} 题，原题答案自动清空。`) : null
  );
}

function eventBody(event) {
  switch (event.type) {
    case 'answer_change':
    case 'option_pick':
      return answerChangeBlock(event);
    case 'note_edit':
      return h(
        'div',
        { class: 'activity-note-change' },
        h('div', { class: 'activity-note-before' }, h('span', {}, '变更前'), h('p', {}, event.previousNote || '空笔记')),
        h('div', { class: 'activity-note-after' }, h('span', {}, '变更后'), h('p', {}, event.note || '空笔记'))
      );
    case 'part_submit': {
      const tail = event.readingSeconds != null ? ` · 本篇用时 ${fmtClock(event.readingSeconds)}` : '';
      return h('p', { class: 'activity-detail' }, `${event.auto ? '时间到，自动提交' : '已确认提交'}${tail}`);
    }
    case 'option_exclude':
      return h('p', { class: 'activity-detail' }, event.excluded ? `已排除选项 ${event.value}` : `已恢复选项 ${event.value}`);
    default:
      return h(
        'div',
        {},
        event.text ? h('blockquote', { class: 'activity-quote' }, event.text) : null,
        event.note ? h('p', { class: 'activity-note' }, `笔记：${event.note}`) : null
      );
  }
}

export function showActivity(paper, attempt) {
  const parts = partsFor(paper, attempt);
  const labels = new Map(parts.map((p) => [p.id, p.cn]));
  const events = [...(attempt.activity || [])].reverse();
  const times = attempt.readingTimes || {};
  const submitted = attempt.submitted || {};

  const readings = parts.filter((p) => p.section.type === 'reading');
  const timings = readings.map((p) => times[p.id]).filter(Boolean);
  const readingSummary = readings.length
    ? h(
        'details',
        { class: 'activity-reading-summary' },
        h(
          'summary',
          {},
          h('span', {}, '每篇阅读用时'),
          h('small', {}, `已提交 ${readings.filter((p) => submitted[p.id]).length} / ${readings.length} 篇`)
        ),
        readingTimesView(paper, attempt)
      )
    : null;

  const stat = (label, value, unit) =>
    h('div', { class: 'activity-stat' }, h('span', {}, label), h('strong', {}, value), h('small', {}, unit));
  const countOf = (type) => events.filter((e) => e.type === type).length;
  const totalSeconds = timings.reduce((sum, timing) => sum + timing.seconds, 0);

  const overview = h(
    'section',
    { class: 'activity-overview' },
    h(
      'div',
      { class: 'activity-intro' },
      h('div', {}, h('h3', {}, '作答过程回顾'), h('p', {}, '查看答案变化、划词与阅读用时。')),
      h('span', { class: 'activity-storage' }, '保存在本机')
    ),
    h(
      'div',
      { class: 'activity-stats' },
      stat('操作总数', events.length, '条记录'),
      stat('答案变更', countOf('answer_change'), '次操作'),
      stat('划词次数', countOf('selection'), '次选择'),
      stat('阅读用时', timings.length ? fmtClock(totalSeconds) : '—', '前台累计')
    )
  );

  const partFilter = h(
    'select',
    { 'aria-label': '筛选篇目' },
    h('option', { value: '' }, '全部篇目'),
    parts.map((p) => h('option', { value: p.id }, p.cn))
  );
  const typeFilter = h(
    'select',
    { 'aria-label': '筛选操作' },
    h('option', { value: '' }, '全部操作'),
    Object.keys(TYPE_LABEL).map((key) => h('option', { value: key }, TYPE_LABEL[key]))
  );

  const list = h('ol', { class: 'activity-list', 'aria-label': '操作时间线' });
  const count = h('span', { class: 'activity-count', role: 'status' });
  const PAGE_SIZE = 50;
  let pageIndex = 0;

  const prev = h('button', { class: 'btn btn-sm', type: 'button' }, '上一页');
  const next = h('button', { class: 'btn btn-sm', type: 'button' }, '下一页');
  const reset = h('button', { class: 'activity-reset', type: 'button' }, '重置筛选');

  const filtered = () =>
    events.filter((e) => (!partFilter.value || e.partId === partFilter.value) && (!typeFilter.value || e.type === typeFilter.value));

  const rowOf = (e) =>
    h(
      'li',
      { class: 'activity-event', dataset: { type: e.type } },
      h('span', { class: 'activity-event-marker', 'aria-hidden': true }, TYPE_MARK[e.type] || '·'),
      h(
        'article',
        { class: 'activity-event-card' },
        h(
          'header',
          { class: 'activity-event-head' },
          h('strong', { class: 'activity-event-title' }, TYPE_LABEL[e.type] || e.type),
          timeEl(e.at, true)
        ),
        h(
          'div',
          { class: 'activity-event-meta' },
          h('span', {}, whereText(e, labels)),
          e.method ? h('span', { class: 'activity-method' }, METHOD_LABEL[e.method] || e.method) : null,
          e.phase === 'review' ? h('span', { class: 'activity-phase' }, '回顾时操作') : null
        ),
        eventBody(e)
      )
    );

  const render = () => {
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    pageIndex = Math.max(0, Math.min(pageIndex, pages - 1));
    const slice = rows.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE);
    list.replaceChildren(...slice.map(rowOf));
    if (!rows.length) {
      list.append(
        h(
          'li',
          { class: 'activity-empty' },
          h('strong', {}, events.length ? '没有符合条件的记录' : '暂无操作记录'),
          h(
            'p',
            {},
            events.length ? '试试其他篇目或操作类型，或重置筛选。' : '新的划词和答案变化会显示在这里。旧记录无法补回过去的操作。'
          )
        )
      );
    }
    count.textContent = `共 ${rows.length} 条 · 第 ${pageIndex + 1}/${pages} 页`;
    prev.disabled = pageIndex === 0;
    next.disabled = (pageIndex + 1) * PAGE_SIZE >= rows.length;
    const idle = !partFilter.value && !typeFilter.value;
    reset.disabled = idle;
    reset.hidden = idle;
  };

  prev.addEventListener('click', () => {
    pageIndex -= 1;
    render();
    list.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  next.addEventListener('click', () => {
    pageIndex += 1;
    render();
    list.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  reset.addEventListener('click', () => {
    partFilter.value = '';
    typeFilter.value = '';
    pageIndex = 0;
    render();
  });
  for (const select of [partFilter, typeFilter]) {
    select.addEventListener('change', () => {
      pageIndex = 0;
      render();
    });
  }
  render();

  return modal({
    title: `${paper.year} 年 · 操作记录`,
    wide: true,
    className: 'activity-modal',
    body: h(
      'div',
      { class: 'activity-view' },
      overview,
      readingSummary,
      h(
        'section',
        { class: 'activity-history' },
        h('div', { class: 'activity-section-head' }, h('h3', {}, '操作时间线'), h('p', {}, '最新操作在前')),
        h(
          'div',
          { class: 'activity-filters' },
          h('label', { class: 'activity-field' }, h('span', {}, '篇目'), partFilter),
          h('label', { class: 'activity-field' }, h('span', {}, '操作类型'), typeFilter),
          reset
        ),
        list,
        h('div', { class: 'activity-pagination' }, count, h('div', { class: 'activity-page-actions' }, prev, next))
      ),
      h('p', { class: 'activity-backup-hint' }, '在「练习记录 → 导出备份」中保存完整历史与阅读用时。')
    ),
  });
}
