import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

async function expectRoomActionsAboveMembers(container) {
  const heading = container.getByRole('heading', {name:/^群成员/});
  await expect(heading).toBeVisible();
  const headingBox = await heading.boundingBox();
  for (const name of ['群聊资料', '群聊设置', '群聊日志', '第二目录']) {
    const button = container.getByRole('button', {name, exact:true});
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    assert.ok(box.y + box.height <= headingBox.y, name + ' should appear above 群成员');
  }
}

test('create a room, persist a note, add a member and mention them on mobile', async t => {
  const data = await mkdtemp(join(tmpdir(), 'ai-chat-web-'));
  const home = join(data, 'home');
  const roomDirectory = join(home, '群聊 项目');
  const memberDirectory = join(roomDirectory, '成员 项目');
  await mkdir(memberDirectory, { recursive: true });
  await writeFile(join(home, '普通文件.txt'), '');
  const server = spawn(process.execPath, ['--input-type=module', '-e', [
    `import { start } from ${JSON.stringify(new URL('../server/main.js', import.meta.url).href)};`,
    "import {existsSync} from 'node:fs';",
    "start(async (member, prompt, options) => {",
    "  if (member.provider === 'dsh' && prompt.includes('打断专项')) {",
    "    options.onPreview('不会发布的半句');",
    "    await new Promise((_, reject) => { const abort = () => reject(options.signal.reason); if (options.signal.aborted) abort(); else options.signal.addEventListener('abort',abort,{once:true}); });",
    "  }",
    "  if (member.provider === 'dsh' && prompt.includes('分片验收')) {",
    "    while (!existsSync('start-preview')) await new Promise(r=>setTimeout(r,50));",
    "    options.onPreview('**第一段正文**');",
    "    while (!existsSync('grow-preview')) await new Promise(r=>setTimeout(r,50));",
    "    options.onPreview('**第一段正文**' + ('\\n\\n新增分片内容'.repeat(40)));",
    "    while (!existsSync('finish-preview')) await new Promise(r=>setTimeout(r,50));",
    "    return {sessionId:member.id,answer:JSON.stringify({text:'第一段正文和第二段',wake_who:null})};",
    "  }",
    "  const done = prompt.includes('确认验收');",
    "  const answer = { text: done ? '已完成' : '请确认结果，参见 [群指南.md](guide:room-guide)。', wake_who: done ? null : '用户' };",
    "  return { sessionId: member.id, context:{used:800,capacity:10000}, answer: JSON.stringify(answer) };",
    "});"
  ].join('\n')], {
    cwd: data, env: { ...process.env, HOME: home, USERPROFILE: home, PORT: '0', CHAT_ROOM_DATA: data }, windowsHide: true
  });
  t.after(async () => {
    if (server.exitCode === null) {
      const done = once(server, 'close');
      server.kill();
      await done;
    }
    await rm(data, { recursive: true, force: true });
  });
  const [ready] = await once(server.stdout, 'data');
  const url = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = await chromium.launch({ channel: process.env.CHAT_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium') });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  const dshModel='["fixture","pro"]';
  await page.route('**/api/rooms/agents/dsh/models', route=>route.fulfill({json:[{id:dshModel,name:'Fixture / Pro'}]}));
  await page.getByRole('button',{name:'添加成员',exact:true}).click();
  await expect(page.getByLabel('入群前可见的消息')).toHaveValue('none');
  await page.getByLabel('Agent 类型').selectOption('dsh');
  await page.getByRole('button',{name:/添加第三方模型/}).click();
  const registration=page.getByRole('dialog',{name:'DSH 运行器设置'});
  await registration.getByRole('button',{name:'自定义模型 API'}).click();
  await registration.getByLabel('提供方 ID').fill('fixture-web');
  await registration.getByLabel('API 地址').fill('https://example.invalid/v1');
  await registration.getByLabel('API 密钥').fill('fixture-only');
  for(const [index,id] of ['one','two'].entries()) {
    await registration.getByRole('button',{name:/添加模型/}).click();
    await registration.getByLabel('模型 ID '+(index+1)).fill(id);
  }
  await page.route('**/api/rooms/agents/dsh/model-providers',route=>{
    assert.deepEqual(route.request().postDataJSON().models,['one','two']);
    assert.deepEqual(route.request().postDataJSON().modelInputs,{one:'image',two:'text'});
    return route.fulfill({json:{verified:true,models:[]}});
  });
  await registration.getByLabel('模型输入能力 1').selectOption('image');
  await registration.getByLabel('模型输入能力 2').selectOption('text');
  await registration.getByRole('button',{name:'创建提供方'}).click();
  await expect(registration.getByRole('status')).toContainText('已注册');
  await registration.getByRole('button',{name:'返回模型选择'}).click();
  await page.getByLabel('成员名称').fill('DSH成员');
  await page.getByLabel('运行器未提供权限隔离').selectOption('danger-full-access');
  await page.getByLabel('模型',{exact:true}).selectOption({label:'Fixture / Pro'});
  await page.getByRole('dialog').getByRole('button',{name:'添加成员'}).click();
  await page.getByRole('button',{name:'DSH成员的资料'}).click();
  await expect(page.getByText('已授权不受限运行（运行器自身策略仍生效）',{exact:true})).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'关闭'}).click();
  await page.getByRole('button',{name:'修改DSH成员的模型'}).click();
  await expect(page.getByLabel('模型',{exact:true})).toHaveValue(dshModel);
  await page.getByRole('dialog').getByRole('button',{name:'关闭'}).click();
  const chatName = await page.locator('h1').innerText();
  const roomMessages = url+'/api/rooms/by-name/'+encodeURIComponent(chatName)+'/messages';
  async function postFromAnotherView(text) {
    const res = await page.request.post(roomMessages,{data:{text}});
    assert.equal(res.status(),202);
  }
  for (let i=0;i<24;i++) await postFromAnotherView('滚动历史 '+i);
  await expect(page.getByText('滚动历史 23',{exact:true})).toBeVisible();
  const stream = page.locator('.stream');
  const distance = () => stream.evaluate(el => el.scrollHeight-el.clientHeight-el.scrollTop);
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await page.getByLabel('群消息').fill('@DSH成员 分片验收');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const preview = page.getByRole('article',{name:'回复预览'});
  await expect(preview.locator('.by strong')).toHaveText('DSH成员');
  await expect(preview.getByRole('status')).toHaveText(/正在理思路|正在把想法串起来|正在组织语言/,{timeout:10000});
  const originalWidth = page.viewportSize();
  await page.setViewportSize({width:390,height:750});
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.ok(await preview.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth));
  await expect(preview.locator('.reply-pulse')).toHaveCSS('animation-name','none');
  await writeFile(join(data,'start-preview'),'');
  await expect(preview.locator('.body strong')).toHaveText('第一段正文',{timeout:10000});
  await expect(preview.getByRole('status')).toHaveCount(0);
  await page.setViewportSize(originalWidth);
  await page.reload();
  await expect(preview).toContainText('第一段正文');
  const latest = page.getByRole('button',{name:'回到最新',exact:true});
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await stream.evaluate(el=>el.scrollTop=120);
  await expect(latest).toBeVisible();
  const scrollTop = () => stream.evaluate(el=>el.scrollTop);
  const detached = await scrollTop();
  assert.equal(detached,120);
  await writeFile(join(data,'grow-preview'),'');
  await expect(preview).toContainText('新增分片内容');
  assert.equal(await scrollTop(),detached);
  await writeFile(join(data,'finish-preview'),'');
  await expect(page.locator('article .body').filter({hasText:'第一段正文和第二段'})).toHaveCount(1);
  await expect(preview).toHaveCount(0);
  assert.equal(await scrollTop(),detached);
  await postFromAnotherView('轮询收到，但不跳动');
  await expect(page.getByText('轮询收到，但不跳动',{exact:true})).toBeVisible();
  assert.equal(await scrollTop(),detached);
  await latest.click();
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await expect(latest).toHaveCount(0);
  await stream.evaluate(el=>{el.scrollTop=el.scrollHeight-el.clientHeight-20;});
  await postFromAnotherView('接近底部，继续跟随');
  await expect(page.getByText('接近底部，继续跟随',{exact:true})).toBeVisible();
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await expect(page.getByRole('button',{name:'打断回复'})).toHaveCount(0);
  await page.getByLabel('群消息').fill('@DSH成员 打断专项');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(preview).toContainText('不会发布的半句',{timeout:10000});
  const interrupt = preview.getByRole('button',{name:'打断回复'});
  await page.route('**/interrupt', route=>route.fulfill({status:409,json:{error:'该回复已不再运行'}}), {times:1});
  await interrupt.click();
  await expect(preview.getByRole('alert')).toHaveText('该回复已不再运行');
  await expect(interrupt).toBeEnabled();
  await interrupt.click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator('article .body').filter({hasText:'不会发布的半句'})).toHaveCount(0);
  await page.getByLabel('群消息').fill('打断后重新发送');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await expect(page.locator('article .body').filter({hasText:'打断后重新发送'})).toHaveCount(1);
  await page.getByRole('button', { name: '新建群聊' }).click();
  await page.getByLabel('群聊名称').fill('界面验收 #1%');
  const directoryField = page.getByRole('button', { name: /^工作目录/ });
  const picker = page.getByRole('dialog', { name: '选择工作目录' });
  await expect(directoryField.locator('code')).toHaveText(home);
  await directoryField.click();
  await picker.getByRole('button', { name: '群聊 项目' }).click();
  await expect(picker.getByRole('button', { name: '成员 项目' })).toBeVisible();
  await picker.getByRole('button', { name: '上一级' }).click();
  await expect(picker.getByRole('button', { name: '普通文件.txt' })).toHaveCount(0);
  await picker.getByRole('button', { name: '群聊 项目' }).click();
  await expect(picker.getByRole('button', { name: '成员 项目' })).toBeVisible();
  await picker.getByRole('button', { name: '选择此目录' }).click();
  await expect(directoryField).toContainText(roomDirectory);
  await page.getByRole('button', { name: '创建群聊' }).click();
  await expect(page.getByRole('heading', {name:'界面验收 #1%'})).toBeVisible();
  await expect(page.locator('.room-info code')).toHaveText(roomDirectory);
  await expect(page.getByRole('button', {name:'添加首位 AI 成员'})).toBeVisible();
  await expect(page.getByTitle('点名开发')).toHaveCount(0);
  await page.getByLabel('群消息').fill('验收记录');
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await expect(page.locator('article').getByText('验收记录', { exact:true })).toBeVisible();
  await page.reload();
  await expect(page.locator('article').getByText('验收记录', { exact:true })).toBeVisible();
  await page.getByRole('button', { name: '新建群聊' }).click();
  await expect(directoryField.locator('code')).toHaveText(roomDirectory);
  await page.keyboard.press('Escape');
  await expect(directoryField).toBeHidden();
  for (const width of [1630,950]) {
    await page.setViewportSize({width,height:888});
    await expectRoomActionsAboveMembers(page.locator('aside.details'));
    const geometry=await page.evaluate(()=>({
      top:document.querySelector('.stream').getBoundingClientRect().top,
      actions:[...document.querySelectorAll('aside.details .room-buttons button')].map(el=>({y:el.offsetTop,right:el.getBoundingClientRect().right})),
      edge:document.querySelector('aside.details').getBoundingClientRect().right
    }));
    assert.ok(geometry.top<=50);
    assert.ok(geometry.actions.every(b=>b.right<=geometry.edge));
    assert.equal(new Set(geometry.actions.map(b=>b.y)).size,2);
  }
  await page.setViewportSize(originalWidth);
  await page.getByRole('button', {name:'群聊设置'}).click();
  await expect(page.getByLabel('成员默认权限')).toHaveValue('workspace-write');
  await expect(page.getByLabel('DSH 首段正文超时（分钟）')).toHaveValue('3');
  await expect(page.getByLabel('Codex 首段正文超时（分钟）')).toHaveValue('5');
  await page.getByLabel('Codex 首段正文超时（分钟）').fill('6');
  await page.getByLabel('DSH 首段正文超时（分钟）').fill('8');
  await page.getByLabel('成员默认权限').selectOption('read-only');
  await page.getByRole('button', {name:'保存设置'}).click();
  await page.getByRole('button', {name:'群聊设置'}).click();
  await expect(page.getByLabel('DSH 首段正文超时（分钟）')).toHaveValue('8');
  await expect(page.getByLabel('Codex 首段正文超时（分钟）')).toHaveValue('6');
  await page.getByRole('button', {name:'关闭'}).click();
  await page.route('**/api/rooms/agents/codex/models', r => r.fulfill({json:[{id:'fixture-adapter-model',efforts:['low']}]}));
  await page.getByRole('button', { name: '添加成员' }).click();
  await expect(page.getByLabel('模型', {exact:true}).locator('option').filter({hasText:'fixture-adapter-model'})).toHaveCount(1);
  await expect(page.getByLabel('入群前可见的消息')).toHaveValue('none');
  await page.getByLabel('入群前可见的消息').selectOption('all');
  await expect(page.getByLabel('成员权限')).toHaveValue('read-only');
  await page.getByLabel('成员权限').selectOption('workspace-write');
  await page.getByLabel('成员名称').fill('测试');
  await expect(directoryField).toContainText(roomDirectory);
  await directoryField.click();
  await picker.getByRole('button', { name: '成员 项目' }).click();
  await expect(picker.getByText('没有子目录')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(directoryField).toBeFocused();
  await expect(directoryField).toContainText(roomDirectory);
  await directoryField.click();
  await picker.getByRole('button', { name: '成员 项目' }).click();
  await expect(picker.getByText('没有子目录')).toBeVisible();
  await picker.getByRole('button', { name: '选择此目录' }).click();
  await expect(directoryField).toContainText(memberDirectory);
  await expect(page.getByLabel('Agent 类型').locator('option[value="claude"]')).toBeDisabled();
  await page.getByLabel('模型', {exact:true}).selectOption('@custom');
  await page.getByLabel('模型 ID').fill('model-before');
  await page.getByLabel('简介').fill('验证边界条件');
  await page.getByRole('dialog').getByRole('button', { name: '添加成员' }).click();
  const welcome = page.locator('article').filter({hasText:'欢迎新成员「测试」'});
  await expect(welcome.locator('.by strong')).toHaveText('群管家');
  await expect(welcome.locator('.body')).toHaveText('欢迎新成员「测试」(验证边界条件)！');
  await expect(welcome.getByRole('link')).toHaveCount(0);
  await page.getByRole('button', { name: '测试的资料' }).click();
  const profile = page.getByRole('dialog', { name: '成员资料' });
  await expect(profile.getByRole('button',{name:'查询最近记录'})).toBeDisabled();
  await expect(profile.getByText(memberDirectory, { exact: true })).toBeVisible();
  await expect(profile.getByText('工作区可写', {exact:true})).toBeVisible();
  const secondary = join(data, '界面验收 #1%', '测试');
  await expect(profile.getByText(secondary, {exact:true})).toBeVisible();
  await writeFile(join(secondary, 'SECOND-AGENTS.md'), '仅测试成员可见的工作约定');
  await profile.getByRole('button', { name: '关闭' }).click();
  await page.setViewportSize({ width:390, height:844 });
  await page.getByRole('button', { name: '查看群成员' }).click();
  await expectRoomActionsAboveMembers(page.getByRole('dialog', {name:'群聊信息'}));
  await page.getByRole('button', {name:'修改测试的模型'}).click();
  await expect(page.getByLabel('模型', {exact:true})).toHaveValue('model-before');
  await page.getByLabel('模型', {exact:true}).selectOption('@custom');
  await page.getByLabel('模型 ID').fill('model-after');
  await page.getByRole('button', {name:'保存模型'}).click();
  await expect(page.getByRole('button', {name:'保存模型'})).toBeHidden();
  const plainText = '阿斯顿撒打算@撒旦';
  const composer = page.getByLabel('群消息');
  await composer.fill('@');
  const popup = page.getByRole('listbox',{name:'点名候选'});
  await popup.evaluate(el => { el.style.maxHeight = '60px'; });
  await composer.press('ArrowUp');
  await expect(popup.getByRole('option').last()).toHaveAttribute('aria-selected','true');
  await expect.poll(() => popup.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await composer.press('ArrowDown');
  await expect(popup.getByRole('option').first()).toHaveAttribute('aria-selected','true');
  await expect.poll(() => popup.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(5);
  await expect(composer).toBeFocused();
  await page.getByLabel('群消息').fill(plainText);
  await expect(page.getByRole('listbox',{name:'点名候选'})).toHaveCount(0);
  await page.getByLabel('群消息').press('Enter');
  const plainMessage = page.locator('article').filter({hasText:plainText});
  await expect(plainMessage.locator('.body')).toHaveText(plainText);
  await expect(plainMessage.locator('.handoff')).toHaveCount(0);
  await page.getByLabel('群消息').fill('请核对 @示例');
  await page.getByRole('button', { name: '查看群成员' }).click();
  await page.getByRole('dialog').getByTitle('点名测试').click();
  await expect(page.getByLabel('群消息')).toHaveText('@测试 请核对 @示例');
  await expect(page.getByLabel('群消息')).toBeFocused();
  await page.getByLabel('群消息').fill('@测');
  await page.getByRole('option', {name:'@测试'}).click();
  await expect(page.getByLabel('群消息')).toHaveText('@测试 ');
  await page.getByLabel('群消息').fill('@all');
  await page.getByRole('option', {name:'@全体成员',exact:true}).click();
  await expect(page.getByLabel('群消息')).toHaveText('@全体成员 ');
  await page.getByLabel('群消息').fill('@测试 请核对');
  const sending = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/messages'));
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await page.getByRole('button', {name:'暂停对话'}).click();
  await page.getByRole('button', {name:'继续本轮接力'}).click();
  const sent = (await sending).postDataJSON();
  assert.equal(sent.text, '@测试 请核对');
  assert.equal(sent.wake_who, '测试');
  await expect(page.locator('article').filter({hasText:'请核对'}).locator('.body')).toHaveText('@测试 请核对');
  await expect(page.locator('article').filter({hasText:'请核对'}).locator('.handoff')).toHaveText('@测试');
  const reply = page.locator('article').filter({hasText:'请确认结果'});
  await reply.getByRole('link', {name:'群指南.md',exact:true}).click();
  await expect(page.getByRole('dialog', {name:'群指南.md'}).locator('.markdown-body h1')).toHaveText('群指南');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByText('直接发送即可回复',{exact:false})).toHaveCount(0);
  await page.getByLabel('群消息').fill('@测试 确认验收');
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await expect(page.getByText('已完成', {exact:true})).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.locator('.context-usage').last()).toContainText('8%');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button',{name:'查看群成员'}).click();
  await page.getByRole('dialog',{name:'群聊信息'}).getByRole('button',{name:'测试的资料'}).click();
  const queryContext=profile.getByRole('button',{name:'查询最近记录'});
  await queryContext.click();
  await expect(profile).toContainText('暂无可验证记录');
  await page.route('**/members/*/context', request=>request.fulfill({json:{context:{used:1024,capacity:16384}}}));
  await queryContext.click();
  await expect(profile).toContainText('1024 / 16384 tokens');
  await profile.getByRole('button',{name:'关闭'}).click();
  await page.getByRole('button',{name:'查看群成员'}).click();
  await page.getByRole('button', {name:'群聊日志'}).click();
  const log = page.getByRole('dialog', {name:'群聊日志'});
  await expect(log.getByText('验收记录', {exact:true})).toBeVisible();
  await expect(log.getByText('已完成', {exact:true})).toBeVisible();
  await log.locator('.log-message').filter({hasText:'请确认结果'}).getByRole('link',{name:'群指南.md',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'群指南.md'}).locator('.markdown-body')).toContainText('正文与文档链接');
  await page.keyboard.press('Escape');
  await expect(log).toBeVisible();
  await log.getByLabel('日志视图').selectOption({label:'测试 · 成员上下文'});
  const firstReply = log.locator('summary').filter({hasText:'群聊回复'}).first();
  await firstReply.click();
  await expect(log.locator('details[open] pre').first()).toContainText('仅测试成员可见的工作约定');
  await firstReply.click();
  await log.locator('summary').filter({hasText:'群聊回复'}).last().click();
  await expect(log.locator('details[open] pre').first()).toContainText('确认验收');
  await expect(log.locator('details[open] pre').last()).toContainText('已完成');
  await expect(log.locator('details[open]')).toContainText('codex / model-after');
  await log.getByRole('button', {name:'关闭'}).click();
  await page.getByRole('button', {name:'查看群成员'}).click();
  await page.getByRole('dialog').getByRole('button', {name:'群聊设置'}).click();
  await page.getByRole('button', {name:'系统运行报告'}).click();
  const report = page.getByRole('dialog', {name:'系统运行报告'});
  await report.getByRole('button', {name:'快速检查'}).click();
  await expect(report).toContainText('最近成员调用');
  await expect(report).toContainText('model-after');
  await report.getByRole('button', {name:'关闭'}).click();
  await page.getByRole('dialog', {name:'群聊设置'}).getByRole('button', {name:'关闭'}).click();
  await page.getByRole('button',{name:'查看群成员'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'测试的资料'}).click();
  await profile.getByRole('button',{name:'重置上下文'}).click();
  const reset = page.getByRole('dialog',{name:'重置上下文'});
  await expect(reset.getByLabel('模型',{exact:true})).toHaveValue('model-after');
  await expect(reset.getByLabel('成员名称')).toHaveValue('测试');
  await expect(reset.getByLabel('简介')).toHaveValue('验证边界条件');
  await reset.getByLabel('成员名称').fill('接替者');
  await reset.getByRole('button',{name:'确认接替'}).click();
  await expect(page.locator('article').filter({hasText:'由新成员「接替者」接替'}).locator('.by strong')).toHaveText('群管家');
  assert.match(await readFile(join(data,'界面验收 #1%','接替者','SECOND-AGENTS.md'),'utf8'),/仅测试成员可见的工作约定/);
  await page.getByRole('button', { name: '选择群聊' }).click();
  await page.getByRole('button', { name: '项目协作' }).click();
  await expect(page.getByRole('heading', {name:'项目协作'})).toBeVisible();
  const previousMessages = await page.locator('article').count();
  await page.getByLabel('群消息').fill('@群管家 成员名单');
  await page.getByRole('button', {name:'发送', exact:true}).click();
  await expect(page.locator('article').last().locator('.body')).toHaveText('@群管家 成员名单');
  await expect(page.locator('article')).toHaveCount(previousMessages + 1);
  await expect(page.getByRole('button', {name:'暂停对话'})).toHaveCount(0);
  await page.getByRole('button', {name:'查看群成员'}).click();
  await expect(page.getByRole('dialog').locator('.member').first()).toHaveAttribute('title','点名群管家');
  await page.getByRole('dialog').getByRole('button', {name:'群聊资料'}).click();
  await page.getByLabel('群聊名称').fill('新群名');
  await page.getByRole('button', {name:'保存更改'}).click();
  await expect(page.getByRole('heading', {name:'新群名'})).toBeVisible();
  await page.getByRole('button', {name:'查看群成员'}).click();
  await page.getByRole('dialog').getByRole('button', {name:'群聊资料'}).click();
  await page.getByRole('button', {name:'删除群聊'}).click();
  const deletion = page.getByRole('dialog',{name:'确认删除群聊'});
  await expect(deletion).toContainText('将删除成员第二工作目录及其中的文件');
  const sessions = deletion.getByRole('checkbox',{name:'同时删除支持清理的运行器为本群创建的会话记录'});
  await expect(sessions).not.toBeChecked();
  await sessions.check();
  await deletion.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button', {name:'删除群聊'}).click();
  await expect(sessions).not.toBeChecked();
  const deleted = page.waitForRequest(r=>r.method()==='DELETE');
  await deletion.getByRole('button',{name:'确认删除'}).click();
  assert.equal((await deleted).postDataJSON().deleteAgentSessions, false);
  await expect(page.getByRole('heading', {name:'界面验收 #1%'})).toBeVisible();
  await page.getByRole('button',{name:'点名成员',exact:true}).click();
  await page.getByRole('dialog',{name:'点名成员'}).getByRole('button',{name:'@全体成员',exact:true}).click();
  await expect(page.getByLabel('群消息')).toHaveText('@全体成员 ');
  await page.getByLabel('群消息').fill('@全体成员 确认验收广播');
  const broadcast = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/messages'));
  await page.getByRole('button',{name:'发送',exact:true}).click();
  assert.deepEqual((await broadcast).postDataJSON(),{text:'@全体成员 确认验收广播',wake_who:'@all'});
  await expect(page.locator('article').filter({hasText:'确认验收广播'}).last().locator('.handoff')).toHaveText('@接替者');
  assert.deepEqual(errors, []);
});

