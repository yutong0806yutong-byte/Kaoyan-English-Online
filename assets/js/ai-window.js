// 独立窗口里的 AI 助手：材料由主页面点「⧉」时通过 localStorage 递过来（连已经聊过的内容一起），
// 之后这个窗口自己跟本机 /api/ai 说话，可以摆在原文旁边左右分屏看。
// 这里也能划词加笔记：写回同一条练习记录，主页面那边会跟着更新；点左上角「↩」收回网页。
import { AIDrawer } from './ai.js';
import { Highlighter } from './highlight.js';
import { applySettings, attempts } from './store.js';
import { h, toast } from './util.js';

applySettings();

const root = document.getElementById('ai-root');
let topic = null;
try {
  topic = JSON.parse(localStorage.getItem('kaoyan-ai-handoff') || 'null');
} catch (err) {
  topic = null;
}

/** 「定位原文」：原文在打开它的那个网页里，交给主页面去闪。 */
function locateRequest(text) {
  if (window.opener && !window.opener.closed) {
    tellOpener({ type: 'kyen-ai-locate', text });
    return;
  }
  toast('这个窗口是单独打开的：定位要去真题页那边看', 'info', 3200);
}

/** 告诉主页面：这边写了笔记 / 要定位 / 要把面板收回去。 */
function tellOpener(data) {
  const op = window.opener;
  if (!op || op.closed) return;
  try {
    op.postMessage(data, location.origin);
  } catch (err) {
    /* 主页面已经关了，笔记也已经落在这条记录里 */
  }
}

if (topic && topic.context) {
  document.title = `${topic.title || 'AI 助手'} · AI 助手`;
  const attemptId = String(topic.attemptId || '');
  // 笔记和网页里加的是同一份：读写同一条练习记录的 highlights
  const hl = new Highlighter(root, {
    get: (key) => {
      const a = attemptId ? attempts.get(attemptId) : null;
      return (a && a.highlights && a.highlights[key]) || [];
    },
    set: (key, list) => {
      if (!attemptId) return;
      const a = attempts.get(attemptId);
      if (!a) return;
      if (!a.highlights) a.highlights = {};
      if (Array.isArray(list) && list.length) a.highlights[key] = list;
      else delete a.highlights[key];
      attempts.save(a);
      tellOpener({ type: 'kyen-ai-note', key, list: a.highlights[key] || [] });
    },
    onChange: () => {},
    locateText: (text) => locateRequest(String(text || '')),
  });
  const drawer = new AIDrawer({ standalone: true, hl: () => hl });
  // 接着网页里那段对话看，不用重新问一遍
  if (Array.isArray(topic.history)) drawer.history = topic.history;
  if (Array.isArray(topic.messages)) drawer.messages = topic.messages;
  drawer.open(topic, root);
} else {
  root.append(
    h(
      'div',
      { class: 'ai-standalone-empty' },
      h('h1', {}, 'AI 助手'),
      h('p', {}, '这个窗口是从真题页点「⧉」打开的。现在没有材料——回真题页，点某一题下面的「🤖 问 AI」，再点面板右上角的 ⧉。'),
      h('p', { class: 'muted' }, '（也可以直接关掉这个窗口。）')
    )
  );
}
