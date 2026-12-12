import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../dsh-plugin/index.js';
import { availableHostPairs, bindHost, withHostClaims, dshHostAgent } from '../server/dsh-host-client.js';

async function start() {
  let handler;
  const disposers = [], policies = new Set();
  await apply({
    commands:{register(def) {
      assert.equal(def.name,'ai-chat-room');
      assert.equal(def.input?.hint,'[off]', 'DSH requires input metadata to intercept commands with arguments');
      handler = def.handler;
      return () => {handler = null};
    }},
    on(event,fn) { if(event==='dispose') disposers.unshift(fn); },
    remoteAccess:{registerPolicy(kind) {
      assert.ok(!policies.has(kind));
      policies.add(kind);
      return () => policies.delete(kind);
    }},
    connection:{createPeer:()=>({dispose(){}})},
    get:()=>({get:session=>({title:'title-'+session.id})})
  });
  return {
    async send(id, rawInput='') {
      const result=await handler({agent:{id,session:{id,header:{cwd:homedir()}}},rawInput});
      assert.equal(result.kind,'success',result.text);
      return result.text;
    },
    async close() {
      for(const fn of disposers.splice(0)) await fn();
      assert.equal(policies.size,0);
    }
  };
}

test('multiple pending sessions, atomic claim, restart and revocation',async t=>{
  const root=mkdtempSync(join(tmpdir(),'dsh-pending-'));
  const env = {...process.env};
  Object.assign(process.env,{HOME:root,USERPROFILE:root,AI_ROOM_DSH_HOST_PAIR:''});
  let host;
  t.after(async()=>{await host?.close();for(const key of ['HOME','USERPROFILE','AI_ROOM_DSH_HOST_PAIR']) {if(env[key]===undefined) delete process.env[key];else process.env[key]=env[key]} rmSync(root,{recursive:true,force:true})});
  assert.equal(homedir(),root);
  host=await start();
  const list=()=>availableHostPairs('room');
  await Promise.all([host.send('a'),host.send('b'),host.send('a')]);
  const rows=list();
  assert.equal(rows.length,2);
  const a=rows.find(p=>p.sessionId==='a');
  assert.equal(a.title,'title-a');
  assert.ok(!('token' in a || 'port' in a));
  const member={id:'test',hostBinding:bindHost('room','test',a.bindingId)};
  const claim=fn=>withHostClaims('room',[member],fn);
  assert.throws(()=>claim(()=>{throw Error('failed to save')}),/failed to save/);
  assert.equal(list().length,2);
  claim(()=>{});
  assert.throws(()=>claim(()=>{}),/已添加/);
  assert.deepEqual(list().map(p=>p.sessionId),['b']);
  assert.match(await host.send('a'),/room/);
  await host.close();
  assert.deepEqual(list(),[]);
  host=await start();
  assert.equal(list()[0].bindingId,rows.find(p=>p.sessionId==='b').bindingId);
  assert.match(await host.send('a'),/room/);
  await host.send('a','off');
  await host.send('b','off');
  assert.deepEqual(list(),[]);
  await assert.rejects(dshHostAgent.run(member,'message',{roomId:'room'}),/已撤销/);
  await host.send('a');
  assert.notEqual(list()[0].bindingId,a.bindingId);
});
