import {privateViewKey,openPrivate} from './private-view.js';
import {availableHostPairs} from './dsh-host-client.js';
import {listConversations, resolveChatBinding, startDebugMode} from './chatgpt-cdp.js';
import http from 'node:http';
import { mkdirSync, readFileSync, lstatSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGuide } from './steward.js';
import { readLocalPreview } from './file-preview.js';
import { Rooms } from './rooms.js';
import { runtimeReport } from './report.js';
import { agentCatalog, agentRegistry } from './agents.js';
import { browseDirectories } from './directories.js';

let port = Number(process.env.PORT || 4317);
const data = process.env.CHAT_ROOM_DATA || join(homedir(), '.ai-chat-room');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
let store;
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  if(value?.messages && Array.isArray(value.messages)){
    const hidden=value.messages[value.deliverySeq-1]?.privateOwner;
    value={...value,messages:value.messages.filter(m=>!m.privateOwner||m.privateOwner===res.privateView?.id).map(row=>{const {privateOwner,privateCipher,privateIdentity,...m}=row;return privateOwner?{...m,text:openPrivate(res.privateView,row)}:m})};
    for(const field of ['members','formerMembers']) if(Array.isArray(value[field]))value[field]=value[field].map(({privateIdentity,...member})=>member);
    if(hidden && hidden!==res.privateView?.id){value.target=null;value.deliverySeq=null;value.deliverySender=null;value.queue=[];delete value.activeReply;}
  }
  res.end(JSON.stringify(value));
}
async function body(req, limit = 160000) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('请求应为 JSON');
  const parts = [];
  let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > limit) throw new Error('请求过大');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
