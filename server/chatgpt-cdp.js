/**
 * chatgpt-cdp.js —— 通过 CDP 驱动 ChatGPT 桌面端的已有会话
 *
 * 桌面端是 Chromium 打包的 MSIX 应用（包名 OpenAI.Codex），必须用
 * --remote-debugging-port=9222 启动（chatgpt-debug-start.ps1）。
 *
 * 相比早期 demo 脚本修复的问题：
 *  1. 同一会话在侧栏可出现多条（项目区 + 历史区）——按 ID 匹配时视为同一会话，
 *     已选中则不点击，未选中点击任一条目即可切换；
 *  2. 选中态的真实标记是 aria-current="page"（demo 使用的 data-*-active/
 *     data-*-selected 属性在当前版本不存在，导致切换确认永远超时）；
 *  3. Chat 云会话的消息区不是 article.message-row，而是 .thread-scroll-container
 *     中的 div[data-virtualized-turn]（用户气泡带 bg-user-message 类），demo 的
 *     回复捕获在云会话上完全失效；此处对两种布局分别采集；
 *  4. 发送按钮在编辑器有内容前是 disabled——插入文本后轮询到可用才点击，
 *     并确认消息真正进入会话（编辑器清空且出现新的用户消息）。
 */

import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const CDP_BASE = process.env.CHATGPT_CDP_URL || 'http://127.0.0.1:9222';
export const cdpHint = 'ChatGPT 桌面端未以调试模式运行。请在「添加 AI 成员 → ChatGPT 原会话」里点击「以调试模式重启 ChatGPT 桌面端」，或手动运行 powershell -ExecutionPolicy Bypass -File server/chatgpt-debug-start.ps1';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const bare = id => String(id || '').replace(/^local:/i, '');
const collapse = text => String(text || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * 以 CDP 调试模式重启 ChatGPT 桌面端（chatgpt-debug-start.ps1）。
 * 默认会结束正在运行的实例：MSIX 单实例应用只有旧进程全部退出后，
 * 新的调试端口参数才生效。返回 {ok, browser}。
 */
export async function startDebugMode() {
  if (process.platform !== 'win32') throw new Error('ChatGPT 桌面端桥仅支持 Windows');
  const script = fileURLToPath(new URL('./chatgpt-debug-start.ps1', import.meta.url));
  const child = spawn('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {windowsHide: true});
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('启动脚本 60 秒内未完成，请手动检查桌面端')); }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(new Error('无法运行 PowerShell：' + error.message)); });
    child.once('close', exitCode => { clearTimeout(timer); resolve(exitCode); });
  });
  const ready = (out + err).match(/CDP-READY:\s*(.+)/);
  if (code === 0 && ready) return {ok: true, browser: ready[1].trim()};
  const detail = [err.trim(), out.trim(), '退出码 ' + code].find(Boolean) || '未返回原因';
  throw new Error('未能以调试模式启动 ChatGPT 桌面端：' + detail.slice(0, 400));
}

// 桌面端一次只能打开一个会话；全局互斥避免并发切换互相踩踏。
let lock = Promise.resolve();
function withLock(task) {
  const run = lock.then(task, task);
  lock = run.then(() => {}, () => {});
  return run;
}

function checkAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('已中止与 ChatGPT 桌面端的本次收发'), {code: 'USER_INTERRUPT'});
}

async function cdpJson(path, timeoutMs = 4000) {
  let response;
  try { response = await fetch(CDP_BASE + path, {signal: AbortSignal.timeout(timeoutMs)}); }
  catch { throw new Error(cdpHint); }
  if (!response.ok) throw new Error('ChatGPT 调试端口返回 HTTP ' + response.status + '。' + cdpHint);
  return response.json();
}

export async function cdpVersion(timeoutMs = 2500) {
  return cdpJson('/json/version', timeoutMs);
}