test('group deletion sends the selected local Codex option only after confirmation', async t=>{
  const data = await mkdtemp(join(tmpdir(),'delete-room-web-'));
  const server=spawn(process.execPath,['--input-type=module','-e',
    'import {start} from '+JSON.stringify(new URL('../server/main.js',import.meta.url).href)+';start();'],
    {cwd:data,env:{...process.env,PORT:'0',CHAT_ROOM_DATA:data,CODEX_HOME:join(data,'empty-codex-home')}});
  t.after(async()=>{const exited=once(server,'exit');server.kill();await exited;await rm(data,{recursive:true,force:true});});
  const url=(await once(server.stdout,'data'))[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser=await chromium.launch({channel:process.env.CHAT_BROWSER || (process.platform==='win32'?'msedge':'chromium')});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto(url);
  await page.getByRole('button',{name:'群聊资料'}).click();
  await page.getByRole('button',{name:'删除群聊'}).click();
  const confirm=page.getByRole('dialog',{name:'确认删除群聊'});
  const option=confirm.getByRole('checkbox');
  await expect(option).not.toBeChecked();await option.check();
  const response=page.waitForResponse(r=>r.request().method()==='DELETE');
  await confirm.getByRole('button',{name:'确认删除'}).click();
  const deleted=await response;assert.equal(deleted.status(),200);
  assert.deepEqual(deleted.request().postDataJSON(),{deleteAgentSessions:true});
  await expect(confirm).toHaveCount(0);
});
