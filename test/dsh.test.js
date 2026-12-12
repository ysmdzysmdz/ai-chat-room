import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,rm,readdir,readFile,copyFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createDshAgent} from '../server/dsh.js';

const entry=fileURLToPath(new URL('./fixtures/dsh-acp.js',import.meta.url));
const main=fileURLToPath(new URL('../server/main.js',import.meta.url));
const fast=JSON.stringify(['fixture','fast']), pro=JSON.stringify(['fixture','pro']);
const pngData='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8AARGDiPwMAHfAD/aAzCYkAAAAASUVORK5CYII=';

test('DSH group messages preserve member sessions after an app restart', {timeout:35000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'chat-dsh-test-'));
  const home=join(root,'dsh');
  await mkdir(home);
  const env={...process.env,DSH_HOME:home,CHAT_ROOM_DSH_ENTRY:entry,CHAT_ROOM_DATA:join(root,'data'),PORT:'0'};
  if (process.platform==='win32') {
    const prefix=join(root,'npm prefix');
    const pkg=join(prefix,'node_modules','@deepseek-ai','dsh');
    await mkdir(join(pkg,'lib'),{recursive:true});
    await writeFile(join(prefix,'dsh.cmd'),'@exit /b 1');
    await writeFile(join(pkg,'package.json'),'{"type":"module"}');
    await copyFile(entry,join(pkg,'lib','bin.js'));
    const pathKey=Object.keys(env).find(key=>key.toLowerCase()==='path') || 'Path';
    env[pathKey]=prefix+';'+(env[pathKey] || '');
    delete env.CHAT_ROOM_DSH_ENTRY;
  }
  let child;
  async function stop() {
    if (child && child.exitCode===null && child.signalCode===null) {
      const done=once(child,'close');
      child.kill(); await done;
    }
  }
  t.after(async()=>{await stop();await rm(root,{recursive:true,force:true});});
  async function boot() {
    child=spawn(process.execPath,[main],{cwd:root,env,stdio:['ignore','pipe','inherit'],windowsHide:true});
    const [ready]=await Promise.race([once(child.stdout,'data'),once(child,'close').then(()=>{throw Error('聊天室提前退出');})]);
    const url=String(ready).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    return url+'/api/rooms';
  }
  let base=await boot();
  async function api(path,method='GET',value,status=200) {
    const res=await fetch(base+path,{method,...(value===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})});
    const data=await res.json();
    assert.equal(res.status,status,JSON.stringify(data));
    return data;
  }
  const {agents}=await api('');
  assert.equal(agents.find(a=>a.id==='dsh').available,true);
  assert.equal(agents.find(a=>a.id==='dsh').capabilities.removeSession,false);
  const choices=await api('/agents/dsh/models');
  assert.deepEqual(choices.map(choice=>choice.id),[fast,pro]);
  const [catalogSession]=await readdir(home);
  assert.ok(catalogSession);
  const {id}=await api('','POST',{name:'DSH 群聊',cwd:root},201);
  const room='/by-name/'+encodeURIComponent(id);
  assert.equal((await api(room)).dshPromptTimeoutMinutes,3);
  assert.equal((await api(room)).codexPromptTimeoutMinutes,5);
  for (const invalid of [0,61,1.5,null,'3']) await api(room+'/settings','PATCH',{codexPromptTimeoutMinutes:invalid},400);
  await api(room+'/settings','PATCH',{codexPromptTimeoutMinutes:6});
  for (const invalid of [0,61,1.5,null,'3']) await api(room+'/settings','PATCH',{dshPromptTimeoutMinutes:invalid},400);
  await api(room+'/settings','PATCH',{dshPromptTimeoutMinutes:8});
  assert.equal((await api(room+'/settings','PATCH',{defaultPermission:'read-only'})).dshPromptTimeoutMinutes,8);
  await api(room+'/members','POST',{name:'前台',provider:'dsh'},400);
  for (const name of ['前台','后勤'])
    await api(room+'/members','POST',{name,provider:'dsh',permission:'danger-full-access',model:name==='前台'?pro:''},201);
  const calls=name=>api(room+'/calls?member='+encodeURIComponent(name));
  const png={name:'小图.png',data:pngData};
  async function ask(name,expected,attachments=[]) {
    const initial=await api(room+'/messages','POST',{text:'你好，继续。',wake_who:name,attachments},202);
    let state=initial;
    for(let i=0;i<140 && state.status!=='idle' && state.status!=='paused';i++) {
      await delay(55);
      state=await api(room);
    }
    assert.equal(state.status,'idle',JSON.stringify(state.messages.at(-1)));
    const last=state.messages.at(-1);
    assert.equal(last.text,'第 '+expected+' 轮');
    assert.deepEqual(last.context,{used:expected*2,capacity:100});
    const call=(await calls(name)).at(-1);
    const session=JSON.parse(await readFile(join(home,call.outputSession),'utf8'));
    assert.equal(call.prompt,session.lastPrompt);
    assert.doesNotMatch(call.prompt,/imageNumber|imageNotAttached/);
    assert.deepEqual(session.images,[]);
    if (attachments.length) assert.match(call.prompt,/小图\.png/);
    assert.ok(!call.prompt.includes(png.data));
    assert.equal(call.prompt.includes('直接用纯文本或 Markdown 回复'),!call.inputSession);
    return call;
  }
  const a=await ask('前台',1,[png,png]);
  const savedModel=async call=>JSON.parse(await readFile(join(home,call.outputSession),'utf8')).model;
  assert.equal(await savedModel(a),pro);
  const roster=join(env.CHAT_ROOM_DATA,id,'群管家','群成员资料.md');
  assert.doesNotMatch(await readFile(roster,'utf8'),/输入：/);
  await api(room+'/members/'+encodeURIComponent('前台')+'/model','POST',{model:fast});
  assert.doesNotMatch(await readFile(roster,'utf8'),/输入：/);
  const again=await ask('前台',2,[png]);
  await api(room+'/members/'+encodeURIComponent('后勤')+'/model','POST',{model:pro});
  const b=await ask('后勤',1);
  const rows=JSON.parse(b.prompt.split('新增群消息按时间顺序如下：\n').at(-1));
  const links=rows.flatMap(row=>[...row.text.matchAll(/\[小图\.png\]\(<([^>]+)>\)/g)].map(match=>match[1]));
  assert.equal(new Set(links).size,3);
  for (const path of links) assert.equal((await readFile(path)).toString('base64'),png.data);
  assert.equal(await savedModel(again),fast);
  assert.equal(await savedModel(b),pro);
  assert.equal(a.sessionCreated,1);
  assert.equal(again.inputSession,a.outputSession);
  assert.equal(again.sessionCreated,0);
  assert.notEqual(a.outputSession,b.outputSession);
  await stop();
  base=await boot();
  assert.equal((await api(room)).codexPromptTimeoutMinutes,6);
  assert.equal((await api(room)).dshPromptTimeoutMinutes,8);
  await api(room+'/members/'+encodeURIComponent('前台')+'/model','POST',{model:pro});
  const after=await ask('前台',3,[png]);
  assert.equal(after.inputSession,a.outputSession);
  assert.equal(after.outputSession,a.outputSession);
  await api(room,'DELETE',{deleteAgentSessions:true});
  assert.deepEqual(new Set(await readdir(home)), new Set([catalogSession,a.outputSession,b.outputSession]));
});

