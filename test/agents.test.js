import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runCodex} from '../server/codex.js';
import {agentRegistry, createAgentRegistry} from '../server/agents.js';
import {runtimeReport} from '../server/report.js';

test('Codex interrupts the active exec process before and after body', {timeout:5000}, async t=>{
  const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
  const {setTimeout:wait}=await import('node:timers/promises');
  const cwd=await mkdtemp(join(tmpdir(),'chat-codex-cancel-'));
  const saved=process.env.CHAT_CODEX_BIN; process.env.CHAT_CODEX_BIN=process.execPath;
  const controller=new AbortController();
  t.after(async()=>{controller.abort();if(saved===undefined) delete process.env.CHAT_CODEX_BIN; else process.env.CHAT_CODEX_BIN=saved; await rm(cwd,{recursive:true,force:true});});
  await writeFile(join(cwd,'exec'),[
    "const send=e=>console.log(JSON.stringify(e)); let input=''; process.stdin.on('data',c=>input+=c); process.stdin.on('end',()=>{",
    "if(input==='body')send({type:'item.completed',item:{type:'agent_message',text:'first'}});",
    "require('node:fs').writeFileSync('entered',String(process.pid)); setInterval(()=>{},1000);});"
  ].join('\n'));
  for (const input of ['empty','body']) {
    const signal=new AbortController();
    const timeout=setTimeout(()=>signal.abort(),2000);
    const result=assert.rejects(runCodex({cwd},input,{promptTimeoutMs:10000,signal:signal.signal}),{code:'CANCELLED'});
    const marker=join(cwd,'entered');
    let pid;
    for (let i=0;i<100&&!pid;i++) {pid=Number(await readFile(marker,'utf8').catch(()=>null));if(!pid)await wait(10);}
    await wait(50); signal.abort();
    await result; clearTimeout(timeout);
    assert.ok(pid);
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    await rm(marker);
  }
});

test('Codex first-body deadline ignores status, thoughts and whitespace and stops after body', async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os'); const {join}=await import('node:path');
  const cwd=await mkdtemp(join(tmpdir(),'chat-codex-first-text-'));
  const saved=process.env.CHAT_CODEX_BIN; process.env.CHAT_CODEX_BIN=process.execPath;
  t.after(async()=>{if(saved===undefined) delete process.env.CHAT_CODEX_BIN; else process.env.CHAT_CODEX_BIN=saved; await rm(cwd,{recursive:true,force:true});});
  // node exec ... runs our local script in place of the CLI, with the real subprocess transport.
  await writeFile(join(cwd,'exec'),[
    "const send=e=>console.log(JSON.stringify(e)); let input=''; process.stdin.on('data',c=>input+=c); process.stdin.on('end',()=>{",
    "send({type:'thread.started',thread_id:'fixture'}); for(const [type,text] of [['reasoning','thinking'],['command_execution','running'],['agent_message','   ']])send({type:'item.completed',item:{type,text}});",
    "if(input==='body')send({type:'item.completed',item:{type:'agent_message',text:'first'}});",
    "setTimeout(()=>send({type:'turn.completed'}),650);});"
  ].join('\n'));
  await assert.rejects(runCodex({cwd},'empty',{promptTimeoutMs:350}),{code:'TIMEOUT'});
  assert.equal((await runCodex({cwd},'body',{promptTimeoutMs:350})).answer,'first');
});

test('registration enforces the BaseAgent contract and does not offer unimplemented runtimes', async () => {
  assert.throws(() => createAgentRegistry([{id:'bad',name:'Bad'}]), /必须提供/);
  assert.throws(() => createAgentRegistry([{id:'bad',name:'Bad',run:async()=>null,listModels:42}]), /方法无效/);
  assert.throws(() => createAgentRegistry([{id:'test',name:'Test',run:async()=>null}],[{id:'test',name:'Duplicate'}]), /重复/);
  assert.throws(() => agentRegistry.get('claude'), /Claude.*尚未接入/);
  assert.equal(agentRegistry.get('dsh').features.resume,true);
  assert.deepEqual(agentRegistry.catalog().map(({id, available,liveModels})=>[id,available,liveModels]),
    [['codex',true,true],['dsh',true,true],['dsh-host',true,false],['chatgpt',true,false],['claude',false,false]]);
  const invalid = createAgentRegistry([{id:'bad',name:'Bad',run:async()=>({answer:42})}]);
  await assert.rejects(invalid.run({provider:'bad'},'prompt'), /sessionId 和 answer/);
});

