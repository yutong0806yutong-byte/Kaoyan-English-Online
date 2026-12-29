// AI 助手：问某一小题、拆长难句。
// 请求一律走本机 server.py 的 /api/ai：密钥存在用户目录，网页代码里没有密钥，
// 这样这个仓库推到 GitHub（公开）也不会泄露。没配 key 时只保留「复制提问」。
import { h, richText, toast, copyText } from './util.js';
import { IS_DEMO } from './demo.js';

const CACHE_KEY = 'kaoyan-ai-cache-v1';
const CACHE_MAX = 120;

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return data && typeof data === 'object' ? data : {};
  } catch (err) {
    return {};
  }
}

function writeCache(map) {
  try {
    const keys = Object.keys(map);
    for (const key of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) delete map[key];
    localStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch (err) {
    /* 存不下就算了，只是下次要重新问 */
  }
}

function cacheKey(topic, question) {
  const seed = `${topic?.key || ''}\u0000${question}`;
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36) + ':' + seed.length;
}

/** AI 回复里的 Markdown 标题转成粗体、去掉代码围栏（richText 只认这些）。 */
function tidy(text) {
  return String(text || '')
    .replace(/```[a-zA-Z]*\n?/g, '')
    .replace(/^#{1,6}\s+(.+)$/gm, '**$1**')
    .trim();
}

export class AIDrawer {
  constructor({ standalone = false, hl = null, attemptId = null, locate = null } = {}) {
    this.standalone = standalone; // 独立窗口（ai-window.html）里用的那个
    this.hlRef = hl; // 站内高亮/笔记实例
    this.attemptId = attemptId; // 当前这条练习记录（独立窗口写笔记要写回去）
    this.locateRef = locate; // 去左栏原文里定位一句话（独立窗口里由主页面代劳）
    this.topic = null;
    this.history = []; // 屏幕上显示的气泡 {role, text}
    this.messages = []; // 发给接口的上下文
    this.view = 'chat';
    this.busy = false;
    this.status = null;
    this.onKey = (e) => {
      if (e.key === 'Escape' && this.isOpen()) {
        e.stopPropagation();
        this.close();
      }
    };
    document.addEventListener('keydown', this.onKey, true);
  }

  isOpen() {
    return !!this.el && this.el.isConnected && this.el.classList.contains('show');
  }

  /** 挂到某个容器里（内嵌在题干下方）；独立窗口里挂到页面根节点。 */
  mount(container) {
    if (!this.el) {
      this.head = h('div', { class: 'ai-head' });
      this.body = h('div', { class: 'ai-body' });
      this.el = h('aside', { class: `ai-drawer${this.standalone ? ' standalone' : ''}`, role: 'dialog', 'aria-label': 'AI 助手' }, this.head, this.body);
    }
    const host = container || document.body;
    if (this.el.parentElement !== host) host.append(this.el);
    return this.el;
  }

  /** 打开一个话题：题目追问或长难句拆解。container 决定它出现在哪儿。 */
  async open(topic, container) {
    if (IS_DEMO) {
      this.openDemo(container, topic);
      return;
    }
    this.mount(container);
    this.lastHost = container || document.body; // 从独立窗口收回来时放回原处
    if (this.topic && this.topic.key !== topic.key) {
      this.history = [];
      this.messages = [];
    }
    this.topic = topic;
    this.view = 'chat';
    this.el.classList.add('show');
    this.render();
    if (!this.status) await this.refreshStatus();
    // 第一次用、还没填 Key：直接把设置面板摊开，省得用户自己去找 ⚙
    if (!this.history.length && this.status && !this.status.configured && !this.status.offline) this.view = 'setup';
    this.render();
    (this.input || this.body.querySelector('textarea'))?.focus();
    this.reveal();
  }

  /** 试用版：按钮照点，但不连本机服务，只把「为什么这里没有」说清楚。 */
  openDemo(container, topic) {
    this.mount(container);
    this.lastHost = container || document.body;
    this.topic = topic || this.topic;
    this.el.classList.add('show');
    this.head.innerHTML = '';
    this.body.innerHTML = '';
    this.head.append(
      h(
        'div',
        { class: 'ai-head-main' },
        h('div', { class: 'ai-title' }, '🤖 AI 助手'),
        h('div', { class: 'ai-sub' }, '试用版不可用')
      ),
      h('button', { class: 'ai-icon', type: 'button', title: '关闭（Esc）', 'aria-label': '关闭', onclick: () => this.close() }, '✕')
    );
    this.body.append(
      h(
        'div',
        { class: 'demo-ai' },
        h('b', {}, '试用版没有 AI 助手'),
        h('p', {}, 'AI 要连你自己电脑上的本机服务、用你自己的 API Key，所以只在完整版里能用。'),
        h('p', {}, '做题、判分、错题本、生词本、长难句本、笔记本在这里都照常。')
      )
    );
    this.reveal();
  }

  /** 面板挂在题干最后面：题干一长就落在屏幕外，只露个标题条，打开后滚到看得见的地方。 */
  reveal() {
    const el = this.el;
    if (!el || this.standalone) return;
    requestAnimationFrame(() => {
      if (!el.isConnected) return;
      try {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (err) {
        el.scrollIntoView();
      }
    });
  }

  close() {
    if (!this.el) return;
    this.el.classList.remove('show');
    this.el.remove(); // 内嵌的，收起来就把这块从题干下面摘掉，别留空框
  }

  /** 把这一题（或这句）拿到独立窗口里问，方便左右分屏。 */
  openWindow() {
    if (!this.topic) return;
    // 已经聊过的内容一起带过去，窗口里接着看、接着问，不用重新问一遍
    const payload = {
      ...this.topic,
      history: this.history,
      messages: this.messages,
      attemptId: this.attemptId?.() || '',
    };
    try {
      localStorage.setItem('kaoyan-ai-handoff', JSON.stringify(payload));
    } catch (err) {
      toast('浏览器不让写本地存储，开不了新窗口', 'err', 3600);
      return;
    }
    let win = null;
    try {
      win = window.open('ai-window.html', 'kyen-ai', 'width=560,height=820,menubar=no,toolbar=no,location=no,status=no');
    } catch (err) {
      win = null;
    }
    if (!win) {
      toast('浏览器把新窗口拦了：允许本页弹窗后再点一次', 'warn', 4200);
      return;
    }
    this.listenOpener();
    this.close(); // 主页面里收起，免得两边各问一半
  }

  /** 独立窗口那边：点「收回网页」就重新开内嵌面板，写了笔记就并回记录里。 */
  listenOpener() {
    if (this._onOpener) return;
    this._onOpener = (e) => {
      if (e.origin !== location.origin) return;
      const data = e.data || {};
      if (data.type === 'kyen-ai-back') this.reopenInline();
      else if (data.type === 'kyen-ai-note') this.applyNoteFromWindow(data.key, data.list);
      else if (data.type === 'kyen-ai-locate') this.locateRef?.(String(data.text || ''));
    };
    window.addEventListener('message', this._onOpener);
  }

  /** 从独立窗口收回到题干下面（对话内容还在）。 */
  reopenInline() {
    if (!this.topic) return;
    // 换过大题以后原来那块可能已经不在页面上了，退回右栏
    const host = this.lastHost && this.lastHost.isConnected ? this.lastHost : document.querySelector('.pane-right') || document.body;
    this.open(this.topic, host);
  }

  /** 独立窗口里写的笔记：并进主页面这份记录，免得两边各存一份。 */
  applyNoteFromWindow(key, list) {
    const store = this.hlRef?.()?.store;
    if (!store || !key) return;
    store.set(key, Array.isArray(list) ? list : []);
    store.onChange?.();
  }

  /** 独立窗口专用：把面板收回网页里，然后关掉自己。 */
  backToPage() {
    try {
      if (window.opener && !window.opener.closed) window.opener.postMessage({ type: 'kyen-ai-back' }, location.origin);
    } catch (err) {
      /* 主页面可能已经关了，那就只关窗口 */
    }
    window.close();
  }

  async refreshStatus(force = false) {
    if (this.status && !force) return this.status;
    try {
      const res = await fetch('/api/ai', { cache: 'no-store' });
      const data = await res.json();
      this.status = data && data.ok ? data : { configured: false, error: '本机服务没返回配置' };
    } catch (err) {
      this.status = { configured: false, offline: true };
    }
    return this.status;
  }

  // 渲染 ------------------------------------------------------------------
  render() {
    if (!this.el) return;
    this.head.innerHTML = '';
    this.head.append(
      h(
        'div',
        { class: 'ai-head-main' },
        h('div', { class: 'ai-title' }, '🤖 AI 助手'),
        h('div', { class: 'ai-sub' }, this.topic?.subtitle || this.topic?.title || '')
      ),
      h('button', { class: 'ai-icon', type: 'button', title: '设置接口与模型', 'aria-label': '设置', onclick: async () => { if (this.view === 'setup') this.view = 'chat'; else { this.view = 'setup'; await this.refreshStatus(true); } this.render(); } }, '⚙')
    );
    // 独立窗口里已经没有「再开一个窗口」这件事，按钮就不画
    if (!this.standalone) {
      this.head.append(h('button', { class: 'ai-icon', type: 'button', title: '在新窗口打开（可以和原文左右分屏）', 'aria-label': '在新窗口打开', onclick: () => this.openWindow() }, '⧉'));
    }
    // 独立窗口里给一个「收回网页」：关掉分屏、面板回到题干下面
    if (this.standalone && window.opener && !window.opener.closed) {
      this.head.append(h('button', { class: 'ai-icon', type: 'button', title: '收回网页里（不再分屏）', 'aria-label': '收回网页', onclick: () => this.backToPage() }, '↩'));
    }
    this.head.append(h('button', { class: 'ai-icon', type: 'button', title: this.standalone ? '关闭窗口' : '关闭（Esc）', 'aria-label': '关闭', onclick: () => (this.standalone ? window.close() : this.close()) }, '✕'));
    this.body.innerHTML = '';
    if (this.view === 'setup') this.body.append(this.setupView());
    else this.body.append(this.chatView());
    this.paintMarks();
  }

  /** 把存过的高亮/笔记重新画回对话上：每次 render 都会重建 DOM，mark 会跟着没。 */
  paintMarks() {
    if (!this.hlRef || !this.body) return;
    let hl = null;
    try {
      hl = this.hlRef();
    } catch (err) {
      hl = null;
    }
    if (!hl) return;
    try {
      hl.applyAll(this.body);
    } catch (err) {
      /* 画不上也不影响记录本身 */
    }
  }

  chatView() {
    const wrap = h('div', { class: 'ai-chat' });
    // data-hl 是站内划词高亮/笔记的容器标记：让选中 AI 回答也能加高亮/笔记；
    // key 跟这次对话绑定，同一道题再打开还是同一份记录。
    const msgs = h('div', { class: 'ai-msgs', dataset: { hl: `ai:${this.topic?.key || 'unknown'}` } });
    if (!this.history.length) {
      msgs.append(
        h(
          'div',
          { class: 'ai-hello' },
          h('p', {}, this.topic?.intro || '把这一题的材料都发给 AI 了，点下面的问题，或者自己打字问。'),
          this.status && !this.status.configured
            ? h(
                'p',
                { class: 'ai-warn' },
                this.status.offline
                  ? '现在连不上本机服务：请用「一键启动网站」打开网页，AI 才能用。用不了时可以先「复制提问」。'
                  : '还没设置 API Key，点右上角 ⚙ 填一下就能直接问。'
              )
            : null
        )
      );
    }
    for (const item of this.history) msgs.append(this.bubble(item));
    if (this.busy) msgs.append(h('div', { class: 'ai-msg assistant ai-thinking' }, h('span', { class: 'ai-dots' }, '● ● ●'), h('span', {}, ' AI 正在想…')));
    wrap.append(msgs);

    if (this.topic?.presets?.length) {
      wrap.append(
        h(
          'div',
          { class: 'ai-presets' },
          this.topic.presets.map((preset) =>
            h('button', { class: 'ai-chip', type: 'button', disabled: this.busy || null, onclick: () => this.send(preset.text) }, preset.label)
          )
        )
      );
    }

    this.input = h('textarea', {
      class: 'ai-input',
      rows: '2',
      placeholder: '追问…（Enter 发送，Shift+Enter 换行）',
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          this.send(this.input.value);
        }
      },
    });
    const send = h('button', { class: 'btn btn-primary ai-send', type: 'button', disabled: this.busy || null, onclick: () => this.send(this.input.value) }, this.busy ? '…' : '发送');
    wrap.append(h('div', { class: 'ai-compose' }, this.input, send));
    setTimeout(() => {
      msgs.scrollTop = msgs.scrollHeight;
    }, 0);
    return wrap;
  }

  bubble(item) {
    if (item.role === 'user') {
      return h('div', { class: 'ai-msg user' }, h('div', { class: 'ai-bubble' }, item.text));
    }
    if (item.role === 'error') {
      return h('div', { class: 'ai-msg error' }, h('div', { class: 'ai-bubble' }, item.text));
    }
    const box = h('div', { class: 'ai-msg assistant' }, h('div', { class: 'ai-bubble', html: richText(tidy(item.text)) }));
    if (item.text && item.text.length > 40) {
      box.append(
        h(
          'button',
          {
            class: 'ai-copy',
            type: 'button',
            onclick: async () => {
              const ok = await copyText(tidy(item.text));
              toast(ok ? '已复制这段回答' : '复制失败，请手动选中', ok ? 'ok' : 'err', 2000);
            },
          },
          '📋 复制'
        )
      );
    }
    return box;
  }

  setupView() {
    const status = this.status || {};
    const base = h('input', { class: 'ai-field', type: 'text', value: status.baseUrl || status.defaultBase || '', placeholder: 'https://…/v1' });
    const key = h('input', { class: 'ai-field', type: 'password', value: '', placeholder: status.hasKey ? `已保存（${status.keyMasked}），留空则不改` : '粘贴 API Key' });
    const model = h('input', { class: 'ai-field', type: 'text', value: status.model || '', placeholder: '模型名，例如 deepseek-chat', list: 'ai-model-list' });
    const list = h('datalist', { id: 'ai-model-list' });
    const hint = h('p', { class: 'ai-note' }, status.configPath ? `密钥保存在：${status.configPath}（不在仓库里，不会推到 GitHub）` : '');
    const models = h('button', { class: 'btn ai-mini', type: 'button' }, '读取模型列表');
    models.onclick = async () => {
      models.disabled = true;
      models.textContent = '读取中…';
      try {
        // 先把刚粘进来的 Key 存下，否则服务端手里没有 Key，读不到模型列表
        if (key.value.trim() || !status.hasKey) {
          const saved = await this.postConfig({ baseUrl: base.value.trim(), model: model.value.trim(), key: key.value.trim() });
          if (!saved) {
            toast('连不上本机服务，读不到模型列表', 'err', 3200);
            return;
          }
          if (!saved.hasKey) {
            toast('先在上面粘贴 API Key，再读模型列表', 'warn', 3200);
            return;
          }
        }
        const res = await fetch('/api/ai/models', { cache: 'no-store' });
        const data = await res.json();
        if (data && data.ok && data.models.length) {
          list.innerHTML = '';
          for (const name of data.models) list.append(h('option', { value: name }));
          if (!model.value && data.current) model.value = data.current;
          model.focus();
          toast(`读到 ${data.models.length} 个模型，点模型框下拉选一个，再点「保存」`, 'ok', 3600);
        } else {
          toast((data && data.error) || '没读到模型列表：把模型名按中转站文档手填进来就行', 'err', 4000);
        }
      } catch (err) {
        toast('连不上本机服务，读不到模型列表', 'err', 3200);
      } finally {
        models.disabled = false;
        models.textContent = '读取模型列表';
      }
    };
    const save = h('button', { class: 'btn btn-primary', type: 'button' }, '保存');
    save.onclick = async () => {
      save.disabled = true;
      save.textContent = '保存中…';
      const data = await this.postConfig({ baseUrl: base.value.trim(), model: model.value.trim(), key: key.value.trim() });
      if (data) {
        toast(data.configured ? '保存好了，可以开始问' : '保存了，但还缺 Key 或模型', data.configured ? 'ok' : 'warn', 2600);
        this.view = 'chat';
        this.render();
      } else {
        toast('连不上本机服务，保存失败：请用「一键启动网站」打开网页', 'err', 4000);
      }
      save.disabled = false;
      save.textContent = '保存';
    };
    const clear = h('button', { class: 'btn ai-mini ai-danger', type: 'button' }, '清空 Key');
    clear.onclick = async () => {
      try {
        const res = await fetch('/api/ai/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clearKey: true }) });
        const data = await res.json();
        if (data && data.ok) {
          this.status = data;
          toast('已清空 Key', 'info', 2000);
          this.render();
        }
      } catch (err) {
        toast('清空失败', 'err', 2400);
      }
    };
    return h(
      'div',
      { class: 'ai-setup' },
      h('p', { class: 'ai-note' }, '填中转站或任意 OpenAI 兼容接口。密钥只存在这台电脑上，网页里没有。'),
      h('label', { class: 'ai-label' }, '接口地址', base),
      h('label', { class: 'ai-label' }, 'API Key', key),
      h('label', { class: 'ai-label' }, '模型', model, list),
      h('div', { class: 'ai-actions' }, models, save, clear),
      hint
    );
  }

  /** 保存配置（地址 / 模型 / Key），成功后顺手刷新状态。 */
  async postConfig(payload) {
    try {
      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data && data.ok) this.status = data;
      return data;
    } catch (err) {
      return null;
    }
  }

  // 请求 ------------------------------------------------------------------
  async send(text) {
    const question = String(text || '').trim();
    if (!question || this.busy || !this.topic) return;
    if (this.status && this.status.offline) {
      this.view = 'setup';
      this.render();
      toast('AI 需要在「一键启动网站」打开的网页里用', 'warn', 3600);
      return;
    }
    if (!this.status || !this.status.configured) {
      this.view = 'setup';
      this.render();
      toast('先在 ⚙ 里填 API Key 和模型', 'warn', 3200);
      return;
    }

    const first = !this.messages.length;
    this.history.push({ role: 'user', text: question });
    if (first) {
      this.messages.push({ role: 'system', content: this.topic.system });
      this.messages.push({ role: 'user', content: `${this.topic.context}\n\n【我的问题】${question}` });
    } else {
      this.messages.push({ role: 'user', content: question });
    }
    this.busy = true;
    this.render();

    const key = first ? cacheKey(this.topic, question) : '';
    if (key) {
      const cached = readCache()[key];
      if (cached) {
        this.history.push({ role: 'assistant', text: cached });
        this.messages.push({ role: 'assistant', content: cached });
        this.busy = false;
        this.render();
        return;
      }
    }

    try {
      const res = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: this.messages, temperature: 0.3 }),
      });
      const data = await res.json();
      if (data && data.ok && data.text) {
        this.history.push({ role: 'assistant', text: data.text });
        this.messages.push({ role: 'assistant', content: data.text });
        if (key) {
          const map = readCache();
          map[key] = data.text;
          writeCache(map);
        }
      } else {
        this.messages.pop(); // 失败就把这句撤回，重问时上下文保持干净
        this.history.push({ role: 'error', text: (data && data.error) || 'AI 没有返回内容' });
      }
    } catch (err) {
      this.messages.pop();
      this.history.push({ role: 'error', text: '连不上本机服务：请确认网页是用「一键启动网站」打开的。' });
    } finally {
      this.busy = false;
      this.render();
    }
  }
}
