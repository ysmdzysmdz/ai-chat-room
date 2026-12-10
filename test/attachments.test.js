import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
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
  await expect(box).toHaveText(/unsafe\.svg/);
  const destinations=await box.locator('[data-destination]').evaluateAll(nodes=>nodes.map(node=>node.dataset.destination));
  const paths=destinations;
  assert.equal(paths.length,4);
  assert.ok(paths.every(path=>path.includes('/用户/')));
  assert.equal(await readFile(paths[1],'utf8'),'测试内容');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(box.locator('.draft-link')).toHaveCount(0);
  const room=await (await fetch(url+'/api/rooms/by-name/'+encodeURIComponent('项目协作'))).json();
  for(const path of paths) assert.ok(room.messages.at(-1).text.includes('(<'+path+'>)'));
  assert.equal(room.messages.at(-1).attachments,undefined);
});