test('DSH shares a model lookup and caches its first successful result until restart', async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-catalog-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  let lookups=0;
  const configure=()=>{
    lookups++;
    if (lookups===1) throw new Error('catalog unavailable');
    return {command:process.execPath,args:[entry],home,env:{...process.env,DSH_HOME:home}};
  };
  const adapter=createDshAgent(configure);
  await assert.rejects(adapter.listModels(),/catalog unavailable/);
  const [a,b]=await Promise.all([adapter.listModels(),adapter.listModels()]);
  assert.deepEqual(a.map(model=>model.id),[fast,pro]);
  assert.deepEqual(b,a);
  assert.deepEqual(await adapter.listModels(),a);
  assert.equal(lookups,2);
  assert.deepEqual(await createDshAgent(configure).listModels(),a);
  assert.equal(lookups,3);
});

test('DSH distinguishes an unknown session from a rejected permissions mode',async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-test-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  const adapter=createDshAgent(()=>({command:process.execPath,args:[entry],home,env:{...process.env,DSH_HOME:home}}));
  const member={cwd:home,sessionId:'missing-session',permission:'danger-full-access'};
  await assert.rejects(adapter.run({...member,permission:'read-only'},'test'),{code:'UNSUPPORTED_PERMISSION'});
  await assert.rejects(adapter.run(member,'test'),{code:'SESSION_NOT_FOUND'});
  assert.equal((await adapter.run({...member,sessionId:null},'fixture-timeout-body',{promptTimeoutMs:120})).answer.trim(),'first');
  await assert.rejects(adapter.run({...member,sessionId:null},'fixture-timeout',{promptTimeoutMs:20}),{code:'TIMEOUT',message:'DSH 请求超时：session/prompt'});
});

