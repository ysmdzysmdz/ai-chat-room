import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';

import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
async function freePort(){const s=createServer();const p=await listen(s);await new Promise(r=>s.close(r));return p}
test('original Web Host dispatch: old turns live only in the model context',{skip:!process.env.CHAT_TEST_DSH_ENTRY,timeout:100000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'room-host-web-')),home=join(root,'home');await mkdir(home);
 const web=await freePort(),bridge=await freePort(),model=createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const v=JSON.parse(body);seen.push(v);const askingTool=seen.length===1 && v.tools?.some(x=>x.function?.name==='working_directory');const delta=askingTool?{role:'assistant',tool_calls:[{index:0,id:'fixture-cwd',type:'function',function:{name:'working_directory',arguments:'{}'}}]}:{role:'assistant',content:'answer-'+seen.length};res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({id:'local',object:'chat.completion.chunk',created:1,model:'reader',choices:[{index:0,delta,finish_reason:askingTool?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n')});
 const seen=[],mp=await listen(model);const owned=[];let cleanupBrowser; t.after(async()=>{await cleanupBrowser?.close();for(const child of owned){if(child.exitCode===null && child.signalCode===null){const end=new Promise(r=>child.once('exit',r));child.kill();await end}} await new Promise(r=>model.close(r));const actual=await realpath(root),parent=await realpath(tmpdir());if(dirname(actual)===parent && /^room-host-web-[a-z0-9]+$/i.test(basename(actual)))await rm(actual,{recursive:true,force:true,maxRetries:4});});
 const bundle=process.env.CHAT_TEST_DSH_PLUGIN;
 const cfg={cwd:root,roomId:'room',memberId:'member',bindingId:'pair',sessionId:randomUUID(),token:randomBytes(32).toString('hex'),port:bridge};
 const pair=join(root,'pair.json'),seed=join(root,'fixture-seed.mjs'),patch=join(home,'profiles','web','cordis.patch.yml');
 await mkdir(dirname(patch),{recursive:true});await writeFile(pair,JSON.stringify(cfg));
 await writeFile(seed,`export const inject=['commands','sessionController','connection','typertGateway']; export async function apply(ctx){ const {sessionId}=await ctx.sessionController.create({sessionId:'${cfg.sessionId}',cwd:${JSON.stringify(root)}});if(sessionId!=='${cfg.sessionId}')throw Error('session mismatch');await ctx.sessionController.selectModel({sessionId,provider:'local-fixture',model:'reader'}); /* Only the isolated synthetic owner initiates the two earlier rounds. */ const peer=ctx.connection.createPeer({principal:{kind:'owner'},interactions:'none'});const {agent}=await ctx.sessionController.resolveAgent(sessionId);for(const prompt of ['previous-one','previous-two']){await ctx.typertGateway.invoke({namespace:'session',method:'prompt',peer,args:{request:{sessionId,requestId:(await import('node:crypto')).randomUUID(),mode:'queue',content:[{type:'text',text:prompt}]}}});await agent.whenIdle()}${bundle ? "const command=await ctx.commands.execute(agent,'/ai-chat-room',[],AbortSignal.timeout(5000));if(command?.result.kind!=='success')throw Error('registration: '+JSON.stringify(command));" : ''}let turn=0,trigger=0,sent=false;ctx.on('session/event',(sess,e)=>{if(sess.id!==sessionId)return;if(e.type==='turn/start')turn=e.data.turn;if(e.type!=='user/message')return;const text=e.data.content?.map(b=>b.text).join('');if(text==='concurrent-room-test'&&!sent){sent=true;trigger=turn;void ctx.typertGateway.invoke({namespace:'session',method:'prompt',peer,args:{request:{sessionId,requestId:globalThis.crypto.randomUUID(),mode:'steer',content:[{type:'text',text:'concurrent-direct-test'}]}}})}if(text==='concurrent-direct-test')void import('node:fs/promises').then(fs=>fs.writeFile(${JSON.stringify(join(root,'concurrent'))},JSON.stringify({trigger,turn}))) });const {writeFile}=await import('node:fs/promises');await writeFile(${JSON.stringify(join(root,'ready'))},'ok')}`);
 await writeFile(patch,'- id: llm-pi-ai\n  config:\n    providers:\n      local-fixture:\n        api: openai-completions\n        apiKeyEnv: LOCAL_FIXTURE_KEY\n        baseURL: http://127.0.0.1:'+mp+'/v1\n        models: [{id: reader, input: [text]}]\n- insert:\n    - id: room-seed\n      name: '+JSON.stringify(seed.replaceAll('\\','/'))+'\n    - id: room-bridge\n      name: '+JSON.stringify(resolve('server/dsh-host-plugin.js').replaceAll('\\','/'))+'\n');
 const fakeUser=join(root,'user');await mkdir(fakeUser);const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:root,TMP:root,HOME:fakeUser,USERPROFILE:fakeUser,APPDATA:fakeUser,LOCALAPPDATA:fakeUser,DSH_HOME:home,LOCAL_FIXTURE_KEY:'fake',AI_ROOM_DSH_HOST_PAIR:pair,NO_PROXY:'127.0.0.1,localhost',NODE_OPTIONS:'--no-warnings',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
 if(bundle){
   delete env.AI_ROOM_DSH_HOST_PAIR;
   const install=spawnSync(process.execPath,[process.env.CHAT_TEST_DSH_ENTRY,'plugin','--profile','web','add',resolve(bundle),'--node-linker=hoisted','--store-dir',join(root,'store')],{env,windowsHide:true,encoding:'utf8',timeout:30000});
   assert.equal(install.status,0,install.stderr+install.stdout);
   await writeFile(patch,(await readFile(patch,'utf8')).split('    - id: room-bridge')[0]);
 }
 const child=spawn(process.execPath,[process.env.CHAT_TEST_DSH_ENTRY,'web','--no-open','--port',String(web)],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});owned.push(child);let diag='';const record=c=>{diag=(diag+c.toString().replace(/https?:\/\/\S+/g,'[url]').replaceAll(cfg.token,'[secret]')).slice(-4000)};child.stdout.on('data',record);child.stderr.on('data',record);
 for(let i=0;i<160;i++){if(child.exitCode!==null)throw Error('isolated host exited: '+diag);try{await readFile(join(root,'ready'));break}catch{}await sleep(250);if(i===159)throw Error('fixture not ready: '+diag)}
 const submit=async(prompt,id=randomUUID())=>{const r=await fetch('http://127.0.0.1:'+bridge+'/room-turn',{method:'POST',headers:{authorization:'Bearer '+cfg.token,'content-type':'application/json'},body:JSON.stringify({roomId:'room',memberId:'member',bindingId:'pair',requestId:id,prompt}),signal:AbortSignal.timeout(12000)});return [r.status,await r.json()]};
 if(!bundle){
 assert.ok(seen.some(r=>r.messages.some(m=>m.role==='tool' && JSON.stringify(m.content).includes('room-host-web-'))),'original tool actually returned the fixture cwd');
 const endpoint='http://127.0.0.1:'+bridge+'/room-turn';
 for(const [headers,payload] of [[{},{}],[{authorization:'Bearer '+cfg.token,origin:'http://evil.invalid'},{}],[{authorization:'Bearer '+cfg.token},{roomId:'other'}]]){
 const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(payload)});assert.equal(r.status,403);}
 const id=randomUUID(),out=await submit('new-only',id);assert.equal(out[0],200);assert.match(out[1].text,/^answer-/);assert.doesNotMatch(JSON.stringify(out),/previous-one|previous-two/);assert.match(JSON.stringify(seen.at(-1).messages),/previous-one/);assert.match(JSON.stringify(seen.at(-1).messages),/previous-two/);assert.equal((await submit('new-only',id))[0],409);
 }
 const appPort=await freePort(),base='http://127.0.0.1:'+appPort;
 const roomServer=spawn(process.execPath,[resolve('server/main.js')],{cwd:root,env:{...env,PORT:String(appPort),CHAT_ROOM_DATA:join(root,'room-data')},windowsHide:true,stdio:['ignore','pipe','pipe']});owned.push(roomServer);
 const api=async(path,data)=>{const r=await fetch(base+'/api/rooms'+path,data?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{});const v=await r.json();assert.ok(r.ok,JSON.stringify(v));return v};
 for(let i=0;;i++){try{await api('');break}catch(e){if(i>70)throw e;await sleep(80)}}
 await api('',{name:'room',cwd:root});const listed=await api('/by-name/room/dsh-host-pairs');assert.equal(listed[0].sessionId,cfg.sessionId);assert.ok(!JSON.stringify(listed).includes(cfg.token));
 if(bundle){
   assert.equal(listed.length,1);
   assert.ok(!('token' in listed[0]));
   await api('/by-name/room/members',{provider:'dsh-host',hostBindingId:listed[0].bindingId,name:'member',permission:'danger-full-access'});
   assert.deepEqual(await api('/by-name/room/dsh-host-pairs'),[]);
   await api('/by-name/room/messages',{text:'@member new room request'});
 }else{
 const {chromium}=await import('@playwright/test');const browser=await chromium.launch({channel:process.env.CHAT_BROWSER||(process.platform==='win32'?'msedge':'chromium')});cleanupBrowser=browser;const page=await browser.newPage();
 await page.addInitScript(()=>localStorage.setItem('room','room'));await page.goto(base);await page.getByRole('button',{name:'添加成员',exact:true}).click();
 await page.getByLabel('Agent 类型').selectOption('dsh-host');await page.getByLabel('成员名称').fill('member');await page.locator('select[name=hostBindingId]').selectOption('pair');await page.getByLabel('运行器未提供权限隔离').selectOption('danger-full-access');await page.getByRole('dialog').getByRole('button',{name:'添加成员'}).click();
 await page.getByRole('dialog').waitFor({state:'hidden',timeout:5000}).catch(async()=>{throw Error(await page.getByRole('dialog').innerText())});await page.locator('.cm-content').click();await page.keyboard.insertText('@member new room request');await page.getByRole('button',{name:'发送',exact:true}).click();
 }
 for(let i=0;;i++){const room=await api('/by-name/room');const delivered=room.messages.find(m=>m.memberId==='member');if(delivered){assert.match(delivered.text,/^answer-/);assert.equal(room.members.find(m=>m.id==='member').sessionId,cfg.sessionId);assert.doesNotMatch(JSON.stringify(room.messages),/previous-one|previous-two/);break}if(i>120)throw Error('Room delivery failed: '+room.status+' '+room.error);await sleep(100)}
 assert.match(JSON.stringify(seen.at(-1).messages),/previous-one/);assert.ok(!JSON.stringify(seen).includes(cfg.token));
 if(bundle)return;
 const overlap=await submit('concurrent-room-test');assert.equal(overlap[0],409,JSON.stringify(overlap));let split;
 for(let i=0;i<60;i++){try{split=JSON.parse(await readFile(join(root,'concurrent'),'utf8'));break}catch{}await sleep(100)}
 assert.ok(split && split.turn>split.trigger,'direct input must be preserved on a separate native turn');

});