async function openPage() {
  if (typeof WebSocket === 'undefined') throw new Error('当前 Node 运行时缺少全局 WebSocket，请使用 Node 21 及以上版本');
  const targets = await cdpJson('/json');
  const page = targets.find(t => t.type === 'page' && /index\.html/.test(t.url || '')) ||
    targets.find(t => t.type === 'page' && !/^devtools:/.test(t.url || ''));
  if (!page?.webSocketDebuggerUrl) throw new Error('ChatGPT 桌面端中没有可用的页面目标。' + cdpHint);
  return connect(page.webSocketDebuggerUrl);
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let nextId = 1;
    const api = {
      call(method, params) {
        return new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, {resolve: res, reject: rej});
          ws.send(JSON.stringify({id, method, params: params || {}}));
        });
      },
      async evalIn(expression) {
        const r = await api.call('Runtime.evaluate', {expression, returnByValue: true});
        if (r.exceptionDetails) {
          const detail = r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails);
          throw new Error('ChatGPT 页面脚本异常：' + String(detail).slice(0, 300));
        }
        return r.result?.value;
      },
      close() { try { ws.close(); } catch { /* already closed */ } }
    };
    const failAll = message => { for (const p of pending.values()) p.reject(new Error(message)); pending.clear(); };
    ws.onerror = () => reject(new Error('无法连接 ChatGPT 调试端口。' + cdpHint));
    ws.onclose = () => failAll('与 ChatGPT 桌面端的连接已断开，请确认应用仍在运行');
    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
      }
    };
    ws.onopen = async () => {
      try { await api.call('Runtime.enable'); resolve(api); }
      catch (error) { reject(error); }
    };
  });
}

// ---------- 页面内表达式 ----------

const PAGE_HELPERS = `
const norm = v => (v || '').trim();
const bareId = v => String(v || '').replace(/^local:/i, '');
const itemIds = e => [e.getAttribute('data-app-action-sidebar-thread-id'),
  e.getAttribute('data-sidebar-archive-chatgpt-id'),
  e.getAttribute('data-sidebar-archive-thread-id')].filter(Boolean);
const itemId = e => itemIds(e)[0] || '';
const itemTitle = e => norm(e.getAttribute('data-app-action-sidebar-thread-title') || e.getAttribute('aria-label') || e.textContent);
const itemActive = e => e.getAttribute('aria-current') === 'page'
  || e.getAttribute('data-app-action-sidebar-thread-active') === 'true'
  || e.getAttribute('data-app-action-sidebar-thread-selected') === 'true';
const kindOf = e => {
  const key = e.getAttribute('data-sidebar-archive-key') || '';
  const id = itemId(e);
  if (key.startsWith('codex:') || /^local:/i.test(id)) return 'local';
  if (key.startsWith('chatgpt:') || e.hasAttribute('data-sidebar-archive-chatgpt-id')) return 'chatgpt';
  return norm(e.getAttribute('data-app-action-sidebar-thread-kind'));
};
const sidebarItems = () => [...document.querySelectorAll('div.group[role="button"]')];
const clickItem = el => ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(type =>
  el.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, view: window})));
const visibleEditor = () => {
  const eds = [...document.querySelectorAll('div.ProseMirror[contenteditable="true"]')];
  return eds.filter(e => e.getClientRects().length).at(-1) || eds[0] || null;
};
`;

const LIST_EXPR = `(() => { ${PAGE_HELPERS}
  return JSON.stringify(sidebarItems()
    .map(e => ({id: itemId(e), title: itemTitle(e), kind: kindOf(e),
      active: itemActive(e), pinned: e.getAttribute('data-app-action-sidebar-thread-pinned') === 'true'}))
    .filter(x => x.id));
})()`;

function switchExpr(chatId) {
  return `(() => { ${PAGE_HELPERS}
    const target = ${JSON.stringify(chatId)};
    const hits = sidebarItems().filter(e => itemIds(e).some(v => v === target || bareId(v) === bareId(target)));
    if (!hits.length) return JSON.stringify({ok: false, reason: 'not-found'});
    const current = hits.find(itemActive);
    if (current) return JSON.stringify({ok: true, already: true, id: itemId(current), title: itemTitle(current)});
    clickItem(hits[0]);
    return JSON.stringify({ok: true, id: itemId(hits[0]), title: itemTitle(hits[0])});
  })()`;
}