test('DSH interrupts a prompt before and after body and sends native cancellation', {timeout:5000}, async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-cancel-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  const adapter=createDshAgent(()=>({command:process.execPath,args:[entry],home,env:{...process.env,DSH_HOME:home}}));
  for (const hasBody of [false,true]) {
    const controller=new AbortController();
    const entered=join(home,'entered'), cancelled=join(home,'cancelled');
    const turn=adapter.run({cwd:home,sessionId:null,permission:'danger-full-access'},hasBody?'fixture-interrupt-body':'fixture-interrupt',{signal:controller.signal,onPreview:text=>{if(text.trim())controller.abort();}});
    const rejected=assert.rejects(turn,{code:'CANCELLED'});
    if (!hasBody) {
      for (let i=0;i<100;i++) {if (await readFile(entered,'utf8').catch(()=>null)) break;await delay(10);}
      controller.abort();
    }
    await rejected;
    assert.equal(await readFile(cancelled,'utf8'),await readFile(entered,'utf8'));
    await rm(entered);await rm(cancelled);
  }
});

test('installed DSH routes images through ACP only to the selected vision model', {skip:!process.env.CHAT_TEST_DSH_ENTRY},async t=>{
  const {saveProvider}=await import('../server/dsh-providers.js');
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-images-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  const requests=[];
  const endpoint=createServer(async (req,res)=>{
    const chunks=[];
    for await (const part of req) chunks.push(part);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const message={id:'fixture',object:'chat.completion.chunk',created:1,model:requests.at(-1).model,
      choices:[{index:0,delta:{role:'assistant',content:'{"text":"ok","wake_who":null}'},finish_reason:'stop'}]};
    res.end('data: '+JSON.stringify(message)+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>endpoint.listen(0,'127.0.0.1',resolve));
  t.after(()=>endpoint.close());
  const adapter=createDshAgent(()=>({command:process.execPath,args:[process.env.CHAT_TEST_DSH_ENTRY],
    home,env:{...process.env,DSH_HOME:home,CHAT_IMAGE_TEST_KEY:'local-test'}}));
  await adapter.listModels();
  saveProvider(home,{id:'local-image',config:{api:'openai-completions',apiKeyEnv:'CHAT_IMAGE_TEST_KEY',
    baseURL:'http://127.0.0.1:'+endpoint.address().port+'/v1',models:[{id:'vision',input:['text','image']},{id:'reader',input:['text']}]}});
  const data=pngData;
  const options={images:[{type:'image/png',bytes:Buffer.from(data,'base64')}],withoutImages:()=>'metadata only'};
  const member={cwd:home,permission:'danger-full-access',model:'["local-image","vision"]'};
  const first=await adapter.run(member,'image one',options);
  assert.equal(first.imageInput.enabled,true);
  assert.ok(JSON.stringify(requests.at(-1).messages).includes('data:image/png;base64,'+data));
  const resumed=await adapter.run({...member,model:'',sessionId:first.sessionId},'image two',options);
  assert.equal(resumed.sessionId,first.sessionId);
  assert.ok(JSON.stringify(requests.at(-1).messages.filter(m=>m.role==='user').at(-1)).includes(data));
  const reader=await adapter.run({...member,sessionId:first.sessionId,model:'["local-image","reader"]'},'image three',options);
  assert.equal(reader.imageInput.enabled,false);
  assert.equal(requests.at(-1).model,'reader');
  assert.match(JSON.stringify(requests.at(-1).messages),/metadata only/);
  assert.ok(!JSON.stringify(requests.at(-1).messages).includes(data));
});


test('provider registration preserves ACP settings and rejects duplicate and unsafe inputs',async t=>{
  const {providerConfig,saveProvider}=await import('../server/dsh-providers.js');
  const {parse}=await import('yaml');
  const home=await mkdtemp(join(tmpdir(),'chat-provider-test-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const dir=join(home,'profiles','acp');
  await mkdir(dir,{recursive:true});
  const file=join(dir,'cordis.patch.yml');
  await writeFile(file,'# keep this comment\n- id: acp\n  config: {model: previous}\n');
  const input={id:'new-gateway',api:'openai-completions',apiKeyEnv:'TEST_API_KEY',baseURL:'https://example.invalid/v1',models:['one','two']};
  saveProvider(home,providerConfig(input));
  const saved=await readFile(file,'utf8');
  assert.match(saved,/keep this comment/);
  assert.equal(parse(saved)[0].config.model,'previous');
  assert.deepEqual(parse(saved)[1].config.providers[input.id].models,[{id:'one'},{id:'two'}]);
  assert.throws(()=>saveProvider(home,providerConfig(input)),/已存在/);
  assert.equal(await readFile(file,'utf8'),saved);
  assert.throws(()=>providerConfig({...input,baseURL:'https://key@example.invalid'}));
  assert.throws(()=>providerConfig({...input,apiKeyEnv:'sk-private'}));
  const {goSettings}=await import('../server/provider-catalog.js');
  const preset={mode:'preset',models:['one','two'],modelInputs:{one:'image',two:'text'}};
  saveProvider(home,providerConfig(preset));
  assert.deepEqual(goSettings(home).modelInputs,preset.modelInputs);
  saveProvider(home,providerConfig({...preset,modelInputs:{one:'auto'}}));
  assert.deepEqual(goSettings(home).modelInputs,{two:'text'});
  assert.throws(()=>providerConfig({...preset,modelInputs:{one:'video'}}),/输入配置/);
});

test('DSH preview decodes fenced reply text across token boundaries', async () => {
  const {replyPreview}=await import('../server/reply-preview.js');
  const decode=replyPreview();
  const payload='```json\n'+String.raw`{"wake_who":["ignore"],"text":"第一段\n引号\" 和 \u597d"}`+'\n```';
  let last='';
  for (const ch of payload) {
    const text=decode(ch);
    assert.ok('第一段\n引号" 和 好'.startsWith(text));
    assert.ok(text.startsWith(last));
    last=text;
  }
  assert.equal(last,'第一段\n引号" 和 好');
});

test('DSH previews the active ACP message and replaces provisional text when its ID changes',async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-preview-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  const adapter=createDshAgent(()=>({command:process.execPath,args:[entry],home,env:{...process.env,DSH_HOME:home}}));
  const snapshots=[];
  const result=await adapter.run({cwd:home,permission:'danger-full-access'},'preview-test',
    {onPreview:text=>snapshots.push(text)});
  assert.deepEqual(snapshots,['临时正文','第','第 1 轮']);
  assert.equal(JSON.parse(result.answer).text,snapshots.at(-1));
});
