import {spawn, execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, resolve} from 'node:path';
import {promisify} from 'node:util';
import {AgentError, defineAgent} from './base-agent.js';

const exec = promisify(execFile);
const maxProtocolLine = 32 * 1024 * 1024;
const maxReply = 1024 * 1024;
const normalize = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id) ? id : null;

function configuration() {
  const entry = process.env.CHAT_ROOM_DSH_ENTRY?.trim();
  if (entry && !isAbsolute(entry)) throw new AgentError('CLI_CONFIG','CHAT_ROOM_DSH_ENTRY 必须是 DSH 的绝对入口路径');
  const home = resolve(process.env.DSH_HOME?.trim() || resolve(homedir(), '.dsh'));
  return {command:entry ? process.execPath : 'dsh', args:entry ? [entry] : [], home, env:{...process.env, DSH_HOME:home}};
}

function scope(home) {
  let canonical = home;
  try { canonical = realpathSync.native(home); } catch { /* DSH may create its home on first start. */ }
  if (process.platform === 'win32') canonical = canonical.toLowerCase();
  return 'dsh:' + createHash('sha256').update(canonical).digest('hex');
}

class RpcError extends Error {
  constructor(error) {
    super('DSH ACP request failed');
    this.rpcCode = error?.code;
    this.detail = typeof error?.data === 'string' ? error.data : error?.data?.details ?? error?.message;
  }
}

function connect(config, cwd, onUpdate) {
  const child = spawn(config.command,[...config.args,'--profile','acp'],{cwd,env:config.env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let next = 0, buffer = '', terminal;
  const pending = new Map();
  const fail = error => {
    terminal ??= error;
    for (const {reject,timer} of pending.values()) {clearTimeout(timer); reject(terminal);}
    pending.clear();
  };
  const write = message => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  child.stderr.resume(); // Do not copy CLI logs, prompts or credentials into room audit entries.
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (terminal) return;
    buffer += chunk;
    let i;
    while ((i=buffer.indexOf('\n')) >= 0) {
      if (i > maxProtocolLine) break;
      const line=buffer.slice(0,i); buffer=buffer.slice(i+1);
      if (!line.trim()) continue;
      let msg;
      try { msg=JSON.parse(line); }
      catch { return fail(new AgentError('CLI_PROTOCOL','DSH ACP 输出不是有效的 JSON-RPC')); }
      if (msg?.jsonrpc !== '2.0') return fail(new AgentError('CLI_PROTOCOL','DSH ACP 返回了无效消息'));
      if (typeof msg.method === 'string') {
        if (msg.id != null) {
          // This integration has no interactive approval flow. Never automatically allow a request.
          if (msg.method === 'session/request_permission') {
            const reject=Array.isArray(msg.params?.options) && msg.params.options.find(o=>o?.kind==='reject_once' && typeof o.optionId==='string');
            write({id:msg.id,result:{outcome:reject ? {outcome:'selected',optionId:reject.optionId} : {outcome:'cancelled'}}});
          } else write({id:msg.id,error:{code:-32601,message:'Method not found'}});
        } else if (msg.method === 'session/update') {
          try {onUpdate(msg.params);}
          catch (error) {return fail(error);}
        }
      } else if (pending.has(msg.id)) {
        const {resolve,reject,timer}=pending.get(msg.id);
        pending.delete(msg.id); clearTimeout(timer);
        if (msg.error) reject(new RpcError(msg.error)); else resolve(msg.result);
      }
    }
    if (buffer.length > maxProtocolLine) fail(new AgentError('CLI_PROTOCOL','DSH ACP 消息过大'));
  });
  child.stdin.on('error', () => fail(new AgentError('CLI_EXIT','DSH ACP 连接中断')));
  child.on('error', error => fail(new AgentError(error.code==='ENOENT'?'CLI_NOT_FOUND':'CLI_START_FAILED',
    '无法启动 DSH CLI；请检查安装、PATH 或 CHAT_ROOM_DSH_ENTRY')));
  child.on('close', () => fail(new AgentError('CLI_EXIT','DSH ACP 提前退出；请检查 acp 配置和模型凭据')));
  return {
    request(method,params,ms=30000) {
      if (terminal) return Promise.reject(terminal);
      return new Promise((resolve,reject) => {
        const id=++next;
        const timer=setTimeout(() => fail(new AgentError('TIMEOUT','DSH 请求超时：'+method)),ms);
        pending.set(id,{resolve,reject,timer});
        write({id,method,params});
      });
    },
    stop() {
      child.stdin.end();
      const timer=setTimeout(() => child.kill('SIGKILL'),1500);
      timer.unref();
      child.once('close',()=>clearTimeout(timer));
    }
  };
}