const server = http.createServer(async (req, res) => {
  const host = req.headers.host;
  if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)) {
    return json(res, 403, { error: '仅允许本机同源访问' });
  }
  res.privateView=privateViewKey(req.headers['x-private-view']);
  const path = new URL(req.url, 'http://' + host).pathname;
  try {
    const agentModels = path.match(/^\/api\/rooms\/agents\/([a-z0-9-]+)\/models$/);
    const settings=path.match(/^\/api\/rooms\/agents\/([a-z0-9-]+)\/model-providers\/(settings|discover)$/);
    if(settings) {
      const adapter=agentRegistry.get(settings[1]);
      if(settings[2]==='settings' && req.method==='GET' && adapter.providerSettings) return json(res,200,adapter.providerSettings());
      if(settings[2]==='discover' && req.method==='POST' && adapter.discoverModels) return json(res,200,await adapter.discoverModels(await body(req)));
      return json(res,400,{error:'运行器不支持此操作'});
    }
    const registration = path.match(/^\/api\/rooms\/agents\/([a-z0-9-]+)\/model-providers$/);
    if (registration && req.method === 'POST') {
      const adapter=agentRegistry.get(registration[1]);
      if (!adapter.registerModelProvider) return json(res,400,{error:'此运行器不支持注册模型提供方'});
      return json(res,201,await adapter.registerModelProvider(await body(req)));
    }
    if (agentModels && req.method === 'GET') return json(res, 200, await agentRegistry.listModels(agentModels[1]));
    if (path === '/api/rooms/codex-models' && req.method === 'GET')
      return json(res, 200, await agentRegistry.listModels('codex'));
    if (path === '/api/rooms/directories' && req.method === 'POST') {
      return json(res, 200, await browseDirectories((await body(req)).path));
    }
    if (path === '/api/rooms' && req.method === 'GET') {
      return json(res, 200, { rooms: store.all().map(({id, name}) => ({id, name})), cwd: homedir(), defaults: [], agents: agentCatalog() });
    }
    if (path === '/api/rooms' && req.method === 'POST') return json(res, 201, store.create(await body(req)));
    const hostPairs=path.match(/^\/api\/rooms\/by-name\/([^/]+)\/dsh-host-pairs$/);
    if(hostPairs && req.method==='GET'){const id=decodeURIComponent(hostPairs[1]);store.get(id);return json(res,200,availableHostPairs(id));}
    const chatgptChats=path.match(/^\/api\/rooms\/by-name\/([^/]+)\/chatgpt-chats$/);
    if(chatgptChats && req.method==='GET'){
      store.get(decodeURIComponent(chatgptChats[1]));
      return json(res,200,await listConversations());
    }
    if(path==='/api/rooms/chatgpt-start' && req.method==='POST') return json(res,200,await startDebugMode());
    const previewRoute = path.match(/^\/api\/rooms\/by-name\/([^/]+)\/preview$/);
    if (previewRoute && req.method === 'GET') {
      const id = decodeURIComponent(previewRoute[1]);
      store.get(id);
      res.writeHead(200, {'Content-Type':'text/event-stream', 'Cache-Control':'no-store'});
      let timer, blocked = false, dirty = false;
      function send() {
        timer = undefined;
        dirty = false;
        blocked = !res.write('data: ' + JSON.stringify(store.previews.get(id) ?? null) + '\n\n');
      }
      function schedule() {
        dirty = true;
        if (!blocked && !timer) timer = setTimeout(send,60);
      }
      function drain() { blocked = false; if (dirty) schedule(); }
      store.previewEvents.on('preview:'+id,schedule);
      res.on('drain',drain);
      res.on('close',() => {
        clearTimeout(timer);
        store.previewEvents.off('preview:'+id,schedule);
        res.off('drain',drain);
      });
      send();
      return;
    }
    const attachment = path.match(/^\/api\/rooms\/by-name\/([^/]+)\/attachments\/([a-f0-9-]{36})$/);
    if (attachment && req.method === 'GET') {
      const file = store.db.prepare('SELECT name,type,bytes FROM attachments WHERE roomId = ? AND id = ?').get(decodeURIComponent(attachment[1]),attachment[2]);
      if (!file) return json(res,404,{error:'附件不存在'});
      const preview = new URL(req.url,'http://' + host).searchParams.has('preview') && file.type.startsWith('image/');
      res.writeHead(200,{'Content-Type': preview ? file.type : 'application/octet-stream',
        'Content-Disposition': (preview ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/['()*]/g,c => '%' + c.charCodeAt(0).toString(16)),
        'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'});
      return res.end(file.bytes);
    }
    const profile = path.match(/^\/api\/rooms\/by-name\/([^/]+)\/members\/([^/]+)$/);
    if (profile && ['PATCH','DELETE'].includes(req.method)) {
      const values = await body(req);
      return json(res, 200, store.manageMember(decodeURIComponent(profile[1]), decodeURIComponent(profile[2]), values, req.method === 'DELETE'));
    }
    const contextRoute=path.match(/^\/api\/rooms\/by-name\/([^/]+)\/members\/([^/]+)\/context$/);
    if(contextRoute && req.method==='GET') {
      const room=store.get(decodeURIComponent(contextRoute[1]));
      const member=room.members.find(m=>m.kind==='ai' && m.id===decodeURIComponent(contextRoute[2]));
      if(!member) return json(res,404,{error:'AI 成员不存在'});
      return json(res,200,{context:await agentRegistry.getContext(member)});
    }
    const resetRoute = path.match(/^\/api\/rooms\/by-name\/([^/]+)\/members\/([^/]+)\/reset$/);
    if (resetRoute && req.method === 'POST')
      return json(res, 200, store.resetMember(decodeURIComponent(resetRoute[1]), decodeURIComponent(resetRoute[2]), await body(req)));
    const modelRoute = path.match(/^\/api\/rooms\/by-name\/([^/]+)\/members\/([^/]+)\/model$/);
    if (modelRoute && req.method === 'POST') {
      const input = await body(req);
      return json(res, 200, store.setModel(decodeURIComponent(modelRoute[1]), decodeURIComponent(modelRoute[2]), input.model, input.effort));
    }
    const route = path.match(/^\/api\/rooms\/by-name\/([^/]+)(?:\/(open-directory|uploads|messages|members|retry|pause|interrupt|calls|guides|files|report|settings))?$/);
    if (route) {
      const id = decodeURIComponent(route[1]);
      const action = route[2];
      if (action === 'settings' && req.method === 'PATCH') return json(res, 200, store.updateSettings(id, await body(req)));
      if (!action && req.method === 'PATCH') return json(res, 200, store.rename(id, (await body(req)).name));
      if (!action && req.method === 'DELETE') { const options = await body(req); return json(res, 200, await store.deleteRoom(id, {deleteAgentSessions:options?.deleteAgentSessions === true,deleteCodexSessions:options?.deleteCodexSessions === true})); }
      if (req.method === 'GET' && !action) return json(res, 200, store.view(id));
      if (req.method === 'GET' && (action === 'guides' || action === 'files')) {
        const params = new URL(req.url, 'http://' + host).searchParams;
        const room = store.get(id);
        const preview = action === 'guides' ? {type:'text/plain; charset=utf-8', body:readGuide(room, params.get('file'))}
          : await readLocalPreview(room, params.get('path'), params.has('image'));
        res.writeHead(200, {'Content-Type':preview.type, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
          'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy':"default-src 'none'; sandbox"});
        return res.end(preview.body);
      }
      if (req.method === 'GET' && action === 'calls') {
        const memberId = new URL(req.url, 'http://' + host).searchParams.get('member');
        return json(res, 200, store.calls(id, memberId));
      }
      if (req.method === 'POST') {
        const input = await body(req, ['uploads','messages'].includes(action) ? 14*1024*1024 : 160000);
        if (action === 'open-directory') {
          const folder = join(store.cache, store.get(id).name);
          if (!lstatSync(folder, {throwIfNoEntry:false})?.isDirectory()) throw Error('本群第二目录不存在或已被替换');
          const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
          await new Promise((done, fail) => {
            const child = spawn(opener, [folder], {stdio:'ignore'});
            child.once('error', () => fail(Error('无法启动文件管理器')));
            child.once('spawn', () => { child.unref(); done(); });
          });
          return json(res,200,{ok:true});
        }
        if (action === 'uploads') return json(res,201,store.saveAttachments(id,input.attachments));
        if (action === 'report') return json(res, 200, await runtimeReport(store, id, input.member, input.live === true));
        if (action === 'messages') return json(res, 202, store.post(id, input,res.privateView));
        if (action === 'members') {
          // ChatGPT 原会话在服务端解析绑定，避免客户端伪造标题或提交失效会话。
          if (input?.provider === 'chatgpt') input.chatgptChat = await resolveChatBinding(input.chatgptChatId);
          return json(res, 201, store.addMember(id, input));
        }
        if (action === 'interrupt') return json(res, 200, store.interrupt(id,input));
        if (action === 'pause') return json(res, 200, store.manualPause(id));
        if (action === 'retry') return json(res, 202, store.retry(id,res.privateView));
      }
    }
    if (req.method === 'GET' && (path === '/' || /^\/assets\/[\w.-]+$/.test(path))) {
      const name = path === '/' ? 'index.html' : path.slice(1);
      const file = readFileSync(join(dist, name));
      res.writeHead(200, { 'Content-Type': (mime[extname(name)] || 'application/octet-stream') + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff' });
      return res.end(file);
    }
    return json(res, 404, { error: '未找到' });
  } catch (error) {
    return json(res, 400, { error: error.message });
  }
});
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
export function start(run) {
  server.listen(port, '127.0.0.1', () => {
    port = server.address().port;
    mkdirSync(data, { recursive: true });
    store = new Rooms(join(data, 'named-rooms.sqlite'), run, undefined, undefined, agentRegistry, 'http://127.0.0.1:'+port);
    if (!store.db.prepare('PRAGMA user_version').get().user_version) {
      if (!store.all().length) store.create({ name: '项目协作', cwd: process.cwd() });
      store.db.exec('PRAGMA user_version = 1');
    }
    console.log('群间已启动 http://127.0.0.1:' + port);
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