const SELECTED_EXPR = `(() => { ${PAGE_HELPERS}
  const el = sidebarItems().find(itemActive);
  return JSON.stringify(el ? {id: itemId(el), title: itemTitle(el)} : null);
})()`;

// Dot 会话不在普通侧栏中：通过消息行的 React fiber 读取当前 dot 会话的稳定
// room-id（32 位十六进制）。Dot 的 NAV 入口名为 "dot"。
const DOT_ROOM_EXPR = `(() => {
  const row = document.querySelector('article.message-row[data-dot-message="true"]');
  if (!row) return JSON.stringify({open: false});
  let room = null;
  const fiberKey = Object.keys(row).find(k => k.startsWith('__reactFiber$'));
  if (fiberKey) {
    let f = row[fiberKey];
    for (let i = 0; i < 14 && f && !room; i++) {
      const props = f.memoizedProps || {};
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string' &&
          /^[0-9a-f]{32}$/i.test(v.id) && !v.id.includes('~')) { room = v.id; break; }
      }
      f = f.return;
    }
  }
  return JSON.stringify({open: true, room});
})()`;

const OPEN_DOT_EXPR = `(() => {
  const btn = [...document.querySelectorAll('nav button, button')].find(b =>
    (b.innerText || '').trim() === 'dot' && b.getClientRects().length);
  if (!btn) return JSON.stringify({ok: false, reason: 'no-dot-entry'});
  btn.click();
  return JSON.stringify({ok: true});
})()`;

// 当前打开的会话：dot 视图优先，否则取侧栏选中项。
const CURRENT_EXPR = `(() => { ${PAGE_HELPERS}
  const row = document.querySelector('article.message-row[data-dot-message="true"]');
  if (row) {
    let room = null;
    const fiberKey = Object.keys(row).find(k => k.startsWith('__reactFiber$'));
    if (fiberKey) {
      let f = row[fiberKey];
      for (let i = 0; i < 14 && f && !room; i++) {
        const props = f.memoizedProps || {};
        for (const k of Object.keys(props)) {
          const v = props[k];
          if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.id === 'string' &&
            /^[0-9a-f]{32}$/i.test(v.id) && !v.id.includes('~')) { room = v.id; break; }
        }
        f = f.return;
      }
    }
    if (room) return JSON.stringify({id: room, title: norm(document.title) || 'dot', kind: 'dot'});
  }
  const el = sidebarItems().find(itemActive);
  return JSON.stringify(el ? {id: itemId(el), title: itemTitle(el), kind: kindOf(el)} : null);
})()`;

