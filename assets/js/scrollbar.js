// 滚动条：滚动时半透明出现，停手约 1 秒后隐藏；鼠标移到滚动条上仍然可见，可以直接拖。
// 样式在 app.css 的「滚动条」一节（约 5px 粗，圆角，深浅主题各一套颜色）。

const LIVE_CLASS = 'scroll-live';
const HIDE_AFTER = 900;
const GUTTER = 16; // 鼠标离右边缘多近算「压在滚动条上」
const timers = new WeakMap();

/** 滚动事件的目标 → 真正带滚动条的元素（窗口滚动的目标是 document，落到 <html> 上）。 */
function scrollerFor(target) {
  if (!target || target === document || target === window || target === document.body) {
    return document.documentElement;
  }
  return target.nodeType === 1 ? target : null;
}

function reveal(el) {
  if (!el) return;
  el.classList.add(LIVE_CLASS);
  const timer = timers.get(el);
  if (timer) clearTimeout(timer);
  timers.set(
    el,
    setTimeout(() => {
      timers.delete(el);
      el.classList.remove(LIVE_CLASS);
    }, HIDE_AFTER)
  );
}

// 捕获阶段监听：窗口滚动、左右两栏、弹窗、生词本列表等所有容器都能收到
document.addEventListener(
  'scroll',
  (event) => reveal(scrollerFor(event.target)),
  { capture: true, passive: true }
);

// 直接按住滚动条（还没开始滚）时先显示出来，方便拖拽
document.addEventListener(
  'pointerdown',
  (event) => {
    const el = scrollerFor(event.target);
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    const box = el.getBoundingClientRect();
    if (event.clientX >= box.right - GUTTER) reveal(el);
  },
  { capture: true, passive: true }
);
