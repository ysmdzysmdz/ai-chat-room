import {openRegistry, online} from '../dsh-plugin/registry.js';
import {readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {validatePair} from './dsh-host-plugin.js';
function pair(){
 const f=process.env.AI_ROOM_DSH_HOST_PAIR;
 if(!f||!isAbsolute(f))return null;
 try{return validatePair(JSON.parse(readFileSync(f,'utf8')))}catch{throw Error('无法读取 DSH Host 的本机配对配置')}
}
function registryRead(read, fallback) {
 const db=openRegistry();
 if(!db)return fallback;
 try{return read(db)}finally{db.close()}
}
export function availableHostPairs(roomId){
 const rows=registryRead(db=>db.prepare('SELECT bindingId,sessionId,cwd,title,port,pid FROM sessions WHERE roomId IS NULL ORDER BY rowid DESC')
   .all().filter(online).map(({bindingId,sessionId,cwd,title})=>({bindingId,sessionId,cwd,title})),[]);
 const p=pair();
 if(p?.roomId===roomId)rows.push({bindingId:p.bindingId,memberId:p.memberId,sessionId:p.sessionId,cwd:p.cwd});
 return rows;
}
export function bindHost(roomId,memberId,bindingId){
 const c=availableHostPairs(roomId).find(p=>p.bindingId===bindingId&&(!p.memberId||p.memberId===memberId));
 if(!c)throw Error('会话已添加、已撤销或不在线，请刷新待添加列表');
 return {bindingId:c.bindingId,sessionId:c.sessionId,cwd:c.cwd,...(!c.memberId && {registeredAs:memberId})};
}

// Reserve each pending session exactly once. Validation or workspace failures must not consume it.
export function withHostClaims(roomId,members,save){
 const claims=members.map(m=>m.hostBinding).filter(b=>b?.registeredAs);
 if(!claims.length)return save();
 const db=openRegistry();
 if(!db)throw Error('请重新登记 DSH 会话');
 try{
   db.exec('BEGIN IMMEDIATE');
   for(const b of claims){
     const row=db.prepare('SELECT pid,port FROM sessions WHERE bindingId=? AND sessionId=? AND cwd=? AND roomId IS NULL').get(b.bindingId,b.sessionId,b.cwd);
     if(!online(row))throw Error('该会话已添加或已离线，请刷新列表');
     db.prepare('UPDATE sessions SET roomId=?,memberId=? WHERE bindingId=?').run(roomId,b.registeredAs,b.bindingId);
   }
   const result=save();
   db.exec('COMMIT');
   return result;
 }finally{db.close()}
}
export function switchHost(roomId,member,target,save){
 const b=member.hostBinding;
 if(member.provider!=='dsh-host'||!b?.registeredAs||!['web','desktop'].includes(target))
   throw Error('该成员不支持切换 DSH 端');
 const db=openRegistry();
 if(!db)throw Error('找不到 DSH 登记记录');
 try{
   db.exec('BEGIN IMMEDIATE');
   const old=db.prepare('SELECT * FROM sessions WHERE bindingId=? AND roomId=? AND memberId=? AND sessionId=? AND cwd=?')
     .get(b.bindingId,roomId,b.registeredAs,b.sessionId,b.cwd);
   if(!old)throw Error('原绑定已失效，请检查 DSH 登记记录');
   const [home,url]=JSON.parse(old.host);
   const profile=url.match(/\/profiles\/(web|desktop)\//)?.[1];
   if(!profile)throw Error('无法识别原 DSH 配置');
   if(profile===target)throw Error('已绑定此端，请启动对应的 DSH 服务');
   const nextHost=JSON.stringify([home,url.replace('/profiles/'+profile+'/', '/profiles/'+target+'/')]);
   const next=db.prepare('SELECT * FROM sessions WHERE host=? AND sessionId=? AND cwd=? AND roomId IS NULL')
     .get(nextHost,b.sessionId,b.cwd);
   if(!online(next))throw Error('请在目标端打开同一会话并输入 /ai-chat-room，确认它在线且尚未加入其他群。');
   const move=db.prepare('UPDATE sessions SET roomId=?,memberId=? WHERE bindingId=?');
   move.run(null,null,b.bindingId);
   move.run(roomId,member.id,next.bindingId);
   member.hostBinding={...b,bindingId:next.bindingId,registeredAs:member.id};
   if(member.sessionId)member.sessionScope=next.bindingId;
   const result=save();
   db.exec('COMMIT');
   return result;
 }finally{db.close()}
}
export const dshHostAgent={id:'dsh-host',name:'DSH 原会话（Host）',features:{resume:true},
 sessions:{normalize:id=>typeof id==='string'&&id?id:null,scope:m=>m.hostBinding?.bindingId||'unbound'},
 async run(m,prompt,options={}){
  const b=m.hostBinding;
  const c=b?.registeredAs ? registryRead(db=>db.prepare('SELECT * FROM sessions WHERE bindingId=?').get(b.bindingId),null) : pair();
  if(b?.registeredAs && !online(c))throw Error('DSH 原会话已离线或已撤销，请启动原端，或在成员资料中切换到已登记同一会话的另一端。');
  if(!c||!b||!options.roomId||options.roomId!==c.roomId||(b.registeredAs||m.id)!==c.memberId||b.bindingId!==c.bindingId||b.sessionId!==c.sessionId||b.cwd!==c.cwd||m.sessionId&&m.sessionId!==c.sessionId)throw Error('原会话配对已失效；未启动替代会话');
  const raw=createHash('sha256').update(JSON.stringify([c.bindingId,c.sessionId,c.roomId,c.memberId,options.turnKey])).digest('hex').slice(0,32);
  const requestId=[raw.slice(0,8),raw.slice(8,12),'4'+raw.slice(13,16),'a'+raw.slice(17,20),raw.slice(20)].join('-');
  let r;try{r=await fetch('http://127.0.0.1:'+c.port+'/room-turn',{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:'Bearer '+c.token},signal:AbortSignal.timeout(185000),body:JSON.stringify({requestId,bindingId:b.bindingId,roomId:c.roomId,memberId:c.memberId,prompt})})}catch{throw Error('无法确认 DSH Host 是否收到本次消息，请到原会话检查；不会自动重发')}
  if(!r.ok)throw Error('DSH Host 未完成本次请求；请检查原会话是否忙碌、等待审批或已处理过该消息');
  const v=await r.json();if(v.status!=='completed'||v.requestId!==requestId||typeof v.text!=='string'||!v.text.trim())throw Error('DSH Host 没有返回可关联的最终回答');
  return {sessionId:c.sessionId,sessionCreated:false,answer:v.text};
 }};