// 三布局回复状态：同一页面可能同时存在多棵 transcript 树（当前会话、其他会话的
// 残留、工作台视图等），必须挑选「可见且内容最多」的活容器。Dot 会话的行带
// data-dot-message="true"：一个回复可能拆成多个连续行（多段），必须全部收集；
// 正文在 .message-text（天然分段、不含发言人与时间戳）。新消息总是落在活
// transcript 里，因此 transcript 有内容时优先按消息层分类：bg-user-message
// 气泡 = 用户消息，气泡外的 MarkdownRoot = 回复。
const STATE_EXPR = `(() => {
  const norm = v => (v || '').trim();
  const textOf = el => norm(el.innerText || el.textContent || '');
  let scroller = null, bestScore = -1;
  for (const tc of document.querySelectorAll('.thread-scroll-container')) {
    const content = tc.querySelectorAll('[class~="bg-user-message"], [class*="MarkdownRoot" i]').length;
    const score = (tc.clientHeight > 100 ? 100000 : 0) + content * 100 + tc.clientHeight;
    if (score > bestScore) { bestScore = score; scroller = tc; }
  }
  // 虚拟化列表会把视口外的 turn 隐藏（innerText 为空）；贴底保证尾部可读。
  if (scroller && scroller.clientHeight > 100) scroller.scrollTo(0, scroller.scrollHeight);
  const out = {};
  const isSelf = r => (' ' + r.className + ' ').includes(' self ');
  const bodyOf = r => r.querySelector('.message-text, [class*="MarkdownRoot" i], .message-body') || r;
  // Dot 列表：用户行没有 data-dot-message 属性，须以 dot 行定位其所属
  // .message-list 后收集同一列表内的全部行（含用户 self 行）。
  const anyDotRow = document.querySelector('article.message-row[data-dot-message="true"]');
  const dotList = anyDotRow ? (anyDotRow.closest('.message-list') || anyDotRow.parentElement) : null;
  const dotRows = dotList ? [...dotList.querySelectorAll('article.message-row')] : [];
  const rows = [...document.querySelectorAll('article.message-row')];
  const transcriptContent = scroller ? scroller.querySelectorAll('[class~="bg-user-message"], [class*="MarkdownRoot" i]').length : 0;
  // 会话视图可见性：活的 transcript（thread 容器）或任一消息行视图在场。
  out.view = Boolean((scroller && scroller.clientHeight > 100) || rows.length);
  if (dotRows.length) {
    // Dot 模式：一个回复可拆多行；完成的行带「回复/表情反应」操作按钮组，
    // 生成中的行没有。下一段可能在上一段完成数秒后才开始，完成判定需宽限期。
    out.layout = 'dot';
    out.count = dotRows.length;
    let userIdx = -1;
    for (let i = dotRows.length - 1; i >= 0; i--) if (isSelf(dotRows[i])) { userIdx = i; break; }
    out.lastUser = userIdx >= 0 ? textOf(bodyOf(dotRows[userIdx])) : '';
    const parts = [];
    for (let i = userIdx + 1; i < dotRows.length; i++) {
      if (isSelf(dotRows[i])) break;
      const text = textOf(bodyOf(dotRows[i]));
      if (text) parts.push(text);
    }
    out.replyParts = parts.length;
    out.lastAssistant = parts.join('\\n\\n');
    out.assistantAfterUser = userIdx >= 0 && parts.length > 0;
    const lastRow = dotRows[dotRows.length - 1];
    out.settled = Boolean(lastRow && !isSelf(lastRow) &&
      lastRow.querySelector('button[aria-label="回复"], button[aria-label*="反应"], button[aria-label*="react" i]'));
  } else if (rows.length && !transcriptContent) {
    out.layout = 'codex';
    out.count = rows.length;
    let lastUser = '', lastAssistant = '', userIdx = -1, asstIdx = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      const text = textOf(bodyOf(rows[i]));
      if (isSelf(rows[i])) { if (userIdx < 0) { userIdx = i; lastUser = text; } }
      else if (asstIdx < 0 && text) { asstIdx = i; lastAssistant = text; }
    }
    out.lastUser = lastUser;
    out.lastAssistant = lastAssistant;
    out.assistantAfterUser = asstIdx > userIdx;
  } else {
    out.layout = 'chat';
    const bubbles = [...(scroller ? scroller.querySelectorAll('[class~="bg-user-message"]') : [])];
    const replies = [...(scroller ? scroller.querySelectorAll('[class*="MarkdownRoot" i]') : [])]
      .filter(m => !m.closest('[class~="bg-user-message"]'));
    out.count = bubbles.length + replies.length;
    out.lastUser = bubbles.length ? textOf(bubbles.at(-1)) : '';
    out.lastAssistant = replies.length ? textOf(replies.at(-1)) : '';
    out.assistantAfterUser = Boolean(bubbles.length && replies.length &&
      (bubbles.at(-1).compareDocumentPosition(replies.at(-1)) & Node.DOCUMENT_POSITION_FOLLOWING));
  }
  const stop = document.querySelector('button[aria-label="停止"], button[aria-label*="Stop" i], button[data-testid="stop-button"]');
  out.generating = !!stop;
  return JSON.stringify(out);
})()`;

