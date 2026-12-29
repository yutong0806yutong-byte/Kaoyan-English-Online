// 试卷 / 解析 / 译文的读取，以及「部分（part）」模型与判分。

const jsonCache = new Map();

async function fetchJSON(url) {
  const cached = jsonCache.get(url);
  if (cached) return cached;
  const pending = (async () => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  })();
  jsonCache.set(url, pending);
  try {
    return await pending;
  } catch (err) {
    jsonCache.delete(url); // 失败不缓存，下次重试
    throw err;
  }
}

/** 可选文件：没有就返回 null，调用方自己决定怎么兜底。 */
async function fetchOptional(url) {
  try {
    return await fetchJSON(url);
  } catch {
    return null;
  }
}

export function loadIndex() {
  return fetchJSON('data/index.json');
}

export function loadPaper(id) {
  return fetchJSON(`data/papers/${id}.json`);
}

export function loadExplanations(id) {
  return fetchOptional(`data/explanations/${id}.json`);
}

export function loadTranslations(id) {
  return fetchOptional(`data/translations/${id}.json`);
}

export const OBJECTIVE = new Set(['cloze', 'reading', 'partB']);

export const SUBTYPE_CN = {
  gap_fill: '七选五',
  ordering: '段落排序',
  heading: '小标题匹配',
  matching: '观点匹配',
};

// 每个 group 的三种叫法：英文名 / 中文全称 / 底部题号栏的短名
const PART_META = [
  ['cloze', 'Use of English', '完形填空', '完形'],
  ['text1', 'Text 1', '阅读 Text 1', 'Text 1'],
  ['text2', 'Text 2', '阅读 Text 2', 'Text 2'],
  ['text3', 'Text 3', '阅读 Text 3', 'Text 3'],
  ['text4', 'Text 4', '阅读 Text 4', 'Text 4'],
  ['partB', 'Part B', '新题型', '新题型'],
  ['partC', 'Translation', '翻译', '翻译'],
  ['writingA', 'Writing A', '小作文', '小作文'],
  ['writingB', 'Writing B', '大作文', '大作文'],
];

const META_BY_ID = new Map(PART_META.map(([id, en, cn, nav]) => [id, { en, cn, nav }]));

function metaOf(group) {
  const hit = META_BY_ID.get(group.id);
  if (hit) return hit;
  return { en: group.title, cn: group.title, nav: group.title };
}

/** 一个 part = 一个可独立提交、可单独计时的 unit（完形 / 每篇阅读 / Part B / 翻译 / 两篇作文）。 */
export function allParts(paper) {
  const list = [];
  for (const section of paper.sections) {
    for (const group of section.groups) {
      const meta = metaOf(group);
      list.push({
        id: group.id,
        section,
        group,
        en: meta.en,
        cn: meta.cn,
        nav: meta.nav,
        qNums: group.questions.map((q) => q.n),
      });
    }
  }
  return list;
}

export function partsFor(paper, attempt) {
  const list = allParts(paper);
  if (!attempt.parts) return list;
  const picked = new Set(attempt.parts);
  return list.filter((p) => picked.has(p.id));
}

export function sectionsFor(paper, attempt) {
  const keep = new Set(partsFor(paper, attempt).map((p) => p.section.id));
  return paper.sections.filter((s) => keep.has(s.id));
}

export function questionMap(paper) {
  const index = new Map();
  for (const sec of paper.sections) {
    for (const g of sec.groups) {
      for (const q of g.questions) index.set(q.n, { q, g, sec });
    }
  }
  return index;
}

export function isAnswered(val) {
  return val != null && String(val).trim() !== '';
}

// 早期版本按「大题」记提交状态，这里展开成「部分」，兼容旧存档。
const LEGACY_SECTION_PARTS = {
  readingA: ['text1', 'text2', 'text3', 'text4'],
  readingB: ['partB'],
  translation: ['partC'],
};

export function migrateSubmitted(attempt) {
  const submitted = attempt.submitted || (attempt.submitted = {});
  for (const sectionId of Object.keys(LEGACY_SECTION_PARTS)) {
    const legacy = submitted[sectionId];
    if (!legacy) continue;
    for (const partId of LEGACY_SECTION_PARTS[sectionId]) {
      if (!submitted[partId]) submitted[partId] = Object.assign({}, legacy);
    }
    delete submitted[sectionId];
  }
  return attempt;
}

/** 只管算一组题的分数；客观题对答案，主观题读自评分。 */
function tally(questions, objective, attempt) {
  const stats = {
    objective,
    score: 0,
    max: 0,
    correct: 0,
    total: questions.length,
    answered: 0,
    pending: 0,
  };
  for (const q of questions) {
    stats.max += q.score;
    const picked = attempt.answers[q.n];
    if (isAnswered(picked)) stats.answered += 1;
    if (objective) {
      if (picked && picked === q.answer) {
        stats.score += q.score;
        stats.correct += 1;
      }
      continue;
    }
    const self = attempt.selfScores ? attempt.selfScores[q.n] : undefined;
    if (self == null) stats.pending += 1;
    else stats.score += Number(self);
  }
  return stats;
}

export function gradePart(paper, attempt, partId) {
  const part = allParts(paper).find((p) => p.id === partId);
  const stats = tally(part.group.questions, OBJECTIVE.has(part.section.type), attempt);
  return Object.assign({ partId }, stats);
}

/** 报告页的逐大题汇总：分数只算已提交的部分，分母覆盖该大题在本次练习里的全部小题。 */
export function summarize(paper, attempt) {
  migrateSubmitted(attempt);
  const parts = partsFor(paper, attempt);
  const rows = sectionsFor(paper, attempt).map((section) => {
    const mine = parts.filter((p) => p.section.id === section.id);
    const done = mine.filter((p) => attempt.submitted[p.id]);
    const objective = OBJECTIVE.has(section.type);
    const whole = tally(mine.flatMap((p) => p.group.questions), objective, attempt);
    const settled = tally(done.flatMap((p) => p.group.questions), objective, attempt);
    return {
      section,
      sectionId: section.id,
      objective,
      score: settled.score,
      max: whole.max,
      correct: settled.correct,
      doneTotal: settled.total,
      answered: settled.answered,
      pending: settled.pending,
      total: whole.total,
      partsDone: done.length,
      partsTotal: mine.length,
    };
  });
  const add = (key, keep = () => true) => rows.filter(keep).reduce((sum, r) => sum + r[key], 0);
  return {
    rows,
    total: add('score'),
    max: add('max'),
    objScore: add('score', (r) => r.objective),
    objMax: add('max', (r) => r.objective),
    pending: add('pending'),
  };
}
