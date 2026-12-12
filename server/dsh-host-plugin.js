import {listen} from '../dsh-plugin/bridge.js';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
export const name='ai-chat-room-dsh-host';
export const inject=['sessionController','remoteAccess','connection','typertGateway'];
export function validatePair(cfg){
  if(!cfg||typeof cfg.cwd!=="string"||!path.isAbsolute(cfg.cwd)||!Number.isInteger(cfg.port)||cfg.port<1024||cfg.port>65535||!['roomId','memberId','sessionId','bindingId'].every(k=>typeof cfg[k]==='string' && cfg[k].trim() && cfg[k].length<=128)
    || !/^[a-f0-9]{64}$/i.test(cfg.token??''))throw Error('Invalid local Host pairing');
  return cfg;
}
// Only the path, never a token, is supplied in the environment. A pairing grants
// a specific room/member one prechosen Host session; HTTP cannot choose a target.
export async function apply(ctx){
  const file=process.env.AI_ROOM_DSH_HOST_PAIR;
  if(!file||!path.isAbsolute(file))throw Error('Local Host pairing file required');
  const cfg=validatePair(JSON.parse(await readFile(file,'utf8')));
  const bridge=await listen(ctx,cfg,path.dirname(file),()=>cfg);
  ctx.on('dispose',()=>bridge.close());
}