const EDITOR_EXPR = `(() => { ${PAGE_HELPERS}
  const ed = visibleEditor();
  if (!ed) return JSON.stringify({ok: false, reason: 'no-editor'});
  return JSON.stringify({ok: true, draft: norm(ed.innerText || '')});
})()`;

const FOCUS_EXPR = `(() => { ${PAGE_HELPERS}
  const ed = visibleEditor();
  if (!ed) return JSON.stringify({ok: false, reason: 'no-editor'});
  ed.focus();
  return JSON.stringify({ok: true});
})()`;

const SEND_STATE_EXPR = `(() => {
  const btns = [...document.querySelectorAll('button[aria-label="发送"], button[aria-label="Send"], button[data-testid="send-button"]')];
  const btn = btns.filter(b => b.getClientRects().length).at(-1) || btns[0] || null;
  if (!btn) return JSON.stringify({ok: false, reason: 'no-send-btn'});
  return JSON.stringify({ok: true, disabled: btn.disabled === true || btn.getAttribute('aria-disabled') === 'true'});
})()`;

const SEND_CLICK_EXPR = `(() => {
  const btns = [...document.querySelectorAll('button[aria-label="发送"], button[aria-label="Send"], button[data-testid="send-button"]')];
  const btn = btns.filter(b => b.getClientRects().length).at(-1) || btns[0] || null;
  if (!btn || btn.disabled === true) return JSON.stringify({ok: false, reason: 'send-disabled'});
  btn.click();
  return JSON.stringify({ok: true});
})()`;

function typeViaInsertTextExpr(text) {
  return `(() => { ${PAGE_HELPERS}
    const ed = visibleEditor();
    if (!ed) return JSON.stringify({ok: false, reason: 'no-editor'});
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    const inserted = document.execCommand('insertText', false, ${JSON.stringify(text)});
    return JSON.stringify({ok: true, inserted, text: ed.innerText || ''});
  })()`;
}

function typeViaPasteExpr(text) {
  return `(() => { ${PAGE_HELPERS}
    const ed = visibleEditor();
    if (!ed) return JSON.stringify({ok: false, reason: 'no-editor'});
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    const data = new DataTransfer();
    data.setData('text/plain', ${JSON.stringify(text)});
    ed.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    return JSON.stringify({ok: true, text: ed.innerText || ''});
  })()`;
}

// ---------- 对外操作 ----------

/** 列出侧栏会话（同一会话出现多条时合并，选中态取并集），并附当前打开的会话。 */
export async function listConversations() {
  return withLock(async () => {
    const api = await openPage();
    try {
      const rows = JSON.parse(await api.evalIn(LIST_EXPR));
      const merged = new Map();
      for (const row of rows) {
        const key = bare(row.id).toLowerCase();
        const prev = merged.get(key);
        if (!prev) merged.set(key, {...row});
        else {
          prev.active = prev.active || row.active;
          prev.pinned = prev.pinned || row.pinned;
          if (!prev.kind && row.kind) prev.kind = row.kind;
          if (!prev.title && row.title) prev.title = row.title;
        }
      }
      let current = null;
      try { current = JSON.parse(await api.evalIn(CURRENT_EXPR)); } catch { current = null; }
      return {chats: [...merged.values()], current};
    } finally { api.close(); }
  });
}

/** 添加成员时校验所选会话仍存在，返回可持久化的绑定信息。
 *  支持三类目标：侧栏会话 id、当前打开的 dot 会话（32 位 room id）。 */
export async function resolveChatBinding(chatId) {
  if (typeof chatId !== 'string' || !chatId.trim()) throw new Error('请选择要接入的 ChatGPT 原会话');
  const {chats, current} = await listConversations();
  const hit = chats.find(row => bare(row.id) === bare(chatId));
  if (hit) return {id: hit.id, title: hit.title, kind: hit.kind || ''};
  if (current && bare(current.id) === bare(chatId)) return {id: current.id, title: current.title, kind: current.kind || 'dot'};
  throw new Error('所选会话不在 ChatGPT 侧栏中（可能已被删除或桌面端已重启），请刷新列表后重新选择');
}

