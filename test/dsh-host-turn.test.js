import test from 'node:test';
import assert from 'node:assert/strict';
import {observeRoomTurn} from '../server/dsh-host-turn.js';
function scenario({foreign=false,end='completed'}={}){
  const apply=observeRoomTurn('s','our-request',10);let seq=10;
  const send=(type,data,id='s')=>apply({id},{seq:seq++,type,data});
  assert.equal(apply({id:'s'},{seq:4,type:'user/message',data:{source:{kind:'user',rpcId:'our-request'}}}),undefined);
  send('turn/start',{turn:4});
  send('user/message',{source:{kind:'user',rpcId:'other'}},'other-session');
  send('user/message',{source:{kind:'user',rpcId:'our-request'}});
  if(foreign)send('user/message',{source:{kind:'user',rpcId:'direct'}});
  send('assistant/message',{turn:4,message:{content:[{type:'thinking',thinking:'private'},{type:'tool-call',arguments:'private'}]}});
  send('assistant/message',{turn:4,message:{content:[{type:'text',text:'new response'}]}});
  const result=send('turn/end',{turn:4,reason:{kind:end}});
  assert.equal(send('turn/end',{turn:4,reason:{kind:end}}),undefined);
  return result;
}
test('only the completed fresh answer is published once',()=>assert.deepEqual(scenario(),{status:'completed',text:'new response'}));
test('a second direct input invalidates the reply',()=>assert.deepEqual(scenario({foreign:true}),{status:'conflict'}));
test('a failed or aborted turn returns no generated text',()=>assert.deepEqual(scenario({end:'aborted'}),{status:'failed'}));