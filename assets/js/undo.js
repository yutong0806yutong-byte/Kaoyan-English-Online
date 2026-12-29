// 统一的撤销栈：生词本收藏、高亮、长难句都进同一个 Ctrl+Z 队列，按时间先后撤销。

const stack = [];
const LIMIT = 100;

/** 记录一次可撤销的操作；run 负责真正撤销，label 用来说明提示语。 */
export function pushUndo(entry) {
  if (!entry || typeof entry.run !== 'function') return;
  stack.push(entry);
  if (stack.length > LIMIT) stack.shift();
}

export function undoCount() {
  return stack.length;
}

/** 撤销最近一次操作；没有可撤销的返回 null。 */
export function undoOnce() {
  const entry = stack.pop();
  if (!entry) return null;
  try {
    entry.run();
  } catch (err) {
    console.error(err);
  }
  return entry.label || '';
}

// 捕获阶段拦截 Ctrl+Z：有可撤销的动作就自己处理，否则让浏览器照常工作。
document.addEventListener(
  'keydown',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (String(e.key || '').toLowerCase() !== 'z') return;
    const target = e.target;
    if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!stack.length) return;
    undoOnce();
    e.preventDefault();
    e.stopPropagation();
  },
  true
);