async function waitFor(predicate, timeoutMs, intervalMs, signal) {
  const start = Date.now();
  for (;;) {
    checkAborted(signal);
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start >= timeoutMs) return null;
    await sleep(intervalMs);
  }
}

async function state(api) {
  return JSON.parse(await api.evalIn(STATE_EXPR));
}

async function typeMessage(api, message, signal) {
  checkAborted(signal);
  // ProseMirror 的多行输入优先走 CDP 的 Input.insertText（等同真实文本插入），
  // 失败时回退 execCommand insertText 与 paste 事件，三者都校验编辑器内容。
  await api.evalIn(FOCUS_EXPR);
  let editorText = '';
  try {
    await api.call('Input.insertText', {text: message});
    await sleep(250);
    editorText = JSON.parse(await api.evalIn(EDITOR_EXPR)).draft || '';
  } catch { editorText = ''; }
  if (collapse(editorText) !== collapse(message)) {
    const direct = JSON.parse(await api.evalIn(typeViaInsertTextExpr(message)));
    if (!direct.ok || !direct.inserted || collapse(direct.text) !== collapse(message)) {
      const pasted = JSON.parse(await api.evalIn(typeViaPasteExpr(message)));
      if (!pasted.ok || collapse(pasted.text) !== collapse(message))
        throw new Error('无法把消息写入 ChatGPT 输入框，请检查桌面端是否弹出了对话框或更新了界面');
    }
  }
}

async function sendViaButton(api, signal) {
  const ready = await waitFor(async () => {
    const check = JSON.parse(await api.evalIn(SEND_STATE_EXPR));
    return check.ok && !check.disabled;
  }, 6000, 150, signal);
  if (!ready) {
    const check = JSON.parse(await api.evalIn(SEND_STATE_EXPR));
    throw new Error(check.ok ? 'ChatGPT 发送按钮未就绪，请检查桌面端输入框' : '找不到 ChatGPT 发送按钮，界面可能已更新');
  }
  const clicked = JSON.parse(await api.evalIn(SEND_CLICK_EXPR));
  if (!clicked.ok) throw new Error('点击 ChatGPT 发送按钮失败');
}

async function waitReply(api, timeoutMs, signal) {
  const start = Date.now();
  let stable = null;
  let hits = 0;
  let viewMissing = 0;
  for (;;) {
    checkAborted(signal);
    await sleep(700);
    const s = await state(api);
    if (!s.view) {
      // 桌面端被切到其他界面（工作台、设置等）时立即给出可操作的错误。
      if (++viewMissing >= 15) throw new Error('ChatGPT 已离开会话视图（可能被切到其他界面）。请在桌面端回到该会话后重试');
    } else viewMissing = 0;
    const reply = collapse(s.lastAssistant);
    // 消息送达后，最后一个回复节点若在 DOM 上位于我们这条用户消息之后，
    // 它就是对本次消息的新回复（回复文字可能与上一轮相同，不可作判据）。
    const fresh = reply && s.assistantAfterUser;
    // Dot 的一个回复可拆成多行陆续出现：行尾出现操作按钮组才算该行结算，
    // 且需要更长的静止宽限期，避免把「上一段刚完成、下一段还没开始」误判为全部完成。
    const settled = s.layout === 'dot' ? s.settled === true : true;
    const stableNeeded = s.layout === 'dot' ? 8 : 3;
    if (!s.generating && fresh && settled) {
      if (reply === stable) { if (++hits >= stableNeeded) return s.lastAssistant.trim(); }
      else { stable = reply; hits = 1; }
    } else { stable = null; hits = 0; }
    if (Date.now() - start >= timeoutMs) {
      if (s.generating) throw new Error('等待 ChatGPT 回复超时（约 ' + Math.round(timeoutMs / 1000 / 60) + ' 分钟）：回复仍在生成，请到桌面端原会话查看');
      throw new Error('等待 ChatGPT 回复超时（约 ' + Math.round(timeoutMs / 1000 / 60) + ' 分钟）');
    }
  }
}

