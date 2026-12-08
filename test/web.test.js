import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

test('create a room, persist a note, add a member and mention them on mobile', async t => {
  const data = await mkdtemp(join(tmpdir(), 'ai-chat-web-'));
  const server = spawn(process.execPath, ['--input-type=module', '-e', [
    "import { start } from './server/main.js';",
    "start(async (member, prompt) => {",
    "  const init = prompt.startsWith('入群初始化');",
    "  const done = prompt.includes('确认验收');",
    "  const answer = { text: init ? '已就绪' : done ? '已完成' : '请确认结果', handoff_to: init || done ? null : 'user' };",
    "  return { sessionId: member.id, context:{used:800,capacity:10000}, answer: JSON.stringify(answer) };",
    "});"
  ].join('\n')], {
    env: { ...process.env, PORT: '0', CHAT_ROOM_DATA: data }, windowsHide: true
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
  await page.getByLabel('群聊名称').fill('界面验收');
  await page.getByRole('button', { name: '创建群聊' }).click();
  await expect(page.getByRole('heading', {name:'界面验收'})).toBeVisible();
  await expect(page.getByRole('button', {name:'添加首位 AI 成员'})).toBeVisible();
  await expect(page.getByTitle('点名开发')).toHaveCount(0);
  await page.getByLabel('群消息').fill('验收记录');
  await page.getByRole('button', { name: '发送', exact:true }).click();
  await expect(page.getByText('验收记录', { exact:true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('验收记录', { exact:true })).toBeVisible();
  await page.getByRole('button', { name: '添加成员' }).click();
  await page.getByLabel('成员名称').fill('测试');
  await expect(page.getByLabel('Agent 类型').locator('option[value="claude"]')).toBeDisabled();
  await page.getByLabel('模型', {exact:true}).selectOption('@custom');
  await page.getByLabel('模型 ID').fill('model-before');
  await page.getByLabel('职责').fill('验证边界条件');
  await page.getByRole('dialog').getByRole('button', { name: '添加成员' }).click();
  await page.setViewportSize({ width:390, height:844 });
  await page.getByRole('button', { name: '查看群成员' }).click();
  await page.getByRole('button', {name:'修改测试的模型'}).click();
  await expect(page.getByLabel('模型', {exact:true})).toHaveValue('model-before');
  await page.getByLabel('模型', {exact:true}).selectOption('@custom');
  await page.getByLabel('模型 ID').fill('model-after');
  await page.getByRole('button', {name:'保存模型'}).click();
  await page.getByRole('button', { name: '查看群成员' }).click();
  await page.getByRole('dialog').getByTitle('点名测试').click();
  await expect(page.getByLabel('群消息')).toHaveValue('@测试 ');
  await page.getByLabel('群消息').fill('@测');
  await page.getByRole('option', {name:'@测试'}).click();
  await expect(page.getByLabel('群消息')).toHaveValue('@测试 ');
  await page.getByLabel('群消息').pressSequentially('@all');
  await expect(page.getByRole('option', {name:/@all/})).toBeVisible();
  await page.getByLabel('群消息').fill('@测试 请核对');
  await page.getByRole('button', { name: '发送', exact:true }).click();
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
  await log.locator('summary').filter({hasText:'群聊回复'}).last().click();
  await expect(log.locator('details[open] pre').first()).toContainText('确认验收');
  await expect(log.locator('details[open] pre').last()).toContainText('已完成');
  await expect(log.locator('details[open]')).toContainText('codex / model-after');
  await log.getByRole('button', {name:'关闭'}).click();
  await page.getByRole('button', { name: '选择群聊' }).click();
  await page.getByRole('button', { name: '项目协作' }).click();
  await expect(page.getByRole('heading', {name:'项目协作'})).toBeVisible();
  await page.getByLabel('群消息').fill('@群管家 成员名单');
  await page.getByRole('button', {name:'发送', exact:true}).click();
  await expect(page.getByRole('button', {name:'暂停对话'})).toBeVisible();
  await page.getByRole('button', {name:'暂停对话'}).click();
  await page.getByRole('button', {name:'继续本轮接力'}).click();
  await expect(page.locator('.body').filter({hasText:'成员名单：'})).toContainText('room-steward', {timeout:8000});
  await expect(page.getByRole('button', {name:'暂停对话'})).toHaveCount(0);
  await page.getByRole('button', {name:'查看群成员'}).click();
  await expect(page.getByRole('dialog').locator('.member').first()).toHaveAttribute('title','点名群管家');
  await page.getByRole('dialog').getByRole('button', {name:'群聊设置'}).click();
  await page.getByLabel('群聊名称').fill('新群名');
  await page.getByRole('button', {name:'保存更改'}).click();
  await expect(page.getByRole('heading', {name:'新群名'})).toBeVisible();
  await page.getByRole('button', {name:'查看群成员'}).click();
  await page.getByRole('dialog').getByRole('button', {name:'群聊设置'}).click();
  page.once('dialog', d => d.accept());
  await page.getByRole('button', {name:'删除群聊'}).click();
  await expect(page.getByRole('heading', {name:'界面验收'})).toBeVisible();
  assert.deepEqual(errors, []);
});
