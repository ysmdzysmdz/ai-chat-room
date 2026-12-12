import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAgentRegistry} from '../server/agents.js';
import {Rooms} from '../server/rooms.js';
import {privateViewKey} from '../server/private-view.js';

const id='并行验收';
const members=['甲','乙','丙'].map(name=>({name,provider:'dsh',permission:'danger-full-access'}));
const create=store=>store.create({name:id,cwd:process.cwd(),members});
const batch=store=>store.view(id).messages.findLast(m=>m.parallelRound)?.parallelRound;
const member=(store,name)=>store.view(id).members.find(m=>m.id===name);
const slots=store=>batch(store).slots;
const until=async predicate=>{
  for (let i=0;i<100;i++) {
    if (predicate()) return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('room state did not reach the expected checkpoint');
};
function tracked(t) {
  const calls=[]; let cleanup=false;
  const store=new Rooms(':memory:',(member,prompt,options)=>new Promise((resolve,reject)=>{
    if (cleanup) return resolve({sessionId:'cleanup',answer:'清理'});
    calls.push({id:member.id,prompt,options,resolve,reject});
  }),0);
  create(store);
  t.after(async()=>{
    cleanup=true;
    for (const call of calls) call.resolve({sessionId:'cleanup',answer:'清理'});
    await store.jobs.get(id);
    store.db.close();
  });
  return {store,calls};
}

test('parallel mentions overlap, freeze public history, and do not relay embedded mentions',async t=>{
  const {store,calls}=tracked(t);
  const owner=privateViewKey('a'.repeat(64));
  store.post(id,'/私聊 @甲 私密请求',owner);
  await until(()=>calls.length===1);
  calls[0].resolve({sessionId:'private-session',answer:'私密回复'});
  await store.jobs.get(id);
  store.post(id,'普通公开消息');
  assert.throws(()=>store.post(id,{text:'/私聊 @甲 不应该发送',mode:'parallel'},owner));
  assert.throws(()=>store.post(id,{text:'普通正文 @甲 @乙',mode:'parallel'}));

  store.post(id,{text:'@甲 @乙 并行输入',mode:'parallel'});
  await until(()=>calls.length===3);
  const parallelRoundId=store.view(id).parallelRoundId;
  assert.ok(parallelRoundId);
  assert.equal(store.view(id).status,'running');
  assert.deepEqual(slots(store).map(s=>s.memberId),['甲','乙']);
  assert.throws(()=>store.post(id,'本轮尚未结束'));
  for (const call of calls.slice(1)) {
    assert.match(call.prompt,/普通公开消息/);
    assert.match(call.prompt,/并行输入/);
    const suffix='当前是独立并答模式：所有被＠的成员同时被点名，同时回答。请根据本轮开始前你可见的聊天记录，独立思考并回复。如需新建文件，请放在自己的第二工作目录；如需编辑已有文件，请先复制到自己的第二工作目录，再编辑副本，不要改动原文件。';
    assert.ok(call.prompt.endsWith('\n'+suffix));
    assert.equal(call.prompt.split(suffix).length,2);
    assert.doesNotMatch(call.prompt,/私密请求|私密回复/);
  }
  calls[2].resolve({sessionId:'session-乙',answer:'乙的独立结果 @丙'});
  calls[1].resolve({sessionId:'session-甲',answer:'甲的独立结果 @丙'});
  await store.jobs.get(id);
  const replies=store.view(id).messages.filter(m=>m.parallelRoundId===parallelRoundId);
  assert.equal(replies.length,2);
  assert.ok(replies.every(reply=>reply.wake_who===null && reply.text.includes('@丙')));
  assert.ok(slots(store).every(s=>s.status==='completed' && replies.some(reply=>reply.seq===s.messageSeq)));
  assert.equal(store.view(id).status,'idle');
  assert.equal(calls.length,3);

  store.post(id,'@甲 看看新消息');
  await until(()=>calls.length===4);
  assert.match(calls[3].prompt,/乙的独立结果/);
  assert.doesNotMatch(calls[3].prompt,/甲的独立结果|私密请求|私密回复/);
  calls[3].resolve({sessionId:'session-甲',answer:'结束'});
  await store.jobs.get(id);
});

test('interrupt and failure only affect their slots, not a successful sibling',async t=>{
  const {store,calls}=tracked(t);
  store.post(id,{text:'@甲 @乙 @丙 并行发言',mode:'parallel'});
  await until(()=>calls.some(c=>c.id==='甲')&&calls.some(c=>c.id==='乙'));
  const a=slots(store).find(s=>s.memberId==='甲');
  const b=slots(store).find(s=>s.memberId==='乙');
  assert.notEqual(a.runId,b.runId);
  assert.throws(()=>store.interrupt(id,{memberId:'乙',runId:a.runId}));
  assert.throws(()=>store.interrupt(id,{memberId:'甲',runId:'stale'}));
  const stopped=calls.find(c=>c.id==='甲');
  stopped.options.onPreview?.('临时半句');
  store.interrupt(id,{memberId:'甲',runId:a.runId});
  assert.equal(stopped.options.signal.aborted,true);
  assert.equal(calls.find(c=>c.id==='乙').options.signal.aborted,false);
  stopped.resolve({sessionId:'aborted-native',answer:'不可发布 @丙'});
  calls.find(c=>c.id==='乙').reject(new Error('模拟失败'));
  await until(()=>calls.some(c=>c.id==='丙'));
  calls.find(c=>c.id==='丙').resolve({sessionId:'session-丙',answer:'有效结果'});
  await store.jobs.get(id);
  assert.deepEqual(slots(store).map(s=>s.status),['interrupted','failed','completed']);
  assert.doesNotMatch(JSON.stringify(store.view(id).messages),/临时半句|不可发布/);
  assert.equal(member(store,'甲').cursor,0);
  assert.equal(store.view(id).status,'idle');
  assert.throws(()=>store.interrupt(id,{memberId:'甲',runId:a.runId}));
});

test('an interrupted process restart clears unfinished parallel slots and never redispatches',t=>{
  const dir=mkdtempSync(join(tmpdir(),'room-parallel-test-'));
  const file=join(dir,'rooms.sqlite'); let store;
  t.after(()=>{store?.db.close();rmSync(dir,{recursive:true,force:true});});
  store=new Rooms(file,()=>assert.fail('unexpected runtime invocation'),0);
  create(store);
  const room=store.get(id);
  const roundId='parallel-restart';
  room.status='running'; room.parallelRoundId=roundId;
  room.messages.push({seq:room.messages.length+1,author:'user',memberId:'用户',at:new Date().toISOString(),text:'@甲 @乙 中断',
    wake_who:null,parallelRound:{id:roundId,slots:[{memberId:'甲',runId:'run-1',status:'responding'},{memberId:'乙',runId:'run-2',status:'waiting'}]}});
  store.save(room);
  store.db.close();
  store=new Rooms(file,()=>assert.fail('must not redispatch after restart'),0);
  assert.notEqual(store.view(id).status,'running');
  assert.ok(!store.view(id).parallelRoundId);
  assert.ok(slots(store).every(s=>!['waiting','responding'].includes(s.status)));
  assert.equal(store.jobs.has(id),false);
});

test('unsupported remote cancel detaches immediately and does not adopt a stale native result', async t=>{
  const calls=[];
  const registry=createAgentRegistry([{id:'remote-fixture',name:'Remote fixture',features:{permissions:true,resume:true},
    run:(member,prompt)=>new Promise(resolve=>calls.push({session:member.sessionId,prompt,resolve}))}]);
  const store=new Rooms(':memory:',undefined,0,undefined,registry);
  t.after(()=>{for(const call of calls)call.resolve({sessionId:'ignored',answer:'ignored'});store.db.close();});
  store.create({name:id,cwd:process.cwd(),members:[{name:'甲',provider:'remote-fixture'}]});
  assert.throws(()=>store.post(id,{mode:'parallel',text:'@用户 请求'}));
  store.post(id,{mode:'parallel',text:'@全体成员 远端'});
  await until(()=>calls.length===1);
  const [slot]=slots(store);
  assert.equal(slot.memberId,'甲');
  assert.equal(slot.localOnly,true);
  store.interrupt(id,slot);
  await until(()=>store.view(id).status==='idle');
  assert.equal(slots(store)[0].status,'interrupted');
  assert.equal(member(store,'甲').sessionId,null);

  store.post(id,{mode:'parallel',text:'@甲 下一次'});
  await until(()=>calls.length===2);
  assert.equal(calls[1].session,null);
  calls[1].resolve({sessionId:'new-session',answer:'新的回复'});
  await until(()=>store.view(id).status==='idle');
  calls[0].resolve({sessionId:'stale-session',answer:'迟到的旧回复'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(member(store,'甲').sessionId,'new-session');
  assert.doesNotMatch(JSON.stringify(store.view(id).messages),/迟到的旧回复/);
  assert.deepEqual(store.calls(id,'甲').map(row=>row.status),['cancelled','completed']);
});
