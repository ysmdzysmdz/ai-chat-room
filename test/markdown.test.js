import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chromium,expect} from '@playwright/test';

test('Markdown renders as safe formatting in conversations and filtered logs', async t => {
  const data = await mkdtemp(join(tmpdir(),'chat-markdown-'));
  const server = spawn(process.execPath,[fileURLToPath(new URL('../server/main.js',import.meta.url))],{env:{...process.env,PORT:'0',CHAT_ROOM_DATA:data}});
  t.after(async () => {const done=once(server,'exit');server.kill();await done;await rm(data,{recursive:true,force:true});});
  const url=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER || (process.platform==='win32' ? 'msedge':'chromium')});
  t.after(() => browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(url);
  const external = [];
  page.on('request',req => { if(req.url().startsWith('https://example.org/')) external.push(req.url()); });
  const content = ['第一行','第二行','','- **重点**','- `内联`','','> 引用文字','','```js','const x = 1;','```','',
    '[文档](https://example.org/docs) [本地](file:///doc.txt) ![示意](https://example.org/photo.png) <em>原始标签</em>'].join('\n');
  await page.getByRole('textbox',{name:'群消息'}).fill(content);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  async function verify(scope) {
    await expect(scope.locator('li strong')).toHaveText('重点');
    await expect(scope.locator('li code')).toHaveText('内联');
    await expect(scope.locator('blockquote')).toContainText('引用文字');
    await expect(scope.locator('pre code')).toHaveText('const x = 1;');
    await expect(scope.locator('p').first()).toHaveCSS('white-space','pre-line');
    await expect(scope.getByRole('link',{name:'文档'})).toHaveAttribute('href','https://example.org/docs');
    await expect(scope.getByRole('link',{name:'本地'})).toHaveCount(0);
    await expect(scope.locator('em, img')).toHaveCount(0);
    await expect(scope).toContainText('[图片：示意]');
  }
  await verify(page.locator('.stream .markdown-body'));
  await page.getByRole('button',{name:'群聊日志'}).click();
  const log = page.getByRole('dialog',{name:'群聊日志'});
  await log.getByLabel('日志视图').selectOption('author:human');
  await verify(log.locator('.markdown-body'));
  assert.deepEqual(external,[]);
});
