import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,expect} from '@playwright/test';

test('ordered parallel replies survive reload and interrupt only the selected slot', async t => {
  const data=await mkdtemp(join(tmpdir(),'chat-parallel-edge-'));
  const child=spawn(process.execPath,['--input-type=module','-e',[
    `import {start} from ${JSON.stringify(new URL('../server/main.js',import.meta.url).href)};`,
    "import {existsSync} from 'node:fs';",
    "start(async (member,prompt,{signal}={}) => {",
    "  while(!existsSync('release-'+member.id)) {",
    "    if(signal?.aborted) throw signal.reason;",
    "    await new Promise(resolve=>setTimeout(resolve,20));",
    "  }",
    "  return {sessionId:member.id,answer:'**'+member.id+' 独立完成**'};",
    "});"
  ].join('\n')],{cwd:data,env:{...process.env,HOME:data,USERPROFILE:data,CODEX_HOME:data,PORT:'0',CHAT_ROOM_DATA:data},windowsHide:true});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const stopped=once(child,'close');child.kill();await stopped;}
    await rm(data,{recursive:true,force:true});
  });
  const [ready]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('fixture failed to start');})]);
  const url=String(ready).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(url);
  const name='并发界面验收';
  const res=await fetch(url+'/api/rooms',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
    name,cwd:data,members:['甲','乙'].map(name=>({name,provider:'codex'}))
  })});
  const created=await res.json();
  assert.equal(res.status,201,JSON.stringify(created));
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER||(process.platform==='win32'?'msedge':'chromium')});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:750}});
  await page.addInitScript(id => localStorage.setItem('room',id), created.id ?? name);
  await page.goto(url);
  const activeRoom=page.getByRole('heading',{name,exact:true});
  await expect(activeRoom).toBeVisible();
  const draft=page.getByLabel('群消息');
  const parallel=page.getByRole('button',{name:'并行发送',exact:true});
  const normal=page.getByRole('button',{name:'发送',exact:true});
  await draft.fill('没有点名');
  await expect(parallel).toBeDisabled();
  await expect(normal).toBeEnabled();
  await draft.fill('/私聊 @甲 这是私聊');
  await expect(parallel).toBeDisabled();
  await draft.fill('@甲 @乙 分别作答');
  await expect(parallel).toBeEnabled();
  const sending=page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith('/messages'));
  await parallel.click();
  assert.equal((await sending).postDataJSON().mode,'parallel');
  const round=page.getByRole('region',{name:'并行发言',exact:true});
  const first=round.getByRole('article',{name:'甲 的并行回复'});
  const second=round.getByRole('article',{name:'乙 的并行回复'});
  const firstTab=round.getByRole('tab',{name:/甲/});
  const secondTab=round.getByRole('tab',{name:/乙/});
  await expect(firstTab).toContainText('回复中',{timeout:10000});
  await expect(secondTab).toContainText('回复中',{timeout:10000});
  assert.deepEqual(await round.getByRole('tab').locator('strong').allTextContents(),['甲','乙']);
  await expect(first).toBeVisible();
  await expect(second).toHaveCount(0);
  await firstTab.press('ArrowRight');
  await expect(secondTab).toHaveAttribute('aria-selected','true');
  await expect(second).toBeVisible();
  await expect(draft).toHaveAttribute('contenteditable','false');
  await expect(page.getByRole('button',{name:'附件操作'})).toBeDisabled();
  await expect(page.getByRole('button',{name:'点名成员'})).toBeDisabled();
  await expect(normal).toBeDisabled();
  await expect(parallel).toBeDisabled();
  await page.reload();
  await expect(secondTab).toHaveAttribute('aria-selected','true');
  await expect(second).toContainText('正在组织语言');
  await writeFile(join(data,'release-乙'),'');
  await expect(round.getByText('乙 独立完成',{exact:true})).toBeVisible();
  await expect(firstTab).toContainText('回复中');
  await firstTab.click();
  await expect(page.getByText('乙 独立完成',{exact:true})).toHaveCount(0);
  const interrupt=page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith('/interrupt'));
  await first.getByRole('button',{name:'打断回复'}).click();
  const interrupted=(await interrupt).postDataJSON();
  assert.equal(interrupted.memberId,'甲');
  assert.equal(typeof interrupted.runId,'string');
  await expect(first).toContainText('已打断');
  await secondTab.click();
  await expect(page.getByText('乙 独立完成',{exact:true})).toHaveCount(1);
  await page.reload();
  await expect(secondTab).toHaveAttribute('aria-selected','true');
  await expect(firstTab).toContainText('已打断');
  await expect(page.getByText('乙 独立完成',{exact:true})).toHaveCount(1);
  await draft.fill('打断后普通发言');
  await normal.click();
  await expect(page.getByText('打断后普通发言',{exact:true})).toBeVisible();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
});