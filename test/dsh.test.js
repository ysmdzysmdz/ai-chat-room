import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createDshAgent} from '../server/dsh.js';

const entry=fileURLToPath(new URL('./fixtures/dsh-acp.js',import.meta.url));
const main=fileURLToPath(new URL('../server/main.js',import.meta.url));

test('DSH group messages preserve member sessions after an app restart', {timeout:35000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'chat-dsh-test-'));
  const home=join(root,'dsh');
  await mkdir(home);
  const env={...process.env,DSH_HOME:home,CHAT_ROOM_DSH_ENTRY:entry,CHAT_ROOM_DATA:join(root,'data'),PORT:'0'};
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
  const {id}=await api('','POST',{name:'DSH 群聊',cwd:root},201);
  const room='/by-name/'+encodeURIComponent(id);
  await api(room+'/members','POST',{name:'前台',provider:'dsh'},400);
  for (const name of ['前台','后勤'])
    await api(room+'/members','POST',{name,provider:'dsh',permission:'danger-full-access'},201);
  const calls=name=>api(room+'/calls?member='+encodeURIComponent(name));
  async function ask(name,expected) {
    const initial=await api(room+'/messages','POST',{text:'你好，继续。',wake_who:name},202);
    let state=initial;
    for(let i=0;i<140 && state.status!=='idle' && state.status!=='paused';i++) {
      await delay(55);
      state=await api(room);
    }
    assert.equal(state.status,'idle',JSON.stringify(state.messages.at(-1)));
    const last=state.messages.at(-1);
    assert.equal(last.text,'第 '+expected+' 轮');
    assert.deepEqual(last.context,{used:expected*2,capacity:100});
    return (await calls(name)).at(-1);
  }
  const a=await ask('前台',1);
  const again=await ask('前台',2);
  const b=await ask('后勤',1);
  assert.equal(a.sessionCreated,1);
  assert.equal(again.inputSession,a.outputSession);
  assert.equal(again.sessionCreated,0);
  assert.notEqual(a.outputSession,b.outputSession);
  await stop();
  base=await boot();
  const after=await ask('前台',3);
  assert.equal(after.inputSession,a.outputSession);
  assert.equal(after.outputSession,a.outputSession);
  await api(room,'DELETE',{deleteAgentSessions:true});
  assert.deepEqual(new Set(await readdir(home)), new Set([a.outputSession,b.outputSession]));
});

test('DSH distinguishes an unknown session from a rejected permissions mode',async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-dsh-test-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const adapter=createDshAgent(()=>({command:process.execPath,args:[entry],home,env:{...process.env,DSH_HOME:home}}));
  const member={cwd:home,sessionId:'missing-session',permission:'danger-full-access'};
  await assert.rejects(adapter.run({...member,permission:'read-only'},'test'),{code:'UNSUPPORTED_PERMISSION'});
  await assert.rejects(adapter.run(member,'test'),{code:'SESSION_NOT_FOUND'});
});
