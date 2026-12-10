import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {isMap, isSeq, parseDocument} from 'yaml';

import {goURL, keyRef, endpoint, commitWithKey} from './provider-catalog.js';

function field(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(label+'格式无效');
  return value;
}

export function providerConfig(input) {
  const preset=input?.mode==='preset';
  const id=field(preset?'opencode-go':input?.id,/^[a-z][a-z0-9-]{0,62}$/, '提供方 ID');
  if (Object.hasOwn(Object.prototype,id) || id==='prototype') throw new Error('提供方 ID 被保留');
  if(input.mode==='custom' && id==='opencode-go') throw new Error('opencode-go 请使用第三方模型提供商入口');
  const url=endpoint(input.baseURL || (preset?goURL:''));
  const apiKeyEnv=input.mode ? (preset && url===goURL && !input.apiKey ? 'OPENCODE_API_KEY' : keyRef(id,url))
    : field(input.apiKeyEnv,/^[A-Z_][A-Z0-9_]{0,127}$/, '密钥环境变量名');
  const api=preset?'openai-completions':input.api;
  if (!['openai-completions','anthropic-messages','openai-responses','google-generative-ai'].includes(api)) throw new Error('不支持的 API 协议');
  if (!Array.isArray(input.models) || !input.models.length || input.models.length>100) throw new Error('请填写 1 至 100 个模型 ID');
  const models=[...new Set(input.models.map(value=>field(value,/^[^\s\x00-\x1f]{1,200}$/u,'模型 ID')))].map(id=>({id}));
  if (input.modelInputs !== undefined) {
    if (!input.modelInputs || typeof input.modelInputs !== 'object' || Array.isArray(input.modelInputs))
      throw new Error('模型输入配置无效');
    for (const [id,value] of Object.entries(input.modelInputs)) {
      const model=models.find(m=>m.id===id);
      if (!model || !['auto','text','image'].includes(value)) throw new Error('模型输入配置无效');
      model.input = value === 'auto' ? [] : value === 'image' ? ['text','image'] : ['text'];
    }
  }
  const config={api,apiKeyEnv,baseURL:url,models};
  if(input.mode==='custom' && !input.apiKey) delete config.apiKeyEnv;
  if(input.displayName) config.displayName=field(input.displayName,/^[^\x00-\x1f]{1,100}$/u,'显示名称');
  if(preset && input.retry) config.retryPolicy={mode:field(input.retry,/^(normal|always)$/,'重试策略')};
  return {id,config,preset,key:input.mode ? input.apiKey : undefined};
}

export function saveProvider(home, {id,config,preset,key}) {
  const dir=join(home,'profiles','acp');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'cordis.patch.yml');
  const lock=file+'.chat-room.lock';
  const temp=file+'.'+randomUUID();
  try { writeFileSync(lock,'',{flag:'wx'}); }
  catch(error) { if(error.code==='EEXIST') throw new Error('注册配置正在写入，请稍后重试'); throw error; }
  try {
    let source;
    try { source=readFileSync(file,'utf8'); } catch(error) { if(error.code!=='ENOENT') throw error; }
    const doc=parseDocument(source ?? '[]');
    if(doc.errors.length || !isSeq(doc.contents)) throw new Error('ACP 补丁文件格式异常，请检查现有配置');
    doc.contents.flow=false;
    const entries=doc.contents.items.filter(item=>isMap(item) && item.get('id')==='llm-pi-ai');
    const path=['config','providers',id];
    const owner=entries.filter(item=>item.hasIn(path)).at(-1);
    if(owner && !preset) throw new Error('此提供方 ID 已存在');
    const entry=owner || entries.at(-1);
    const previous=owner?.getIn(path)?.toJSON();
    if(preset && !key && previous?.apiKeyEnv && endpoint(previous.baseURL || goURL)===config.baseURL)
      config.apiKeyEnv=previous.apiKeyEnv;
    if(preset && !key && config.baseURL!==goURL && previous?.baseURL!==config.baseURL)
      throw new Error('使用自定义 API 地址时请填写该地址的密钥');
    if(previous && endpoint(previous.baseURL || goURL)===config.baseURL)
      config={...previous,...config,models:config.models.map(model=>({...previous.models?.find(m=>m.id===model.id),...model}))};
    if(entry) entry.setIn(['config','providers',id],doc.createNode(config));
    else doc.contents.add(doc.createNode({id:'llm-pi-ai',config:{providers:{[id]:config}}}));
    writeFileSync(temp,String(doc),{flag:'wx',mode:source===undefined?0o600:statSync(file).mode & 0o777});
    commitWithKey(home,config.apiKeyEnv,key,()=>renameSync(temp,file));
  } finally { rmSync(temp,{force:true}); rmSync(lock,{force:true}); }
}
