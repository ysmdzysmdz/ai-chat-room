import {AgentError} from './base-agent.js';
import {createHash} from 'node:crypto';
import {replyPreview} from './reply-preview.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { glob, open, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve, relative } from 'node:path';
import { createInterface } from 'node:readline';
import {sandboxMode} from '../shared/permissions.js';

/** @type {import('./base-agent.js').BaseAgent} */
export const codexAgent = {
  id:'codex',
  name:'Codex CLI',
  run:runCodex,
  features:{resume:true,images:true,models:true,efforts:true,permissions:true,cancel:true},
  context:(id,since)=>sessionContext(id,since),
  listModels:liveCodexModels,
  cachedModels:codexModels,
  diagnose:codexInstallation,
  shellProbe:{
    instructions(platform) {
      return '请实际使用 exec_command 的默认 shell，不传 shell 参数。' + (platform === 'win32' ?
        '用 [Environment]::ProcessPath 和 $PSVersionTable.PSVersion.ToString() 获取 shell 的路径、版本。' :
        '查询当前 shell 进程的可执行路径与版本。');
    },
    accepts(shell, version, platform) {
      return platform === 'win32' ? /[\\/]pwsh\.exe$/i.test(shell) && /^7\./.test(String(version)) : shell.startsWith('/');
    }
  },
  sessions:{normalize:value => isCodexThreadId(value) ? value.toLowerCase() : null, remove:deleteCodexThread, legacyFreshOwnership:true, scope:codexStorageScope}
};

function codexStorageScope() {
  const home=resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
  let canonical;
  try {canonical=realpathSync.native(home);} catch(error) {
    if(error.code!=='ENOENT') throw error;
    // Existing ancestor symlinks remain part of the storage identity.
    let ancestor=dirname(home);
    while(!existsSync(ancestor) && ancestor!==dirname(ancestor)) ancestor=dirname(ancestor);
    canonical=join(realpathSync.native(ancestor),relative(ancestor,home));
  }
  return 'codex:'+createHash('sha256').update(canonical).digest('hex');
}

export function codexModels() {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  try {
    const cache = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8'));
    return cache.models.filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => ({ id: m.slug, ...(Number.isSafeInteger(m.context_window) && m.context_window>0 ? {contextCapacity:m.context_window} : {}), efforts: (m.supported_reasoning_levels || []).map(r => r.effort) }));
  } catch { return []; }
}

export async function liveCodexModels() {
  const [command, ...args] = executable();
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, 'app-server'], { env:codexEnvironment(), windowsHide: true, stdio: ['pipe','pipe','ignore'] });
    const timer = setTimeout(() => finish(new Error('查询 CLI 超时')), 8000);
    const models = [];
    function finish(error) {
      clearTimeout(timer);
      child.kill();
      if (error) reject(error); else resolve(models);
    }
    function send(method, params, id) {
      child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
    }
    child.once('error', finish);
    child.once('close', () => finish(new Error('CLI 已关闭')));
    child.stdin.on('error', finish);
    createInterface({ input: child.stdout }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg.id) return;
      if (msg.error) return finish(new Error(msg.error.message));
      if (msg.id === 1) {
        send('initialized', {});
        send('model/list', {}, 2);
      } else if (Array.isArray(msg.result?.data)) {
        for (const m of msg.result.data) if (!m.hidden) models.push({ id: m.model, efforts: (m.supportedReasoningEfforts || []).map(r => r.reasoningEffort) });
        if (msg.result.nextCursor) send('model/list', { cursor: msg.result.nextCursor }, 2);
        else finish();
      }
    });
    send('initialize', { clientInfo: { name: 'ai_chat_room', version: '1' } }, 1);
  });
}

export const isCodexThreadId = value => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export async function deleteCodexThread(threadId) {
  if (!isCodexThreadId(threadId)) throw new Error('无效的 Codex 会话 ID');
  const id = threadId.toLowerCase();
  const [command, ...args] = executable();
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, 'app-server'], {
      env:codexEnvironment(), windowsHide:true, stdio:['pipe','pipe','ignore']
    });
    const lines = createInterface({input:child.stdout});
    let settled = false;
    const timer = setTimeout(() => finish(new Error('清理 Codex 会话超时')), 10000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.destroy();
      child.kill();
      if (error) reject(error); else resolve();
    }
    const send = (method, params, requestId) =>
      child.stdin.write(JSON.stringify({method, params, id:requestId}) + '\n');
    child.once('error', () => finish(new Error('无法启动 Codex 会话服务')));
    child.once('close', () => finish(new Error('Codex 会话服务未完成清理便退出')));
    child.stdin.on('error', () => finish(new Error('无法向 Codex 会话服务发送请求')));
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.id === 1) {
        if (!Object.hasOwn(message, 'result') || message.error)
          return finish(new Error('无法初始化 Codex 会话服务'));
        send('initialized', {});
        send('thread/delete', {threadId:id}, 2);
      } else if (message?.id === 2) {
        if (!message.error && Object.hasOwn(message, 'result')) return finish();
        // A preceding retry may already have removed this exact rollout.
        if (message.error?.code === -32600 &&
          message.error.message === 'no rollout found for thread id ' + id) return finish();
        if (message.error?.code === -32601)
          return finish(new Error('当前 Codex CLI 不支持删除本地会话，请更新后重试'));
        finish(new Error('Codex 未能删除指定的本地会话'));
      }
    });
    send('initialize', {clientInfo:{name:'ai_chat_room',version:'1'}}, 1);
  });
}

