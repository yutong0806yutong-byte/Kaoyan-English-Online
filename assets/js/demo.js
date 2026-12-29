// 试用版开关：`python server.py --share` 起的那个只读服务会在 index.html 里塞
// window.__KYEN_DEMO__ = true，用来把网站借给朋友看；
// 放在 GitHub Pages 这类纯静态托管上时没有本机服务，也自动算试用版。
// 打开后网页一律不碰本机 /api（AI、Obsidian 同步、单词突围、本机备份都关掉），
// 做题、判分、错题本、生词本、长难句本、笔记本这些纯浏览器的功能照常用。

const staticHost = typeof location !== 'undefined' && /\.github\.io$/i.test(location.hostname);

export const IS_DEMO = typeof window !== 'undefined' && (window.__KYEN_DEMO__ === true || staticHost);


/** 试用版点本机功能时统一给这句话。 */
export const DEMO_HINT = '试用版不连本机服务：AI、Obsidian 同步、单词突围、本机备份都要在完整版里用。';
