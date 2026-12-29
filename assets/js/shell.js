// 网站页面的外壳：顶部导航 + 页面容器。
// 首页、练习本、错题本、生词本、长难句本、笔记本这些「网站页面」共用一条顶栏，
// 三本在这里一律是页面链接（#/words、#/longs、#/notes）。
// 题目界面（years 里的试卷）里这三本是弹窗，见 exam.js。

import { h } from './util.js';
import { openSettings, openHelp } from './dialogs.js';

function navLink(href, label, key, active) {
  return h('a', { href, class: active === key ? 'on' : '' }, label);
}

export function topbar(active, backHref) {
  return h(
    'header',
    { class: 'site-top' },
    h(
      'nav',
      { class: 'site-nav' },
      navLink('#/', '首页', 'home', active),
      // 「返回」只在某些页面出现（比如成绩报告 → 练习本列表），插在首页和练习本之间
      backHref ? h('a', { href: backHref }, '返回') : null,
      navLink('#/history', '练习本', 'history', active),
      navLink('#/wrong', '错题本', 'wrong', active),
      navLink('#/words', '生词本', 'words', active),
      navLink('#/longs', '长难句本', 'longs', active),
      navLink('#/notes', '笔记本', 'notes', active),
      h('button', { type: 'button', onclick: () => openSettings() }, '设置'),
      h('button', { type: 'button', onclick: () => openHelp() }, '帮助')
    )
  );
}

export function page(active, ...children) {
  return h('div', { class: 'site' }, topbar(active), h('main', { class: 'page' }, ...children), siteFoot());
}

/** 顶栏带「返回」的版本：返回插在首页和练习本之间。 */
export function pageBack(active, backHref, ...children) {
  return h('div', { class: 'site' }, topbar(active, backHref), h('main', { class: 'page' }, ...children), siteFoot());
}

const ISSUE_URL = 'https://github.com/yutong0806yutong-byte/Kaoyan-English-Online/issues';

/** 页脚：非官方声明 + 权利人投诉通道（合规要求，别删）。 */
function siteFoot() {
  return h(
    'footer',
    { class: 'site-foot' },
    h(
      'p',
      {},
      '本站是个人独立开发的学习工具，非官方站点，与教育部教育考试院及任何命题、出版机构均无关联；题目与解析仅供个人学习研究使用。'
    ),
    h(
      'p',
      {},
      '如权利人认为内容侵犯其权益，请通过 ',
      h('a', { href: ISSUE_URL, target: '_blank', rel: 'noopener' }, 'GitHub Issue'),
      ' 告知，核实后会立即删除或替换相关内容。'
    )
  );
}
