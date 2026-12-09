import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

async function expectRoomActionsAboveMembers(container) {
  const heading = container.getByRole('heading', {name:/^群成员/});
  await expect(heading).toBeVisible();
  const headingBox = await heading.boundingBox();
  for (const name of ['群聊资料', '群聊设置']) {
    const button = container.getByRole('button', {name, exact:true});
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    assert.ok(box.y + box.height <= headingBox.y, name + ' should appear above 群成员');
  }
}

test('create a room, persist a note, add a member and mention them on mobile', async t => {
  const data = await mkdtemp(join(tmpdir(), 'ai-chat-web-'));
  const roomDirectory = join(data, '群聊 项目');
  const memberDirectory = join(roomDirectory, '成员 项目');
  await mkdir(memberDirectory, { recursive: true });
  await writeFile(join(data, '普通文件.txt'), '');
  const server = spawn(process.execPath, ['--input-type=module', '-e', [
    `import { start } from ${JSON.stringify(new URL('../server/main.js', import.meta.url).href)};`,
    "start(async (member, prompt) => {",
    "  const done = prompt.includes('确认验收');",
    "  const answer = { text: done ? '已完成' : '请确认结果', wake_who: done ? null : '用户' };",
    "  return { sessionId: member.id, context:{used:800,capacity:10000}, answer: JSON.stringify(answer) };",
    "});"
  ].join('\n')], {
    cwd: data, env: { ...process.env, PORT: '0', CHAT_ROOM_DATA: data }, windowsHide: true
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
  await page.getByRole('button', { name: '新建群聊' }).click();
  await page.getByLabel('群聊名称').fill('界面验收 #1%');
  const directoryField = page.getByRole('button', { name: /^工作目录/ });
  const picker = page.getByRole('dialog', { name: '选择工作目录' });
  await expect(directoryField).toContainText(data);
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
  await expect(page.getByText('验收记录', { exact:true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('验收记录', { exact:true })).toBeVisible();
  await expectRoomActionsAboveMembers(page.locator('aside.details'));
  await page.getByRole('button', {name:'群聊设置'}).click();
  await expect(page.getByLabel('成员默认权限')).toHaveValue('workspace-write');
  await page.getByLabel('成员默认权限').selectOption('read-only');
  await page.getByRole('button', {name:'保存设置'}).click();
  await page.getByRole('button', { name: '添加成员' }).click();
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
  await page.getByLabel('职责').fill('验证边界条件');
  await page.getByRole('dialog').getByRole('button', { name: '添加成员' }).click();
  const welcome = page.locator('article').filter({hasText:'欢迎新成员「测试」'});
  await expect(welcome.locator('.by strong')).toHaveText('群管家');
  const [doc] = await Promise.all([page.waitForEvent('popup'), welcome.getByRole('link', {name:'《群成员资料.md》'}).click()]);
  await expect(doc.locator('body')).toContainText('测试（AI）：验证边界条件');
  await doc.close();
  await page.getByRole('button', { name: '测试的资料' }).click();
  const profile = page.getByRole('dialog', { name: '成员资料' });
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
  await page.getByRole('button', { name: '查看群成员' }).click();
  await page.getByRole('dialog').getByTitle('点名测试').click();
  await expect(page.getByLabel('群消息')).toHaveValue('@测试 ');
  await expect(page.getByLabel('群消息')).toBeFocused();
  await page.getByLabel('群消息').fill('@测');
  await page.getByRole('option', {name:'@测试'}).click();
  await expect(page.getByLabel('群消息')).toHaveValue('@测试 ');
  await page.getByLabel('群消息').pressSequentially('@all');
  await expect(page.getByRole('option', {name:/@all/})).toBeVisible();
  await page.getByLabel('群消息').fill('@测试 请核对');
  const sending = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/messages'));
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await page.getByRole('button', {name:'暂停对话'}).click();
  await page.getByRole('button', {name:'继续本轮接力'}).click();
  const sent = (await sending).postDataJSON();
  assert.equal(sent.text, '请核对');
  assert.equal(sent.wake_who, '测试');
  await expect(page.locator('article').filter({hasText:'请核对'}).locator('.body')).toHaveText('请核对');
  await expect(page.locator('article').filter({hasText:'请核对'}).locator('.handoff')).toHaveText('@测试');
  await expect(page.getByRole('status')).toContainText('测试 点名了你', {timeout:10000});
  await page.reload();
  await expect(page.getByRole('status')).toContainText('测试 点名了你');
  await page.getByLabel('群消息').fill('确认验收');
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await expect(page.getByText('已完成', {exact:true})).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.locator('.context-usage').last()).toContainText('8%');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole('button', {name:'群聊日志'}).click();
  const log = page.getByRole('dialog', {name:'群聊日志'});
  await expect(log.getByText('验收记录', {exact:true})).toBeVisible();
  await expect(log.getByText('已完成', {exact:true})).toBeVisible();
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
  await page.getByRole('button', { name: '选择群聊' }).click();
  await page.getByRole('button', { name: '项目协作' }).click();
  await expect(page.getByRole('heading', {name:'项目协作'})).toBeVisible();
  const previousMessages = await page.locator('article').count();
  await page.getByLabel('群消息').fill('@群管家 成员名单');
  await page.getByRole('button', {name:'发送', exact:true}).click();
  await expect(page.locator('article').last().locator('.body')).toHaveText('成员名单');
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
  page.once('dialog', d => d.accept());
  await page.getByRole('button', {name:'删除群聊'}).click();
  await expect(page.getByRole('heading', {name:'界面验收 #1%'})).toBeVisible();
  assert.deepEqual(errors, []);
});
