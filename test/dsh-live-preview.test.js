import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDshAgent} from '../server/dsh.js';
import {saveProvider} from '../server/dsh-providers.js';

// Run against an installed DSH with a local, gated model stream.
test('installed DSH previews body before the model finishes', {skip:!process.env.CHAT_TEST_DSH_ENTRY}, async t=>{
  const home=await mkdtemp(join(tmpdir(),'chat-real-dsh-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5}));
  let release, previewBeforeEnd=false;
  const server=createServer(async (req,res)=>{
    for await (const part of req) { /* Drain the local model request. */ }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const emit=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({
      id:'chatcmpl-preview',object:'chat.completion.chunk',created:1,model:'test',
      choices:[{index:0,delta,finish_reason}]
    })+'\n\n');
    emit({role:'assistant',content:'{"text":"first'});
    await new Promise(resolve=>{
      const timeout=setTimeout(resolve,5000);
      release=()=>{clearTimeout(timeout);previewBeforeEnd=true;resolve();};
    });
    release=null;
    emit({content:' second","wake_who":null}'});
    emit({},'stop');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const adapter=createDshAgent(()=>({command:process.execPath,args:[process.env.CHAT_TEST_DSH_ENTRY],
    home,env:{...process.env,DSH_HOME:home,CHAT_PREVIEW_TEST_KEY:'local-test'}}));
  await adapter.listModels();
  saveProvider(home,{id:'local-preview',config:{api:'openai-completions',
    apiKeyEnv:'CHAT_PREVIEW_TEST_KEY',baseURL:'http://127.0.0.1:'+server.address().port+'/v1',models:[{id:'test'}]}});
  const result=await adapter.run({cwd:home,permission:'danger-full-access',model:'["local-preview","test"]'},
    'Return the group reply.',{onPreview:text=>{if (text==='first') release?.();}});
  assert.equal(previewBeforeEnd,true);
  assert.deepEqual(JSON.parse(result.answer),{text:'first second',wake_who:null});
});
