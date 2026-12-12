import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {mkdir,writeFile,unlink} from 'node:fs/promises';
import path from 'node:path';
import {createHostDispatch} from './dsh-host-dispatch.js';
const digest=s=>createHash('sha256').update(s).digest();
export async function listen(ctx,cfg,root,lookup){
  const dispatch=createHostDispatch(ctx,cfg.sessionId,cfg.bindingId,cfg.cwd);
  const journal=path.join(root,'dsh-host-admissions',digest(cfg.bindingId).toString('hex'));
  await mkdir(journal,{recursive:true,mode:0o700});
  const token=digest('Bearer '+cfg.token);const sockets=new Set();
  const server=createServer({maxHeaderSize:8192},async(req,res)=>{
    const reply=(code,body)=>{if(!res.destroyed){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body))}};
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:'+server.address().port||req.headers.origin||req.headers['sec-fetch-site']||!timingSafeEqual(token,digest(req.headers.authorization||'')))return reply(403,{error:'denied'});
    if(req.url!=='/room-turn'||req.method!=='POST'||req.headers['content-type']!=='application/json')return reply(404,{error:'unavailable'});
    try{
      let n=0;const chunks=[];
      for await(const c of req){n+=c.length;if(n>550000)return reply(413,{error:'too-large'});chunks.push(c)}
      const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const scope=lookup();
      if(!scope?.roomId||v.roomId!==scope.roomId||v.memberId!==scope.memberId||v.bindingId!==cfg.bindingId)return reply(403,{error:'scope'});
      if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v.requestId)||typeof v.prompt!=='string'||!v.prompt.trim()||Buffer.byteLength(v.prompt)>524288)return reply(400,{error:'invalid'});
      try{await writeFile(path.join(journal,v.requestId.toLowerCase()),'',{flag:'wx',mode:0o600})}catch(e){if(e.code==='EEXIST')return reply(409,{error:'duplicate-or-indeterminate'});throw e}
      let text;
      try {text=await dispatch.submit(v.requestId,v.prompt)}catch(e){
        if(e.code==='HOST_BUSY_BEFORE_ADMISSION'){
          await unlink(path.join(journal,v.requestId.toLowerCase()));
          return reply(409,{error:'busy-before-admission'});
        }
        throw e;
      }
      return reply(200,{requestId:v.requestId,status:'completed',text});
    }catch{return reply(409,{error:'not-completed-check-host'})}
  });
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s))});
  server.headersTimeout=10000;server.requestTimeout=20000;
  try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(cfg.port,'127.0.0.1',ok)})}catch(e){await dispatch.close();throw e}
  return {port:server.address().port,async close(){server.close();for(const s of sockets)s.destroy();await dispatch.close()}};
}