test('one adapter dispatches different member sessions and owns models and diagnostics', async () => {
  const calls=[];
  const adapter = {
    id:'fixture',name:'Fixture CLI',
    async run(member,prompt,options) {
      calls.push([this.id,member.id,member.sessionId,prompt,options]);
      return {sessionId:member.sessionId || member.id + '-session',answer:'{}'};
    },
    cachedModels:()=>[{id:'cached',efforts:[]}],
    async listModels(){return [{id:this.id + '-live',efforts:['low']}];},
    async diagnose(member){return {command:this.name,version:member.model};}
  };
  const registry=createAgentRegistry([adapter]);
  assert.deepEqual(registry.catalog()[0].models,[{id:'cached',efforts:[]}]);
  assert.deepEqual(await registry.listModels('fixture'),[{id:'fixture-live',efforts:['low']}]);
  const member = {id:'开发',provider:'fixture',cwd:process.cwd(),sessionId:'first',model:'test-version',kind:'ai'};
  const second = {...member,id:'评审',sessionId:null};
  assert.equal((await registry.run(member,'one',{correction:true})).sessionId,'first');
  assert.equal((await registry.run(second,'two')).sessionId,'评审-session');
  assert.deepEqual(calls,[['fixture','开发','first','one',{correction:true}],['fixture','评审',null,'two',undefined]]);
  const store={get:()=>({members:[member]}),calls:()=>[]};
  const report=await runtimeReport(store,'群组',member.id,true,registry);
  assert.ok(report.checks.some(row=>row.name==='CLI 启动' && row.detail==='Fixture CLI\ntest-version'));
  assert.ok(report.checks.some(row=>row.name==='真实会话测试' && row.status==='未提供'));
});

test('CLI entry point only classifies an exact missing resumed session; counters are not occupancy',
  {skip:process.platform==='win32' && 'fixture uses POSIX executable'}, async t => {
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const dir=await mkdtemp(join(tmpdir(),'agent-probe-'));
  const saved=[process.env.CHAT_CODEX_BIN,process.env.CODEX_HOME];
  t.after(async()=>{for(const [i,k] of ['CHAT_CODEX_BIN','CODEX_HOME'].entries()) {
    if(saved[i]===undefined) delete process.env[k]; else process.env[k]=saved[i];
  } await rm(dir,{recursive:true,force:true});});
  process.env.CODEX_HOME=dir;
  process.env.CHAT_CODEX_BIN=join(dir,'dummy');
  const id='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await writeFile(process.env.CHAT_CODEX_BIN,`#!/usr/bin/env node
let q='';process.stdin.on('data',c=>q+=c);process.stdin.on('end',()=>{
 const emit=e=>console.log(JSON.stringify(e));
 if(q.startsWith('stderr:')) {process.stderr.write(q.slice(7));process.exitCode=1;return}
 if(q.includes('failure:')) {emit({type:'turn.failed',error:{message:q.slice(8)}});return}
 emit({type:'thread.started',thread_id:${JSON.stringify(id)}});emit({type:'item.completed',item:{type:'agent_message',text:'ok'}});
 emit({type:'turn.completed',usage:{input_tokens:20,cached_input_tokens:3,output_tokens:7}});
});`,{mode:0o700});
  const member={provider:'codex',cwd:dir,sessionId:id};
  const missing='no rollout found for thread id '+id;
  await assert.rejects(agentRegistry.run(member,'failure:'+missing),{code:'SESSION_NOT_FOUND'});
  const wrapped='Error: thread/resume: thread/resume failed: '+missing+' (code -32600)';
  await assert.rejects(agentRegistry.run(member,'stderr:'+wrapped),{code:'SESSION_NOT_FOUND'});
  await assert.rejects(agentRegistry.run(member,'stderr:'+wrapped.replace('eeeeeeeeeeee','ffffffffffff')),{code:'RUN_FAILED'});
  await assert.rejects(agentRegistry.run(member,'failure:'+missing+'?'),{code:'RUN_FAILED'});
  await assert.rejects(agentRegistry.run({...member,sessionId:null},'failure:'+missing),{code:'RUN_FAILED'});
  const ok=await agentRegistry.run({...member,sessionId:null},'success');
  assert.deepEqual(ok.usage,{input:20,cachedInput:3,output:7});assert.equal(ok.context,null);assert.equal(ok.sessionCreated,true);
  assert.equal((await agentRegistry.run(member,'success')).sessionCreated,false);
  const scope=agentRegistry.get('codex').sessions.scope(member);
  assert.match(scope,/^codex:[a-f0-9]{64}$/);
  const {mkdir}=await import('node:fs/promises');await mkdir(join(dir,'sessions'));
  await writeFile(join(dir,'sessions','rollout-test-'+id+'.jsonl'),JSON.stringify({timestamp:new Date().toISOString(),
    payload:{type:'token_count',info:{last_token_usage:{total_tokens:18},model_context_window:128000}}})+'\n');
  assert.deepEqual(await agentRegistry.getContext({...member,sessionScope:scope}),{used:18,capacity:128000});
  assert.equal(await agentRegistry.getContext({...member,sessionScope:'another-scope'}),null);
  assert.equal(await agentRegistry.getContext({...member,sessionScope:scope,sessionId:'../elsewhere'}),null);
  assert.equal(agentRegistry.capabilities('codex').cancel,true);assert.equal(agentRegistry.capabilities('dsh').cancel,true);assert.equal(agentRegistry.capabilities('claude').cancel,false);assert.equal(agentRegistry.capabilities('claude').images,false);
});

test('stateless adapters need no invented session and planned runtimes have no context',async()=>{
  const registry=createAgentRegistry([{id:'stateless',name:'One shot',run:async()=>({answer:'ok'})}]);
  assert.deepEqual(await registry.run({provider:'stateless'},'hello'),{answer:'ok',sessionId:null,sessionCreated:false});
  assert.equal(await agentRegistry.getContext({provider:'claude'}),null);
});