/**
 * 切到指定会话、发送一条消息并等待回复完成。
 * @param {object} options
 * @param {string} options.chatId 侧栏会话 id（含 local: 前缀）或 dot 会话的 32 位 room id
 * @param {string} [options.kind] 'dot' 表示绑定的是 dot 会话（不在普通侧栏中）
 * @returns {Promise<{chatId:string,title:string,reply:string}>}
 */
export async function runConversationTurn({chatId, kind = '', message, timeoutMs = 600000, signal} = {}) {
  if (typeof chatId !== 'string' || !chatId.trim()) throw new Error('未指定要接入的 ChatGPT 会话');
  if (typeof message !== 'string' || !message.trim()) throw new Error('要发送到 ChatGPT 的消息为空');
  return withLock(() => turnLocked({chatId, kind, message, timeoutMs, signal}));
}

async function turnLocked({chatId, kind, message, timeoutMs, signal}) {
  const api = await openPage();
  try {
    let switched = JSON.parse(await api.evalIn(switchExpr(chatId)));
    if (!switched.ok && kind === 'dot') {
      // dot 会话不在普通侧栏：先看当前 dot 视图是否就是目标，否则经 NAV 入口打开。
      const dotNow = JSON.parse(await api.evalIn(DOT_ROOM_EXPR));
      const alreadyDot = dotNow.open && dotNow.room && bare(dotNow.room) === bare(chatId);
      if (!alreadyDot) {
        const opened = JSON.parse(await api.evalIn(OPEN_DOT_EXPR));
        if (!opened.ok) throw new Error('找不到 dot 入口，请在桌面端手动打开该 dot 会话后重试');
        const matched = await waitFor(async () => {
          const d = JSON.parse(await api.evalIn(DOT_ROOM_EXPR));
          return d.open && d.room && bare(d.room) === bare(chatId);
        }, 15000, 600, signal);
        if (!matched) throw new Error('打开的 dot 会话与成员绑定的不一致，请在桌面端切到该 dot 会话后重试');
      }
      switched = {ok: true, already: true, id: chatId, title: 'dot'};
    }
    if (!switched.ok) throw new Error('ChatGPT 侧栏中找不到会话 ' + chatId + '：它可能已被删除，请移除成员后重新添加');
    if (!switched.already) {
      const confirmed = await waitFor(async () => {
        const sel = JSON.parse(await api.evalIn(SELECTED_EXPR));
        return sel && bare(sel.id) === bare(switched.id || chatId);
      }, 10000, 400, signal);
      if (!confirmed) throw new Error('切换 ChatGPT 会话超时，请查看桌面端是否弹出了确认或错误提示');
    }
    const editorReady = await waitFor(async () => {
      const editor = JSON.parse(await api.evalIn(EDITOR_EXPR));
      return editor.ok;
    }, 12000, 400, signal);
    if (!editorReady) throw new Error('ChatGPT 输入框未就绪，请查看桌面端当前状态');

    const baseline = await state(api);
    const editor = JSON.parse(await api.evalIn(EDITOR_EXPR));
    if (editor.draft && collapse(editor.draft) !== collapse(message))
      throw new Error('ChatGPT 输入框中存在未发送的草稿，为避免误发已中止。请到桌面端清空草稿后重试');

    await typeMessage(api, message, signal);
    await sendViaButton(api, signal);

    const delivered = await waitFor(async () => {
      const s = await state(api);
      return collapse(s.lastUser) !== collapse(baseline.lastUser) || s.count > baseline.count;
    }, 30000, 400, signal);
    if (!delivered) throw new Error('消息未能送入 ChatGPT（发送后 30 秒内未出现在会话里），请检查桌面端是否联网或弹出了错误');

    const reply = await waitReply(api, timeoutMs, signal);
    const sel = JSON.parse(await api.evalIn(SELECTED_EXPR));
    return {chatId: switched.id || chatId, title: (sel && sel.title) || switched.title || '', reply};
  } finally {
    api.close();
  }
}