function preferredPwsh() {
  if (process.platform !== 'win32') return null;
  const candidates = [
    join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'native', 'powershell', 'pwsh.exe'),
    ...(process.env.PATH || '').split(delimiter)
      .filter(dir => /OpenAI\.CodexPrimaryRuntime[^\\/]*[\\/]dependencies[\\/]native[\\/]powershell$/i.test(dir))
      .map(dir => join(dir, 'pwsh.exe'))
  ];
  return candidates.find(path => existsSync(path)) ?? null;
}

function codexEnvironment() {
  const env = {...process.env};
  for (const key of ['CODEX_WINDOWS_REGISTERED_CORE', 'CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY',
    'CODEX_APP_TOOLS_PIPE_PATH', 'CODEX_APP_RUNTIME_CLI_PATH', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID',
    'CODEX_TOOL_CALL_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE']) delete env[key];
  const shell = preferredPwsh();
  if (shell) {
    const key = Object.keys(env).find(name => name.toLowerCase() === 'path') || 'Path';
    env[key] = dirname(shell) + delimiter + (env[key] || '');
  }
  return env;
}

export async function codexInstallation() {
  const result = {shell:preferredPwsh(), command:null};
  try {
    const [command, ...args] = executable();
    result.command = args.at(-1) || command;
    const {stdout} = await promisify(execFile)(command, [...args, '--version'], {
      env:codexEnvironment(), windowsHide:true, timeout:8000
    });
    result.version = stdout.trim();
  } catch (error) { result.error = error.stderr?.trim() || error.message; }
  return result;
}

function executable() {
  if (process.env.CHAT_CODEX_BIN) return [process.env.CHAT_CODEX_BIN];
  if (process.platform !== 'win32') return ['codex'];
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    const native = join(directory, 'codex.exe');
    if (existsSync(native)) return [native];
    const npmEntry = join(directory, 'node_modules/@openai/codex/bin/codex.js');
    if (existsSync(npmEntry)) return [process.execPath, npmEntry];
  }
  throw new AgentError('CLI_NOT_FOUND','找不到 Codex CLI，请确认 codex 在 PATH 中。');
}

// exec's turn.completed usage can span several model requests. Use the final
// token_count reported by this turn for the actual model context window.
export async function sessionContext(sessionId, since, home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  try {
    const cwd = join(home, 'sessions');
    for await (const path of glob('**/rollout-*-' + sessionId + '.jsonl', {cwd})) {
      const file = await open(join(cwd, path));
      try {
        const size = (await file.stat()).size;
        const tail = Buffer.alloc(Math.min(size, 1024 * 1024));
        await file.read(tail, 0, tail.length, size - tail.length);
        for (const line of tail.toString().split('\n').reverse()) {
          if (!line.includes('"token_count"')) continue;
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          if (event.payload?.type !== 'token_count' || Date.parse(event.timestamp) < since) continue;
          const info = event.payload.info;
          const used = info?.last_token_usage?.total_tokens;
          const capacity = info?.model_context_window;
          if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(capacity) && capacity > 0)
            return {used, capacity};
        }
      } finally { await file.close(); }
    }
  } catch { /* Session telemetry may be disabled. */ }
  return null;
}

export async function runCodex(member, prompt, {images = [], promptTimeoutMs = 180000, signal} = {}) {
  if (signal?.aborted) throw new AgentError('CANCELLED','已打断回复');
  if (!images.length) return runCodexTurn(member, prompt, [], promptTimeoutMs, signal);
  const dir = await mkdtemp(join(resolve(tmpdir()), 'room-images-')).catch(() => {
    throw new Error('无法创建本轮图片临时目录');
  });
  const paths = [];
  function redact(text) {
    for (const [i, path] of [...paths, dir].entries()) {
      const replacement = i === paths.length ? '[临时图片目录]' : '[图片 ' + (i + 1) + ']';
      for (const spelling of new Set([path, path.replaceAll('\\','/'), JSON.stringify(path).slice(1,-1)]))
        text = text.replaceAll(spelling, replacement);
    }
    return text;
  }
  let failed = false;
  try {
    const extensions = {'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'};
    for (const [index, image] of images.entries()) {
      if (signal?.aborted) throw new AgentError('CANCELLED','已打断回复');
      const ext = extensions[image.type];
      if (!ext) throw new Error('不支持的图片格式');
      const path = join(dir, (index + 1) + '.' + ext);
      paths.push(path);
      await writeFile(path, image.bytes, {flag:'wx', mode:0o600});
    }
    const result = await runCodexTurn(member, prompt, paths, promptTimeoutMs, signal);
    return {...result, answer:redact(result.answer)};
  } catch (e) {
    failed = true;
    throw new AgentError(e.code || 'RUN_FAILED',redact(e.message));
  } finally {
    await rm(dir, {recursive:true, force:true, maxRetries:3}).catch(() => {
      if (!failed) throw new Error('本轮图片临时目录清理失败');
    });
  }
}

