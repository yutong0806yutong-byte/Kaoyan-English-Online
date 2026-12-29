// 成绩报告：交卷后看总分与逐题详情，没交卷也能看进度。

import { h, fmtDuration, fmtDate, fmtScore, countWords } from './util.js';
import { attempts } from './store.js';
import { loadPaper, partsFor, summarize, isAnswered, OBJECTIVE } from './data.js';
import { page, pageBack } from './shell.js';
import { readingTimesView } from './activity-view.js';

function scoreRing(sum) {
  const pct = sum.max ? Math.round((sum.total / sum.max) * 100) : 0;
  return h(
    'div',
    { class: 'score-ring', style: `--p:${pct}` },
    h('div', {}, h('b', {}, fmtScore(sum.total)), h('span', {}, `/ ${fmtScore(sum.max)}`))
  );
}

function headOf(paper, a, sum) {
  const when = a.finishedAt ? `交卷于 ${fmtDate(a.finishedAt)}` : '进行中';
  const limit = a.timeLimit ? ` / 限时 ${Math.round(a.timeLimit / 60)} 分钟` : '';
  const mode = a.mode === 'mock' ? '全真模考' : a.partLabel || '练习';
  const pendingTip = sum.pending
    ? h('span', { class: 'pill pill-warn' }, ` ${sum.pending} 题主观题待自评`)
    : null;
  return h(
    'section',
    { class: 'result-head' },
    scoreRing(sum),
    h(
      'div',
      { class: 'result-info' },
      h('h1', {}, `${paper.year} 年考研英语（一）· ${mode}`),
      h('p', { class: 'muted' }, `${when} · 用时 ${fmtDuration(a.elapsed || 0)}${limit}`),
      h(
        'p',
        {},
        `客观题 ${fmtScore(sum.objScore)} / ${fmtScore(sum.objMax)}`,
        pendingTip
      ),
      h(
        'div',
        { class: 'row' },
        h('a', { class: 'btn btn-primary', href: `#/exam/${a.id}` }, '查看解析'),
        a.status !== 'finished' ? h('a', { class: 'btn', href: `#/exam/${a.id}` }, '继续作答') : null,
        h('a', { class: 'btn', href: `#/paper/${a.paperId}` }, '再练一次')
      )
    )
  );
}

function progressText(r) {
  if (!r.partsDone) return '未提交';
  const body = r.objective ? `${r.correct} / ${r.doneTotal}` : `${r.answered} / ${r.doneTotal} 已作答`;
  const tail = r.partsDone < r.partsTotal ? `（已提交 ${r.partsDone}/${r.partsTotal} 篇）` : '';
  return `${body}${tail}`;
}

function scoreText(r) {
  if (!r.partsDone) return '—';
  if (r.objective || !r.pending) return `${fmtScore(r.score)} / ${fmtScore(r.max)}`;
  return `待自评（${fmtScore(r.score)} / ${fmtScore(r.max)}）`;
}

function sectionTable(sum) {
  const rows = sum.rows.map((r) =>
    h(
      'tr',
      {},
      h('td', {}, r.section.cn),
      h('td', {}, progressText(r)),
      h('td', {}, scoreText(r)),
      h('td', {}, h('div', { class: 'bar' }, h('i', { style: `width:${r.max ? (r.score / r.max) * 100 : 0}%` })))
    )
  );
  const head = ['大题', '正确 / 作答', '得分', ''].map((t) => h('th', {}, t));
  return h(
    'section',
    { class: 'block' },
    h('h2', {}, '各大题得分'),
    h(
      'div',
      { class: 'tbl-wrap' },
      h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, head)), h('tbody', {}, rows))
    )
  );
}

function questionCell(a, part, objective, submitted, q) {
  const ans = a.answers[q.n];
  let cls = 'rq';
  let title = `第 ${q.n} 题`;
  if (submitted && objective) {
    cls += ans === q.answer ? ' right' : ans ? ' wrong' : ' empty';
    title += ans === q.answer ? ' 正确' : ` 你的答案 ${ans || '未答'}，正确 ${q.answer}`;
  } else if (!objective) {
    cls += isAnswered(ans) ? ' done' : ' empty';
    const self = a.selfScores ? a.selfScores[q.n] : undefined;
    if (self != null) title += ` 自评 ${self}`;
    if (part.section.type === 'writing' && ans) title += ` · ${countWords(ans)} 词`;
  }
  const mark = submitted && objective && ans !== q.answer ? h('small', {}, q.answer) : null;
  return h('a', { class: cls, href: `#/exam/${a.id}?q=${q.n}`, title }, h('span', {}, q.n), mark);
}

function detailGrid(a, parts) {
  const cells = parts.map((p) => {
    const objective = OBJECTIVE.has(p.section.type);
    const submitted = !!(a.submitted && a.submitted[p.id]);
    return h(
      'div',
      { class: 'rg-part' },
      h('div', { class: 'rg-title' }, p.cn),
      h(
        'div',
        { class: 'rg-qs' },
        p.group.questions.map((q) => questionCell(a, p, objective, submitted, q))
      )
    );
  });
  return h(
    'section',
    { class: 'block' },
    h('h2', {}, '答题详情'),
    h('p', { class: 'muted' }, '绿色为正确，红色为错误（小字为正确答案），灰色为未作答。点击题号查看解析。'),
    h('div', { class: 'result-grid' }, cells)
  );
}

export async function renderResult(app, attemptId) {
  const a = attempts.get(attemptId);
  if (!a) {
    app.innerHTML = '';
    app.append(
      page('history', h('h1', {}, '未找到记录'), h('a', { class: 'btn btn-primary', href: '#/' }, '返回首页'))
    );
    return;
  }
  const paper = await loadPaper(a.paperId);
  const sum = summarize(paper, a);
  app.innerHTML = '';
  app.append(
    pageBack(
      'history',
      '#/history',
      headOf(paper, a, sum),
      readingTimesView(paper, a),
      sectionTable(sum),
      detailGrid(a, partsFor(paper, a))
    )
  );
}
