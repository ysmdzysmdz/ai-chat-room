import {createHash,randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {parseDocument} from 'yaml';

export const goURL='https://opencode.ai/inference/go/openai/v1';
const goCatalog='https://opencode.ai/inference/go/v1/models';
export function endpoint(value) {
  let url;
  try { url=new URL(value); } catch { throw new Error('API 地址无效'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('请填写不含凭据、参数或片段的 HTTP(S) API 地址');
  return url.href.replace(/\/+$/,'');
}
export function keyRef(id,url) {
  return 'CHAT_ROOM_PROVIDER_'+createHash('sha256').update(id+'\n'+endpoint(url)).digest('hex').slice(0,32).toUpperCase();
}
function documentAt(file, fallback) {
  let text;
  try { text=readFileSync(file,'utf8'); } catch(e) { if(e.code!=='ENOENT') throw e; }
  const doc=parseDocument(text ?? fallback);
  if(doc.errors.length) throw new Error('DSH 配置格式无效，请检查本地文件');
  return doc;
}
export function goSettings(home) {
  const doc=documentAt(join(home,'profiles','acp','cordis.patch.yml'),'[]');
  const nodes=doc.contents?.items ?? [];
  const entry=nodes.filter(n=>n?.get?.('id')==='llm-pi-ai').map(n=>n.getIn(['config','providers','opencode-go'])).filter(Boolean).at(-1)?.toJSON() ?? {};
  const baseURL=entry.baseURL || goURL;
  const ref=entry.apiKeyEnv || 'OPENCODE_API_KEY';
  const credentials=documentAt(join(home,'.credentials.yaml'),'version: 1');
  const models=entry.models ?? [];
  const modelInputs=Object.fromEntries(models.filter(m=>Array.isArray(m.input) && m.input.length)
    .map(m=>[m.id,m.input.includes('image') ? 'image' : 'text']));
  return {baseURL,models:models.map(m=>m.id),modelInputs,retry:entry.retryPolicy?.mode || 'normal',
    hasKey:Boolean(credentials.getIn(['refs',ref]) || process.env[ref])};
}

// Hold the native DSH credential lock until the ACP patch commits.
export function commitWithKey(home,ref,key,commit) {
  if(!key) return commit();
  if(typeof key!=='string' || key.length>8192 || /[\s\x00-\x1f]/u.test(key)) throw new Error('API 密钥格式无效');
  const file=join(home,'.credentials.yaml'), lock=file+'.lock', tmp=file+'.'+randomUUID();
  writeFileSync(lock,process.pid+'\n',{flag:'wx',mode:0o600});
  try {
    const doc=documentAt(file,'version: 1\nrefs: {}');
    if(doc.get('version')!==1) throw new Error('不支持当前凭据文件格式');
    const old=doc.getIn(['refs',ref]);
    doc.setIn(['refs',ref],key);
    const persist=()=>{writeFileSync(tmp,String(doc),{flag:'wx',mode:0o600});renameSync(tmp,file);};
    persist();
    try {return commit();} catch(error) {
      if(old===undefined) doc.deleteIn(['refs',ref]); else doc.setIn(['refs',ref],old);
      persist(); throw error;
    }
  } finally {rmSync(tmp,{force:true});rmSync(lock,{force:true});}
}

export async function discoverModels({mode,baseURL,api,apiKey}) {
  const base=endpoint(baseURL || (mode==='preset'?goURL:''));
  const official=mode==='preset' && base===goURL;
  const headers={};
  if(!official && apiKey) {
    if(api==='anthropic-messages') headers['x-api-key']=apiKey;
    else if(api==='google-generative-ai') headers['x-goog-api-key']=apiKey;
    else headers.Authorization='Bearer '+apiKey;
  }
  if(api==='anthropic-messages') headers['anthropic-version']='2023-06-01';
  const res=await fetch(official?goCatalog:base+'/models',{headers,redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!res.ok) throw new Error('读取模型目录失败（HTTP '+res.status+'），也可以手动添加模型');
  const body=await res.json();
  const rows=official ? body.data?.filter(m=>m.type==='chat' && m.api?.['chat-completions']) : body.data ?? body.models;
  if(!Array.isArray(rows)) throw new Error('此接口未返回模型列表，请手动添加');
  return [...new Set(rows.map(m=>m.id || m.name?.replace(/^models\//,'')).filter(id=>typeof id==='string' && id.length<=200))];
}
