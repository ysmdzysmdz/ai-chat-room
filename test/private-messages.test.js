import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,expect} from '@playwright/test';
import {privateDraft,privatePrefix} from '../shared/mentions.js';
test('private recipient parsing preserves references and rejects invalid destinations',()=>{
 const members=['A','B'].map(id=>({id,kind:'ai'}));
 for(const text of ['/私聊','/私聊 正文','/私聊 @none x','/私聊 @A @B x','/私聊 @全体成员 x'])assert.throws(()=>privateDraft(text,members));
 assert.deepEqual(privateDraft('/私聊 @A 查 @B 的记录',members),{id:'A',text:'查 @B 的记录'});assert.equal(privateDraft('/私聊室',members),null);
});
test('private browser input is neither public history, relay, audit nor raw database text',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'room-private-')),base=new URL('../server/main.js',import.meta.url).href;
 const runner=spawn(process.execPath,['--input-type=module','-e',`import {start} from ${JSON.stringify(base)};import {appendFileSync} from 'node:fs';start(async(m,p)=>{appendFileSync('captured',JSON.stringify([m.id,m.sessionId,p])+'\\n');return {sessionId:(p.startsWith(${JSON.stringify(privatePrefix)})?'private-':'public-')+m.id,answer:p.startsWith(${JSON.stringify(privatePrefix)})?'reply-hidden @B':'public-answer'}})`],{cwd:dir,env:{...process.env,PORT:'0',CHAT_ROOM_DATA:dir},windowsHide:true,stdio:['ignore','pipe','pipe']});
 let browser; t.after(async()=>{await browser?.close();if(runner.exitCode===null){const end=once(runner,'exit');runner.kill();await end}await rm(dir,{recursive:true,force:true,maxRetries:3})});
 const [log]=await once(runner.stdout,'data');const url=String(log).match(/http:\/\/127\.0\.0\.1:\d+/)[0],room='/api/rooms/by-name/pv';
 const api=async(p,method='GET',body,headers={})=>{const r=await fetch(url+p,{method,headers:{'Content-Type':'application/json',...headers},body:body&&JSON.stringify(body)});return [r.status,await r.json()]};
 await api('/api/rooms','POST',{name:'pv',cwd:dir,members:[{name:'A'},{name:'B'}]});
 await api(room+'/messages','POST',{text:'@A establish-public'});for(let i=0;i<120;i++){if((await api(room))[1].status==='idle')break;await new Promise(r=>setTimeout(r,75))}
 browser=await chromium.launch({channel:process.env.CHAT_BROWSER||(process.platform==='win32'?'msedge':'chromium')});const page=await browser.newPage();
 await page.addInitScript(()=>localStorage.setItem('room','pv'));await page.goto(url);const editor=page.locator('.cm-content');await editor.click();
 const cmd=page.getByRole('listbox',{name:'命令候选'});const msgCount=(await api(room))[1].messages.length;
 for(const method of ['Tab','Enter','mouse']){
   await editor.fill(method==='Enter'?'/私':'/');await expect(cmd).toBeVisible();
   if(method==='mouse')await cmd.getByRole('option',{name:'/私聊'}).click();else await editor.press(method);
   await expect(editor).toHaveText('/私聊 ');await expect(editor).toBeFocused();await expect(cmd).toBeHidden();
   await page.keyboard.insertText('@');await expect(page.getByRole('listbox',{name:'点名候选'})).toBeVisible();
 }
 assert.equal((await api(room))[1].messages.length,msgCount);
 await editor.fill('/');await expect(cmd).toBeVisible();await editor.press('Escape');await expect(cmd).toBeHidden();await editor.fill('/other');await expect(cmd).toBeHidden();await editor.fill('/私聊 @');
 const choices=page.getByRole('listbox');await expect(choices).toBeVisible();await expect(choices.getByRole('option')).toHaveCount(2);await choices.getByRole('option',{name:'@A',exact:true}).click();await page.keyboard.insertText('dm-secret-107');await page.getByRole('button',{name:'发送',exact:true}).click();await expect(page.getByText('reply-hidden @B',{exact:true})).toBeVisible({timeout:14000});
 const hidden=v=>assert.doesNotMatch(JSON.stringify(v),/dm-secret-107|reply-hidden|privateCipher|privateOwner|privateIdentity/);
 hidden((await api(room))[1]);hidden((await api(room+'/settings','PATCH',{limit:6}))[1]);hidden((await api(room+'/calls?member=A'))[1]);
 assert.equal((await api(room+'/messages','POST',{text:'/私聊 @A unauthorized'}))[0],400);
 await page.reload();await expect(page.getByText('reply-hidden @B',{exact:true})).toBeVisible();
 await api(room+'/messages','POST',{text:'@B regular-wake'});for(let i=0;i<120;i++){if((await api(room))[1].status==='idle')break;await new Promise(r=>setTimeout(r,75))}
 await api(room+'/messages','POST',{text:'@A regular-again'});for(let i=0;i<120;i++){if((await api(room))[1].status==='idle')break;await new Promise(r=>setTimeout(r,75))}
 const calls=(await readFile(join(dir,'captured'),'utf8')).trim().split('\n').map(JSON.parse);assert.equal(calls.length,4);assert.deepEqual(calls[1],['A',null,privatePrefix+'\ndm-secret-107']);assert.equal(calls[3][1],'public-A');hidden(calls.slice(2));hidden((await api(room+'/calls?member=A'))[1]);
 for(const filename of ['named-rooms.sqlite','named-rooms.sqlite-wal']){const bytes=await readFile(join(dir,filename)).catch(()=>Buffer.alloc(0));assert.ok(!bytes.includes(Buffer.from('dm-secret-107')));assert.ok(!bytes.includes(Buffer.from('reply-hidden')))}
});