function runCodexTurn(member, prompt, imagePaths, promptTimeoutMs, signal) {
  if (signal?.aborted) throw new AgentError('CANCELLED','已打断回复');
  const [command, ...args] = executable();
  const sandbox = sandboxMode(member.permission);
  args.push('exec', '--sandbox', sandbox);
  if (sandbox === 'workspace-write' && member.secondWorkspace) args.push('--add-dir', member.secondWorkspace);
  if (member.sessionId) args.push('resume');
  if (member.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(member.effort));
  if (member.model) args.push('--model', member.model);
  args.push('--json', '--skip-git-repo-check');
  for (const path of imagePaths) args.push('--image', path);
  if (member.sessionId) args.push(member.sessionId);
  args.push('-');

  return new Promise((resolve, reject) => {
    // Standalone CLI processes have no desktop package identity or parent thread.
    const env = codexEnvironment();
    const child = spawn(command, args, { cwd: member.cwd, env, windowsHide: true, shell: false });
    let sessionId;
    let answer = '';
    let detail = '';
    let turnError = '';
    let completed = false, usage;
    let timedOut = false;
    let cancelled = false;
    const kill = () => {
      if (!child.pid || child.exitCode != null || child.signalCode != null) return;
      if (process.platform === 'win32') {
        const killer=spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true,stdio:'ignore'});
        const fallback=()=>{if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');};
        killer.once('error',fallback);
        killer.once('close',code=>{if(code!==0) fallback();});
      } else child.kill('SIGKILL');
    };
    const cancel = () => { cancelled=true;clearTimeout(timer);if (!timedOut) kill(); };
    const timer = setTimeout(() => { timedOut=true;kill(); }, promptTimeoutMs);
    const cleanup = () => { clearTimeout(timer);signal?.removeEventListener('abort',cancel); };
    signal?.addEventListener('abort',cancel,{once:true});
    child.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-1800); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (['item.updated','item.completed'].includes(event.type) && event.item?.type === 'agent_message' && typeof event.item.text === 'string' && replyPreview()(event.item.text).trim()) clearTimeout(timer);
      if (event.type === 'thread.started') sessionId = event.thread_id;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      if (event.type === 'turn.failed') turnError = event.error?.message || 'Codex 执行失败';
      if (event.type === 'turn.completed') {
        completed = true;
        const u=event.usage;
        if (u) {
          const counters = Object.fromEntries(Object.entries({input:u.input_tokens,cachedInput:u.cached_input_tokens,output:u.output_tokens})
            .filter(([,n]) => Number.isSafeInteger(n) && n>=0));
          if (Object.keys(counters).length) usage=counters;
        }
      }
    });
    child.once('error', error => { cleanup(); reject(cancelled ? new AgentError('CANCELLED','已打断回复') : error.code === 'ENOENT' && existsSync(member.cwd) ? new AgentError('CLI_NOT_FOUND','无法启动 Codex CLI，请检查安装及 PATH') : error); });
    child.once('close', async code => {
      cleanup();
      if (cancelled) return reject(new AgentError('CANCELLED','已打断回复'));
      if (timedOut || code !== 0 || turnError || !completed || !sessionId || !answer) {
        const reason = turnError || detail.trim();
        const missing = isCodexThreadId(member.sessionId) && [
          'no rollout found for thread id ' + member.sessionId,
          'thread not found: ' + member.sessionId,
          'thread/resume: thread/resume failed: no rollout found for thread id ' + member.sessionId + ' (code -32600)'
        ].some(message => reason === message || (!turnError && reason === 'Error: ' + message));
        reject(new AgentError(timedOut ? 'TIMEOUT' : missing ? 'SESSION_NOT_FOUND' : !reason ? 'INVALID_REPLY' : 'RUN_FAILED',
          timedOut ? 'Codex 等待超时，请检查 CLI 后重试' : reason || 'Codex 未返回完整回复'));
      } else resolve({ sessionId, answer, sessionCreated:!member.sessionId, ...(usage ? {usage} : {}) });
    });
    child.stdin.on('error', () => {}); // Early CLI exit is reported by close.
    child.stdin.end(prompt, 'utf8');
  });
}
