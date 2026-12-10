import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAgentRegistry} from '../server/agents.js';
import {Rooms} from '../server/rooms.js';

const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII=';

test('mixed adapters keep their member sessions, native image ability and deletion scopes separate', async t => {
  const runs = [], removed = [];
  const adapter = (id, images) => ({
    id,name:id,features:{resume:true,images,permissions:true},
    sessions:{
      scope:()=>id+'-fixture',
      normalize:value=>typeof value === 'string' && /^native\.[0-9]+$/.test(value) ? value : null,
      async remove(value) { removed.push([id,value]); }
    },
    async run(member,prompt,options) {
      runs.push({id,member:member.id,session:member.sessionId,prompt,images:options?.images?.length ?? 0});
      return {sessionId:member.sessionId || 'native.7',sessionCreated:!member.sessionId,
        answer:JSON.stringify({text:id+' replied',wake_who:null}),context:{used:10,capacity:100}};
    }
  });
  const registry=createAgentRegistry([adapter('vision',true),adapter('reader',false)]);
  const folder=mkdtempSync(join(tmpdir(),'mixed-links-'));
  const roomStore=new Rooms(join(folder,'rooms.sqlite'),undefined,0,undefined,registry);
  t.after(()=>{roomStore.db.close(); rmSync(folder,{recursive:true,force:true});});
  const room=roomStore.create({name:'混合群',cwd:process.cwd(),
    members:[{name:'看图',provider:'vision'},{name:'读文',provider:'reader'}]});
  async function send(id,text,wake_who,attachments) {
    roomStore.post(id,{text,wake_who,attachments});
    await roomStore.jobs.get(id);
    return roomStore.get(id);
  }
  const first=await send(room.id,'请分别看看','@all',[{name:'示例.png',data:picture}]);
  assert.equal(first.status,'idle');
  assert.deepEqual(runs.slice(0,2).map(r=>[r.id,r.session,r.images]),[['vision',null,0],['reader',null,0]]);
  for (const {prompt} of runs.slice(0,2)) {
    assert.match(prompt,/示例\.png/);
    assert.doesNotMatch(prompt,/imageNumber|imageNotAttached/);
  }
  await send(room.id,'只问读文','读文');
  assert.deepEqual(runs.map(r=>[r.id,r.member,r.session]),[
    ['vision','看图',null],['reader','读文',null],['reader','读文','native.7']
  ]);

  // The same native ID under a different adapter must not collide. A second
  // room referencing the ID under the same adapter must still protect it.
  const peer=roomStore.create({name:'其他群',cwd:process.cwd(),members:[{name:'复核',provider:'reader'}]});
  await send(peer.id,'检查','复核');
  await roomStore.deleteRoom(room.id,{deleteAgentSessions:true});
  assert.deepEqual(removed,[['vision','native.7']]);
  assert.equal(roomStore.get(peer.id).members.find(m=>m.id==='复核').sessionId,'native.7');
});

test('cleanup never reuses a recorded native ID in a different storage scope', async t => {
  let scope = 'initial-profile';
  const removed=[];
  const adapter={
    id:'fixture',name:'Fixture',features:{resume:true,permissions:true},
    sessions:{
      scope:()=>scope,normalize:value=>value === 'known' ? value : null,
      async remove(value){removed.push([scope,value]);}
    },
    async run(){return {sessionId:'known',sessionCreated:true,answer:'{"text":"done","wake_who":null}'};}
  };
  const registry=createAgentRegistry([adapter]);
  const store=new Rooms(':memory:',undefined,0,undefined,registry);
  t.after(()=>store.db.close());
  const room=store.create({name:'归属范围',cwd:process.cwd(),members:[{name:'成员',provider:'fixture'}]});
  store.post(room.id,{text:'开始',wake_who:'成员'});
  await store.jobs.get(room.id);
  scope='different-profile';
  await store.deleteRoom(room.id,{deleteAgentSessions:true});
  assert.deepEqual(removed,[]);
});
