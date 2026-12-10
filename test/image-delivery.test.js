import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm, access} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,expect} from '@playwright/test';

test('picker JPG and clipboard PNG reach fresh and resumed Codex as Markdown links', {skip:process.platform==='win32' && 'fixture CLI uses POSIX shebang'}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'room-vision-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=join(dir,'mock-codex'), trace=join(dir,'trace.jsonl');
  await writeFile(bin,`#!/usr/bin/env node
const fs=require('node:fs'), args=process.argv.slice(2);
const paths=args.flatMap((v,i)=>v==='--image'?[args[i+1]]:[]);
const prompt=fs.readFileSync(0,'utf8'), data=paths.map(p=>fs.readFileSync(p).toString('base64'));
fs.appendFileSync(process.env.IMAGE_TRACE, JSON.stringify({args,paths,prompt,data})+'\\n');
for(const event of [{type:'thread.started',thread_id:'fixture-session'},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify({text:'收到 '+paths.length+' 张',wake_who:null})}},{type:'turn.completed'}])console.log(JSON.stringify(event));
`,{mode:0o700});
  const server=spawn(process.execPath,[fileURLToPath(new URL('../server/main.js',import.meta.url))],
    {env:{...process.env,PORT:'0',CHAT_ROOM_DATA:dir,CHAT_CODEX_BIN:bin,IMAGE_TRACE:trace}});
  t.after(async()=>{const closed=once(server,'exit');server.kill();await closed;});
  const url=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const r=await fetch(url+'/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'视觉测试',cwd:dir,members:[{name:'视觉',permission:'read-only'}]})});
  assert.equal(r.status,201);
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER || 'chromium'});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.addInitScript(()=>localStorage.setItem('room','视觉测试'));
  await page.goto(url);
  const box=page.getByRole('textbox',{name:'群消息'});
  const {jpg,png}=await page.evaluate(()=>{
    const c=document.createElement('canvas'); c.width=4;c.height=3;
    c.getContext('2d').fillRect(0,0,2,3);
    return {jpg:c.toDataURL('image/jpeg').split(',')[1],png:c.toDataURL('image/png').split(',')[1]};
  });
  async function paste(){
    await box.evaluate((el,base64)=>{
      const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'粘贴.png',{type:'image/png'}));
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
    },png);
  }
  const send=async(count)=>{
    await expect(box).toHaveText(/粘贴\.png/);
    await box.press('Control+Home');
    await page.keyboard.insertText('@视觉 有几张图？ ');
    await page.getByRole('button',{name:'发送',exact:true}).click();
    await expect(page.getByText('收到 0 张',{exact:true})).toHaveCount(count===2 ? 1 : 2,{timeout:12000});
  };
  await page.getByRole('button',{name:'附件操作'}).click();
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加文件'}).click();
  await (await chooser).setFiles({name:'picked.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpg,'base64')});
  await expect(box).toHaveText(/picked\.jpg/);
  await paste();await send(2);
  await paste();await send(1);
  const [first,resumed]=(await readFile(trace,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(first.data,[]);assert.deepEqual(resumed.data,[]);
  assert.ok(!first.args.includes('resume'));assert.ok(resumed.args.includes('resume'));assert.ok(resumed.args.includes('fixture-session'));
  for(const call of [first,resumed]){
    assert.ok(call.args.includes('read-only')); assert.ok(!call.args.includes('--add-dir'));
    assert.doesNotMatch(call.prompt,/二进制附件仅提供元数据/);
    const rows=JSON.parse(call.prompt.split('如下：\n')[1]);
    assert.doesNotMatch(call.prompt,/imageNumber|imageNotAttached/);
    assert.match(rows.at(-1).text,/粘贴\.png/);
    for(const p of call.paths){assert.ok(isAbsolute(p));assert.ok(!call.prompt.includes(p));await assert.rejects(access(p),{code:'ENOENT'});}
  }
});

test('unread image selection is room-scoped, bounded and keeps chronological order', async () => {
  const {DatabaseSync}=await import('node:sqlite');
  const {decodeFiles,turnImages}=await import('../server/attachments.js');
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE attachments (roomId TEXT,id TEXT,type TEXT,bytes BLOB)');
    const insert=db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?)');
    const files=Array.from({length:12},(_,i)=>{
      const [{meta,bytes}]=decodeFiles([{name:i+'.png',data:'iVBORw0KGgo='}]);
      insert.run(i===11?'elsewhere':'room',meta.id,meta.type,i===10?Buffer.alloc(bytes.length):bytes);
      return {attachments:[meta]};
    });
    assert.deepEqual(turnImages(db,'room',files).map(f=>f.id), files.slice(2,10).map(m=>m.attachments[0].id));
  } finally {db.close();}
});
