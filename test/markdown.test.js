import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chromium,expect} from '@playwright/test';

test('Markdown renders as safe formatting in conversations and filtered logs', async t => {
  const data = await mkdtemp(join(tmpdir(),'chat-markdown-'));
  const downloads = await mkdtemp(join(tmpdir(),'chat-downloads-'));
  t.after(() => rm(downloads,{recursive:true,force:true}));
  const photo = join(downloads,'合照 #1%20.jpg');
  const destination = (process.platform === 'win32' ? '/' : '') + photo.replaceAll('\\','/');
  const reportName = '验收 记录 (1)#%20.md';
  const report = join(data,reportName);
  await writeFile(report,'# 本轮验收\n\n两项通过。');
  const server = spawn(process.execPath,[fileURLToPath(new URL('../server/main.js',import.meta.url))],{cwd:data,env:{...process.env,PORT:'0',CHAT_ROOM_DATA:data}});
  t.after(async () => {const done=once(server,'exit');server.kill();await done;await rm(data,{recursive:true,force:true});});
  const url=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER || (process.platform==='win32' ? 'msedge':'chromium')});
  t.after(() => browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 8;
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  await writeFile(photo, Buffer.from(jpeg,'base64'));
  await page.goto(url);
  const remotePhoto = 'https://example.org/photo.jpg';
  await page.context().route(remotePhoto, route =>
    route.fulfill({contentType:'image/jpeg',body:Buffer.from(jpeg,'base64')}));
  const fileReads = [];
  page.on('request',req => { if (new URL(req.url()).pathname.endsWith('/files')) fileReads.push(req.url()); });
  const content = ['第一行','第二行','','- **重点**','- `内联`','','> 引用文字','','```js','const x = 1;','```','',
    '📊 数据面','| 指标 | 数值 |','|---|---|','| 30 天下载 | 247,966 |','',
    '[文档](https://example.org/docs) [远程文件](file://example.org/doc.txt) [验收](<' + report + '>) [伪造](guide:../../secret) [相对](./api/rooms) <em>原始标签</em>',
    '![费城魔法花园](' + remotePhoto + ') [查看网页原图](' + remotePhoto + ') ![无效图](javascript:void)'].join('\n');
  await page.getByRole('textbox',{name:'群消息'}).fill(content);
  const editor=page.getByRole('textbox',{name:'群消息'});
  await expect(editor.locator('strong')).toHaveText('重点');
  await expect(editor.locator('.draft-link').filter({hasText:'验收'})).toBeVisible();
  await page.getByRole('button',{name:'发送',exact:true}).click();
  async function verify(scope) {
    await expect(scope.locator('table th')).toHaveText(['指标','数值']);
    await expect(scope.locator('table td')).toHaveText(['30 天下载','247,966']);
    await expect(scope.locator('li strong')).toHaveText('重点');
    await expect(scope.locator('li code')).toHaveText('内联');
    await expect(scope.locator('blockquote')).toContainText('引用文字');
    await expect(scope.locator('pre code')).toHaveText('const x = 1;');
    await expect(scope.locator('p').first()).toHaveCSS('white-space','pre-line');
    await expect(scope.getByRole('link',{name:'文档'})).toHaveAttribute('href','https://example.org/docs');
    for (const name of ['远程文件','伪造','相对'])
      await expect(scope.getByRole('link',{name,exact:true})).toHaveCount(0);
    await expect(scope.locator('em')).toHaveCount(0);
    const image = scope.getByRole('img',{name:'费城魔法花园'});
    await image.scrollIntoViewIfNeeded();
    await expect(image).toHaveJSProperty('naturalWidth',12);
    await expect(scope).toContainText('[图片：无效图]');
  }
  await verify(page.locator('.stream .markdown-body'));
  const opened = page.waitForEvent('popup');
  await page.getByRole('link',{name:'查看网页原图'}).click();
  const originalPage = await opened;
  await expect(originalPage).toHaveURL(remotePhoto);
  await originalPage.close();
  assert.deepEqual(fileReads, []);
  const href = await page.getByRole('link',{name:'验收',exact:true}).getAttribute('href');
  assert.equal(fileURLToPath(href), report);
  await page.getByRole('link',{name:'验收',exact:true}).click();
  await expect(page.getByRole('dialog',{name:reportName}).getByRole('heading',{name:'本轮验收'})).toBeVisible();
  assert.equal(new URL(fileReads[0]).searchParams.get('path'), report);
  const outside = new URL(fileReads[0]);
  outside.searchParams.set('path', join(data,'..','outside.md'));
  const denied = await page.request.get(outside.href);
  assert.equal(denied.status(), 400);
  assert.match((await denied.json()).error, /工作目录之外/);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'查看群成员'}).click();
  await page.getByRole('button',{name:'群聊日志'}).click();
  const log = page.getByRole('dialog',{name:'群聊日志'});
  await log.getByLabel('日志视图').selectOption('author:human');
  await verify(log.locator('.markdown-body'));
  await log.getByRole('button',{name:'关闭'}).click();
  // Simulate a saved welcome from before the Markdown template existed.
  await page.route('**/api/rooms/by-name/*', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const room = await response.json();
    room.messages.unshift({seq:0,at:new Date(0).toISOString(),author:'群管家',memberId:'群管家',kind:'welcome',
      text:'旧版欢迎：先读《群指南.md》，再看《群成员资料.md》。',wake_who:null});
    room.messages.push({seq:room.messages.length + 1,author:'静静',
      text:'![合照](<' + destination + '>)\n\n[打开原图](<' + destination + '>)',wake_who:null});
    await route.fulfill({response,json:room});
  });
  await page.reload();
  await page.locator('article').filter({hasText:'旧版欢迎'}).getByRole('link',{name:'群指南.md',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'群指南.md'}).locator('.markdown-body h1')).toHaveText('群指南');
  await page.keyboard.press('Escape');
  const imageUrl = new URL(outside);
  imageUrl.searchParams.set('path', photo);
  assert.equal((await page.request.get(imageUrl.href)).status(), 400);
  await page.getByRole('textbox',{name:'群消息'}).fill('把这个图片发给我 ' + photo);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(page.locator('article').filter({hasText:'把这个图片发给我'})).toBeVisible();
  await page.reload();
  const thumbnail = page.getByRole('img',{name:'合照',exact:true});
  await thumbnail.scrollIntoViewIfNeeded();
  await expect(thumbnail).toHaveJSProperty('naturalWidth',12);
  await thumbnail.click();
  const sidebar = page.getByRole('dialog',{name:'合照 #1%20.jpg'});
  await expect(sidebar.getByRole('img')).toHaveJSProperty('naturalHeight',8);
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();
  await page.getByRole('link',{name:'打开原图'}).click();
  const original = page.getByRole('dialog',{name:'合照 #1%20.jpg'}).getByRole('img');
  await expect(original).toHaveJSProperty('naturalHeight',8);
  assert.equal((await page.request.get(imageUrl.href)).headers()['content-type'],'image/jpeg');
});