function jsonReply(text) {
  const trimmed = text.trim();
  // Some configured models wrap a JSON-only reply in a single Markdown fence.
  return trimmed.match(/^```(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n[ \t]*```$/i)?.[1] ?? trimmed;
}

export function createDshAgent(configure = configuration) {
  return defineAgent({
    id:'dsh',
    name:'DSH',
    features:{resume:true},
    sessions:{normalize,scope:()=>scope(configure().home)},
    async diagnose(member) {
      const config = configure();
      try {
        const {stdout}=await exec(config.command,[...config.args,'--version'],{cwd:member.cwd,env:config.env,timeout:8000,windowsHide:true,maxBuffer:8192});
        return {command:config.command,version:stdout.trim()};
      } catch {
        return {command:null,error:'未能运行 DSH --version。请检查安装、PATH 或 CHAT_ROOM_DSH_ENTRY。'};
      }
    },
    async run(member, prompt, options) {
      if (member.permission !== 'danger-full-access')
        throw new AgentError('UNSUPPORTED_PERMISSION','DSH 未接入群聊权限隔离，必须明确选择不受限运行');
      const existing=member.sessionId;
      if (existing != null && !normalize(existing)) throw new AgentError('INVALID_SESSION','无效的 DSH 会话 ID');
      const config=configure();
      let id=existing, active=false, collecting=false, context=null, answer='', messageId, total=0;
      const rpc=connect(config,member.cwd,params=>{
        if (!collecting || params?.sessionId!==id) return;
        const update=params.update;
        if (update?.sessionUpdate==='usage_update' && Number.isSafeInteger(update.used) && update.used>=0 &&
          Number.isSafeInteger(update.size) && update.size>0) context={used:update.used,capacity:update.size};
        if (update?.sessionUpdate!=='agent_message_chunk' || update.content?.type!=='text' || typeof update.content.text!=='string') return;
        total += update.content.text.length;
        if (total>maxReply) throw new AgentError('INVALID_REPLY','DSH 回复过长');
        if (typeof update.messageId==='string' && messageId!==update.messageId) {
          messageId=update.messageId; answer='';
        }
        answer+=update.content.text;
      });
      let phase='初始化';
      try {
        const info=await rpc.request('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'ai-chat-room',version:'0.1.0'}});
        if (info?.protocolVersion!==1 || !info.agentCapabilities?.sessionCapabilities?.close ||
            !info.agentCapabilities.sessionCapabilities.resume)
          throw new AgentError('CLI_PROTOCOL','DSH 的 ACP 版本不支持本项目需要的 session/resume 和 session/close');
        const params={cwd:member.cwd,mcpServers:[]};
        phase = existing ? '续接会话' : '新建会话';
        if (existing) await rpc.request('session/resume',{...params,sessionId:existing});
        else id=normalize((await rpc.request('session/new',params))?.sessionId);
        if (!id) throw new AgentError('INVALID_SESSION','DSH 未返回有效的会话 ID');
        active=true;
        phase='群聊对话';
        collecting=true;
        const result=await rpc.request('session/prompt',{sessionId:id,prompt:[{type:'text',text:
          (options?.correction ? '只输出一个含 wake_who 的 JSON 对象，不要添加解释。' :
            '这是群聊成员调用。最终只输出一个 JSON 对象 {"text":"Markdown 正文","wake_who":null}。wake_who 填准确的成员名、成员名数组，或 null。不要添加 JSON 以外的内容。')+
          '\n\n'+prompt}]},180000);
        collecting=false;
        if (result?.stopReason!=='end_turn' || !answer.trim())
          throw new AgentError('INVALID_REPLY','DSH 未完成有效回复；请检查 acp 模型及凭据后重试');
        phase='关闭会话';
        active=false;
        await rpc.request('session/close',{sessionId:id},10000);
        return {sessionId:id,sessionCreated:!existing,answer:jsonReply(answer),context};
      } catch (error) {
        if (existing && phase==='续接会话' && error.rpcCode===-32602 && ['session is not resumable: ', 'Invalid params: session is not resumable: '].some(prefix => error.detail===prefix+existing))
          throw new AgentError('SESSION_NOT_FOUND','DSH 原会话不存在或无法续接');
        if (error instanceof RpcError)
          throw new AgentError('RUN_FAILED','DSH '+phase+'失败（ACP '+error.rpcCode+'）；请检查 acp 配置、工作目录或模型凭据');
        throw error;
      } finally {
        collecting=false;
        if (active) await rpc.request('session/close',{sessionId:id},5000).catch(()=>{});
        rpc.stop();
      }
    }
  });
}

export const dshAgent = createDshAgent();
