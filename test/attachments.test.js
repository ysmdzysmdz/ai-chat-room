import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chromium,expect} from '@playwright/test';
import {decodeFiles} from '../server/attachments.js';

test('reject malformed names and bytes, ignore caller-supplied MIME and IDs', () => {
  for (const name of ['../note','x\n','\ud800']) assert.throws(() => decodeFiles([{name,data:''}]));
  assert.throws(() => decodeFiles([{name:'note.txt',data:'!!!!'}]));
  const [{meta}] = decodeFiles([{id:'fake',name:'x.svg',type:'image/png',data:Buffer.from('<svg/>').toString('base64')}]);
  assert.equal(meta.type,'application/octet-stream'); assert.notEqual(meta.id,'fake');
});

test('paste a picture and pick multiple files, send without text, reopen and download', async t => {
  const data = await mkdtemp(join(tmpdir(),'chat-files-'));
  const server = spawn(process.execPath,[fileURLToPath(new URL('../server/main.js',import.meta.url))],{env:{...process.env,PORT:'0',CHAT_ROOM_DATA:data}});
  t.after(async () => {const done=once(server,'exit');server.kill();await done;await rm(data,{recursive:true,force:true});});
  const url=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER || (process.platform==='win32' ? 'msedge':'chromium')});
  t.after(() => browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(url);
  const box=page.getByRole('textbox',{name:'群消息'});
  await box.evaluate(el => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1UAAAAASUVORK5CYII='),s => s.charCodeAt(0))],'图.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  });
  await page.getByRole('button',{name:'附件操作'}).click();
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加文件'}).click();
  await (await chooser).setFiles([{name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('测试内容')},{name:'unused.txt',mimeType:'text/plain',buffer:Buffer.alloc(0)},{name:'unsafe.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg/>')}]);
  await page.getByRole('button',{name:'移除 unused.txt'}).click();
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const link=page.getByRole('link',{name:'下载 · note.txt'});
  await expect(link).toBeVisible();
  await page.reload();
  await expect(link).toBeVisible();
  const note=new URL(await link.getAttribute('href'),url);
  const response=await fetch(note);
  assert.match(response.headers.get('content-disposition'),/^attachment/);
  assert.equal(await response.text(),'测试内容');
  await page.locator('.sent-file').filter({hasText:'图.png'}).getByRole('button',{name:'预览'}).click();
  await expect.poll(() => page.getByAltText('图.png').evaluate(el => el.naturalWidth)).toBe(1);
  await page.locator('.sent-file').filter({hasText:'note.txt'}).getByRole('button',{name:'预览'}).click();
  await expect(page.getByLabel('文本摘录')).toHaveText('测试内容');
  const unsafe = new URL(await page.getByRole('link',{name:'下载 · unsafe.svg'}).getAttribute('href'),url);
  assert.match((await fetch(unsafe+'?preview=1')).headers.get('content-disposition'),/^attachment/);
  assert.equal((await fetch(note.href.replace(encodeURIComponent('项目协作'),'other'))).status,404);
  const room=note.href.split('/attachments/')[0];
  const rename=await fetch(room,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'新群'})});
  assert.equal(rename.status,200);
  assert.equal(await (await fetch(note.href.replace(encodeURIComponent('项目协作'),encodeURIComponent('新群')))).text(),'测试内容');
});
