import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
export function privateViewKey(raw){
 if(typeof raw!=='string'||!/^[a-f0-9]{64}$/.test(raw))return null;
 const key=Buffer.from(raw,'hex');return {key,id:createHash('sha256').update(key).digest('hex')};
}
export function sealPrivate(view,text){
 const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',view.key,iv);
 const body=Buffer.concat([c.update(text,'utf8'),c.final()]);
 return [iv,body,c.getAuthTag()].map(b=>b.toString('base64')).join('.');
}
export function openPrivate(view,row){
 if(!view || view.id!==row.privateOwner)throw Error('请用发送私聊的浏览器查看');
 const [iv,body,tag]=row.privateCipher.split('.').map(b=>Buffer.from(b,'base64'));
 const d=createDecipheriv('aes-256-gcm',view.key,iv);d.setAuthTag(tag);
 return Buffer.concat([d.update(body),d.final()]).toString('utf8');
}
