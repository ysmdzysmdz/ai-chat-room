import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

if (process.argv.includes('--version')) {
  console.log('fixture dsh');
  process.exit(0);
}
if (process.argv.slice(2,4).join(' ') !== '--profile acp') process.exit(2);
const home=process.env.DSH_HOME;
let active, waiting;
const choices=['fast','pro'].map(name=>({value:JSON.stringify(['fixture',name]),name}));
const patchIndex=process.argv.indexOf('--patch');
const startup=patchIndex<0 ? undefined : JSON.parse(readFileSync(process.argv[patchIndex+1],'utf8')).find(p=>p.id==='acp')?.config;
const defaultModel=choices.find(c=>c.name===startup?.model)?.value ?? choices[0].value;
const configOptions=model=>[{id:'model',type:'select',currentValue:model,options:[{name:'Fixture',options:choices}]}];
const send=message => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
for await (const line of createInterface({input:process.stdin})) {
  const {method,id,params,result}=JSON.parse(line);
  const reply=result=>send({id,result});
  const error=(code,message)=>send({id,error:{code,message}});
  const update=(sessionId,update)=>send({method:'session/update',params:{sessionId,update}});
  switch (method) {
    case 'initialize':
      reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:defaultModel===choices[1].value},sessionCapabilities:{close:{},resume:{}}}});
      break;
    case 'session/new':
      active=randomUUID();
      writeFileSync(join(home,active),JSON.stringify({cwd:params.cwd,round:0,model:defaultModel}));
      reply({sessionId:active,configOptions:configOptions(defaultModel)});
      break;
    case 'session/resume': {
      const path=join(home,params.sessionId);
      if (!existsSync(path)) {
        error(-32602,'Invalid params: session is not resumable: '+params.sessionId);
      } else if (JSON.parse(readFileSync(path,'utf8')).cwd!==params.cwd) {
        error(-32602,'Invalid params: session cwd does not match');
      } else {
        active=params.sessionId;
        reply({configOptions:configOptions(JSON.parse(readFileSync(path,'utf8')).model)});
      }
      break;
    }
    case 'session/set_config_option': {
      if (params.configId!=='model' || !choices.some(choice=>choice.value===params.value) || params.sessionId!==active) process.exit(6);
      const path=join(home,active);
      const state=JSON.parse(readFileSync(path,'utf8'));
      state.model=params.value;
      writeFileSync(path,JSON.stringify(state));
      reply({configOptions:configOptions(state.model)});
      break;
    }
    case 'session/cancel':
      writeFileSync(join(home,'cancelled'),params.sessionId);
      break;
    case 'session/prompt':
      if (params.sessionId!==active || params.prompt[0]?.type!=='text') process.exit(3);
      if (params.prompt[0].text.startsWith('fixture-interrupt')) {
        if (params.prompt[0].text.endsWith('-body')) update(active,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'body'}});
        writeFileSync(join(home,'entered'),active);
        // Keep the process alive after stdin closes: cancellation should enforce the grace period.
        setInterval(()=>{},1000);
        break;
      }
      if (params.prompt[0].text.startsWith('fixture-timeout')) {
        update(active,{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'thinking'}});
        update(active,{sessionUpdate:'tool_call',title:'working'});
        update(active,{sessionUpdate:'usage_update',used:2,size:100});
        update(active,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'   '}});
        if (!params.prompt[0].text.endsWith('-body')) break;
        update(active,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'first'}});
        await new Promise(resolve=>setTimeout(resolve,220));
        reply({stopReason:'end_turn'}); break;
      }
      waiting={id,content:params.prompt[0].text,images:params.prompt.slice(1)};
      if (waiting.images.length && (defaultModel!==choices[1].value || JSON.parse(readFileSync(join(home,active),'utf8')).model!==defaultModel)) process.exit(7);
      send({id:'permission',method:'session/request_permission',params:{sessionId:active,options:[
        {kind:'allow_once',optionId:'yes'}, {kind:'reject_once',optionId:'no'}
      ]}});
      break;
    case 'session/close':
      if (params.sessionId!==active) process.exit(4);
      active=null;
      reply({});
      break;
    default: {
      if (id!=='permission' || !waiting || result?.outcome?.optionId!=='no') process.exit(5);
      const path=join(home,active);
      const state=JSON.parse(readFileSync(path,'utf8'));
      state.round++;
      state.lastPrompt=waiting.content;
      state.images=waiting.images;
      writeFileSync(path,JSON.stringify(state));
      const chunk=(session,messageId,text)=>update(session,{sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text}});
      chunk('some-other-session','wrong','其他会话');
      update(active,{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'不应显示'}});
      chunk(active,'interim','{"text":"临时正文"}');
      const answer='\x60\x60\x60json\n'+JSON.stringify({text:'第 '+state.round+' 轮',wake_who:null})+'\n\x60\x60\x60';
      const split=answer.indexOf('第')+1;
      chunk(active,'final',answer.slice(0,split));
      chunk(active,'final',answer.slice(split));
      update(active,{sessionUpdate:'usage_update',used:state.round*2,size:100});
      send({id:waiting.id,result:{stopReason:'end_turn'}});
      waiting=null;
    }
  }
}
