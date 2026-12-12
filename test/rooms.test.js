import { testMembers } from './members.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Rooms } from '../server/rooms.js';
import {markdownContract} from '../shared/guide-links.js';

test('steward Markdown files follow group and member edits without waking members', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'steward-guides-'));
  const calls = [];
  const run = async (m, prompt) => { calls.push(prompt); return {sessionId:m.id, answer:reply('已读')}; };
  const db = join(dir, 'rooms.sqlite');
  let store = new Rooms(db, run, 0);
  t.after(() => { store.db.close(); rmSync(dir, {recursive:true}); });
  const room = store.create({name:'项目协作', cwd:dir});
  assert.deepEqual(room.messages, []);
  const guide = join(dir, room.id, '群管家', '群指南.md');
  const roster = join(dir, room.id, '群管家', '群成员资料.md');
  assert.match(readFileSync(guide, 'utf8'), /项目协作/);
  assert.match(readFileSync(guide, 'utf8'), /@成员名/);
  const generated = readFileSync(guide, 'utf8');
  assert.ok(generated.includes('主要工作目录是 ' + dir));
  assert.match(generated, /与项目无关的临时文件/);
  assert.match(generated, /查看其他成员第二工作目录中的任意文件/);
  assert.match(generated, /不要修改其中的文件/);
  const retired = '也可唤醒下方群资料中列出的群管家，正文填“群资料”或“成员名单”。管家会公开答复并唤醒提问者。';
  assert.ok(!generated.includes(retired));
  store.addMember(room.id, {name:'荣荣', role:'检查文档'});
  const welcomeText = store.get(room.id).messages.at(-1).text;
  assert.equal(welcomeText, '欢迎新成员「荣荣」(检查文档)！');
  const instructions = join(dir, room.id, '荣荣', 'SECOND-AGENTS.md');
  assert.match(readFileSync(instructions, 'utf8'), /你是「项目协作」的成员「荣荣」。\n简介：检查文档/);
  assert.match(readFileSync(roster, 'utf8'), /荣荣（AI）：检查文档/);
  // An existing installation can have a personal file already delivered to the session.
  writeFileSync(instructions, '既有约定\r\n');
  const legacy = store.get(room.id);
  Object.assign(legacy.members.find(m => m.id === '荣荣'), {sessionId:'existing', sentSecondInstructions:true});
  store.save(legacy);
  writeFileSync(guide, generated.replace('《群成员资料.md》。', '《群成员资料.md》。' + retired) + '\n群内使用中文。\n');
  store.db.close();
  store = new Rooms(db, run, 0);
  const migrated = readFileSync(instructions, 'utf8');
  assert.ok(migrated.startsWith('既有约定\r\n'));
  assert.match(migrated, /你是「项目协作」的成员「荣荣」。\n简介：检查文档/);
  assert.equal(store.get(room.id).messages.length, 1);
  assert.equal(calls.length, 0);
  store.post(room.id, '@荣荣 阅读指南');
  await store.jobs.get(room.id);
  const history = JSON.parse(calls[0].split('如下：\n')[1]);
  assert.ok(calls[0].includes('SECOND-AGENTS.md 全文：\n' + migrated));
  assert.deepEqual(history[0], {seq:1, sender:'群管家', text:welcomeText});
  const before = store.get(room.id).messages.length;
  store.manageMember(room.id, '荣荣', {name:'静静', role:'复核'});
  assert.match(readFileSync(roster, 'utf8'), /静静（AI）：复核/);
  assert.doesNotMatch(readFileSync(roster, 'utf8'), /荣荣/);
  store.manageMember(room.id, '静静', {}, true);
  assert.doesNotMatch(readFileSync(roster, 'utf8'), /静静/);
  store.manageMember(room.id, '群管家', {name:'管家'});
  store.rename(room.id, '开发群');
  assert.equal(store.get('开发群').messages[0].text, welcomeText);
  const updated = readFileSync(join(dir, '开发群', '管家', '群指南.md'), 'utf8');
  assert.match(updated, /群内使用中文/);
  assert.ok(!updated.includes(retired));
  assert.match(updated, /群名：开发群/);
  assert.doesNotMatch(updated, /每轮最多回复：|群管家：/);
  const notices = store.get('开发群').messages.slice(before);
  assert.deepEqual(notices.map(m => m.author), ['群管家', '群管家', '管家', '管家']);
  assert.match(notices[0].text, /荣荣.*改名.*静静.*简介.*复核/);
  assert.match(notices[1].text, /静静.*移出/);
  assert.match(notices[2].text, /群管家.*改名.*「管家」/);
  assert.equal(notices[3].text, '群名已由「项目协作」改为「开发群」。');
  assert.deepEqual(store.rename('开发群', '开发群').messages.slice(before), notices);
  assert.ok(notices.every(m => m.memberId === m.author && m.wake_who === null));
  assert.equal(calls.length, 1);
});

test('names are Windows-safe IDs scoped to the room or to the cache', async t => {
  const { room, store } = setup(t, []);
  const create = name => store.create({name, cwd:process.cwd(), members:[{name:'开发'}]});
  const other = create('Team');
  assert.equal(other.id, 'Team');
  assert.ok(other.members.every(m => m.id && !Object.hasOwn(m, 'name')));
  for (const invalid of ['TEAM', 'aux.txt', '..', '组.', '组 ', 'a/b', 'a\\b', 'COM¹']) {
    assert.throws(() => create(invalid));
    assert.throws(() => store.rename(room.id, invalid));
  }
  store.addMember(room.id, {name:'Robin'});
  for (const invalid of ['robin', '用户', '群管家', 'NUL', 'a:b', 'a|b']) {
    assert.throws(() => store.addMember(room.id, {name:invalid}));
  }
  assert.throws(() => store.manageMember(room.id, '开发', {name:'robin'}));
  assert.equal(store.get(other.id).members[0].sessionId, null);
});

test('first wake includes the instruction file without a directory announcement, including after rename', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'named-rooms-'));
  const file = join(dir, 'named-rooms.sqlite');
  const calls = [];
  const run = async (member, prompt) => {
    calls.push({prompt, path:member.secondWorkspace, cwd:member.cwd, session:member.sessionId});
    return {sessionId:member.sessionId || 'session-' + member.id, answer:reply('收到')};
  };
  let store = new Rooms(file, run, 0);
  t.after(() => { store.db.close(); rmSync(dir, {recursive:true}); });
  for (const name of ['相亲相爱', '另一群']) store.create({name, cwd:process.cwd(), members:[{name:'荣荣'}]});
  assert.equal(calls.length, 0);
  const initial = join(dir, '相亲相爱', '荣荣');
  assert.ok(existsSync(join(dir, '相亲相爱', '用户')));
  assert.ok(existsSync(join(dir, '相亲相爱', '群管家')));
  const content = '# 独立约定\n第一行\n第二行';
  const initialProfile = readFileSync(join(initial, 'SECOND-AGENTS.md'), 'utf8');
  assert.match(initialProfile, /你是「相亲相爱」的成员「荣荣」。/);
  assert.doesNotMatch(initialProfile, /简介：/);
  writeFileSync(join(initial, 'SECOND-AGENTS.md'), content);
  const wake = async (room, name) => {
    store.post(room, '@' + name + ' 请处理');
    await store.jobs.get(room);
    return calls.at(-1);
  };
  const docs = ['群指南.md','群成员资料.md'].map((file,i) => {
    const path = join(dir,'相亲相爱','群管家',file);
    const body = readFileSync(path,'utf8') + '\n手写规则 '+i+'\n第二行';
    writeFileSync(path,body);
    return file + ' 全文：\n' + body;
  });
  const first = await wake('相亲相爱', '荣荣');
  assert.ok(first.prompt.includes(content));
  assert.ok(first.prompt.split('## 正文与文档链接')[1].split('## 工作目录')[0].split('\n').includes('要向成员传递图片、文件，能下载就保存到工作目录或者第二工作目录，用 `![说明](图片路径)` 展示；有可用的图片直链也可以直接展示。'));
  assert.ok(!first.prompt.includes(initial));
  assert.doesNotMatch(first.prompt, /你的第二工作目录|群管家公开资料目录|text 使用 Markdown/);
  assert.equal(first.prompt.split('新增群消息按时间顺序如下：')[0],
    'SECOND-AGENTS.md 全文：\n' + readFileSync(join(initial, 'SECOND-AGENTS.md'), 'utf8') + '\n' + docs.join('\n') + '\n');
  assert.ok(docs[0].includes(markdownContract));
  assert.equal(first.cwd, process.cwd());
  assert.equal(first.path, initial);
  rmSync(join(dir, '另一群', '荣荣', 'SECOND-AGENTS.md'));
  assert.ok(!(await wake('另一群', '荣荣')).prompt.includes(content));
  writeFileSync(join(dir, '另一群', '荣荣', 'SECOND-AGENTS.md'), '稍后创建的约定');
  assert.match((await wake('另一群', '荣荣')).prompt, /稍后创建的约定/);
  store.db.close();
  store = new Rooms(file, run, 0);
  const resumed = await wake('相亲相爱', '荣荣');
  assert.ok(!resumed.prompt.includes(markdownContract));
  assert.doesNotMatch(resumed.prompt, /群指南\.md 全文：|群成员资料\.md 全文：|手写规则|独立约定/);
  store.rename('相亲相爱', '新群');
  assert.match(readFileSync(join(dir, '新群', '荣荣', 'SECOND-AGENTS.md'), 'utf8'), /你是「新群」的成员「荣荣」。/);
  store.manageMember('新群', '荣荣', {name:'静静', role:'复核'});
  const moved = join(dir, '新群', '静静');
  const instructions = join(moved, 'SECOND-AGENTS.md');
  const edited = readFileSync(instructions, 'utf8');
  assert.ok(edited.startsWith(content));
  assert.match(edited, /你是「新群」的成员「静静」。\n简介：复核/);
  assert.doesNotMatch(edited, /荣荣|相亲相爱/);
  const renamed = await wake('新群', '静静');
  assert.ok(renamed.prompt.includes(edited));
  assert.equal(renamed.path, moved);
  assert.equal(renamed.session, 'session-荣荣');
  assert.ok(!renamed.prompt.includes(moved));
  store.manageMember('新群', '静静', {name:'静静', role:''});
  const cleared = readFileSync(instructions, 'utf8');
  assert.doesNotMatch(cleared, /简介：/);
  assert.ok(cleared.startsWith(content));
  assert.ok((await wake('新群', '静静')).prompt.includes(cleared));
  assert.doesNotMatch((await wake('新群', '静静')).prompt, /SECOND-AGENTS/);
  assert.equal(existsSync(initial), false);
  const former = store.manageMember('新群', '静静', {}, true).formerMembers[0];
  assert.equal(readFileSync(join(former.secondWorkspace, 'SECOND-AGENTS.md'), 'utf8'), cleared);
  store.addMember('新群', {name:'静静'});
  assert.equal(store.calls('新群', '静静').length, 0);
  assert.ok(store.calls('新群', former.logId).length > 1);
  assert.ok(!(await wake('新群', '静静')).prompt.includes(content));
});

const reply = (text, wake_who = null) => JSON.stringify({ text, wake_who });
test('pause stops a pending delivery; an in-flight reply finishes before the next delivery', async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const delivered = [];
  const store = new Rooms(':memory:', async (member, prompt) => {
    delivered.push(member.id);
    if (delivered.length === 1) {
      started.resolve();
      return {sessionId:member.id,answer:await finish.promise};
    }
    return {sessionId:member.id,answer:reply('结束')};
  }, 30);
  t.after(() => store.db.close());
  const room = store.create({name:'暂停测试',cwd:process.cwd(),members:testMembers});
  const [dev, review] = room.members;
  store.post(room.id, '@开发 开始');
  assert.equal(store.manualPause(room.id).status, 'paused');
  assert.deepEqual(delivered, []);
  store.retry(room.id);
  await started.promise;
  assert.equal(store.manualPause(room.id).pausing, true);
  finish.resolve(reply('交接', review.id));
  await store.jobs.get(room.id);
  const paused = store.get(room.id);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.target, review.id);
  assert.deepEqual(delivered, [dev.id]);
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.deepEqual(delivered, [dev.id, review.id]);
});
function setup(t, sequence, limit = 6) {
  const calls = [];
  const store = new Rooms(':memory:', async (member, prompt) => {
    calls.push({ member: { ...member }, prompt });
    const next = sequence.shift();
    if (next instanceof Error) throw next;
    assert.notEqual(next, undefined, 'unexpected CLI invocation');
    return { sessionId: member.sessionId || 'session-' + member.id,
      answer: typeof next === 'function' ? next() : next };
  }, 0);
  t.after(() => store.db.close());
  const room = store.create({ name: '测试', cwd: process.cwd(), limit, members: testMembers });
  async function post(text) {
    store.post(room.id, text);
    await store.jobs.get(room.id);
    return store.get(room.id);
  }
  return { room, store, calls, post };
}
test('new members receive only selected pre-join messages and all subsequent messages', async t => {
  const {room, store, calls, post} = setup(t, [reply('已读'),reply('收到')]);
  await post('隐藏的旧消息');
  const before = await post('选中的旧消息');
  const seq = before.messages.at(-1).seq;
  assert.throws(() => store.addMember(room.id,{name:'新人',historyMessages:[seq+1]}), /历史群消息/);
  store.addMember(room.id,{name:'新人',historyMessages:[seq]});
  store.addMember(room.id,{name:'旁听',historyMessages:[]});
  await post('@新人 @旁听 入群后的任务');
  assert.match(calls[0].prompt,/选中的旧消息/);
  assert.doesNotMatch(calls[1].prompt,/选中的旧消息/);
  for (const call of calls) {
    assert.doesNotMatch(call.prompt,/隐藏的旧消息/);
    assert.match(call.prompt,/入群后的任务/);
  }
});
test('a replacement starts fresh, archives prior calls and announces the handover', async t => {
  const {room, store, calls, post} = setup(t,[reply('旧上下文'),reply('收到')]);
  await post('@开发 接替前的任务');
  const reset = store.resetMember(room.id,'开发',{});
  const next = reset.members.find(m => m.id === '开发');
  assert.equal(next.sessionId,null);
  assert.equal(next.role,reset.formerMembers[0].role);
  assert.equal(reset.messages.at(-1).author,'群管家');
  assert.equal(store.calls(room.id,reset.formerMembers[0].logId).length,1);
  assert.equal(store.calls(room.id,next.id).length,0);
  await post('@开发 接替后的任务');
  assert.equal(calls[1].member.sessionId,null);
  assert.doesNotMatch(calls[1].prompt,/接替前的任务|旧上下文/);
  const notice=reset.messages.at(-1);
  assert.equal(notice.text,'成员「开发」已重置上下文，由新成员「开发」接替。接替成员沿用原第二工作目录。');
  assert.equal(notice.kind,'member-change');
  for(const doc of ['群指南','群成员资料']) assert.ok(calls[1].prompt.includes(doc+'.md 全文：\n# '+doc));
  const rows=JSON.parse(calls[1].prompt.split('新增群消息按时间顺序如下：\n')[1]);
  assert.deepEqual(rows.find(m=>m.seq===notice.seq),{seq:notice.seq,sender:'群管家',text:notice.text});
  assert.ok(rows.every(m=>!Object.hasOwn(m,'wake_who')));
  const renamed=store.resetMember(room.id,'开发',{name:'新开发'});
  assert.equal(renamed.messages.at(-1).text,'成员「开发」已重置上下文，由新成员「新开发」接替。接替成员沿用原第二工作目录。');
});
test('group notes, targeted delivery, handoff and independent resume', async t => {
  const { room, calls, post } = setup(t, [() => reply('请求核对', room.members[1].id), reply('已核对'), reply('结束')]);
  await post('第一条共享要求');
  assert.equal(calls.length, 0);
  await post('@开发 开工');
  assert.match(calls[1].prompt, /第一条共享要求/);
  assert.match(calls[1].prompt, /请求核对/);
  const result = await post('@开发 看结论');
  assert.match(calls[2].prompt, /已核对/);
  assert.doesNotMatch(calls[2].prompt, /第一条共享要求/);
  assert.equal(calls[2].member.sessionId, result.members[0].sessionId);
  assert.notEqual(result.members[0].sessionId, result.members[1].sessionId);
  assert.equal(result.messages.length, 7);
});
test('stored mentions route the turn; actual AI history retains visible mentions without wake IDs', async t => {
  const markdown = ['代码示例：', '```text', '@评审', '```'].join('\n');
  const { room, post, calls } = setup(t, [reply(markdown), reply('收到')]);
  const result = await post('@开发 请联系 a@example.com\n保留这行');
  const first = result.messages[1];
  assert.equal(first.text, '@开发 请联系 a@example.com\n保留这行');
  assert.equal(first.wake_who, room.members[0].id);
  assert.equal(Object.hasOwn(first, 'to'), false);
  assert.equal(first.author, 'user');
  assert.equal(first.memberId, '用户');
  assert.ok(Number.isFinite(Date.parse(first.at)));
  assert.deepEqual(JSON.parse(calls[0].prompt.split('如下：\n')[1]), [
    {seq:1, sender:'群管家', text:result.messages[0].text},
    {seq:2, sender:'用户', text:first.text}
  ]);
  assert.equal(result.messages[2].text, markdown);
  assert.equal(result.messages[2].wake_who, null);
  assert.equal(calls.length, 1);
  const ping = await post('@开发');
  assert.equal(ping.messages[3].text, '@开发');
  assert.equal(ping.messages[3].wake_who, room.members[0].id);
});
test('AI sees the sender name at posting time rather than the current profile', async t => {
  const {room, store, calls, post} = setup(t, [reply('收到')]);
  await post('改名前的发言');
  store.manageMember(room.id, '用户', {name:'小林'});
  await post('@开发 改名后的发言');
  const messages = JSON.parse(calls[0].prompt.split('如下：\n')[1]);
  assert.equal(messages.find(m => m.text === '改名前的发言').sender, '用户');
  assert.equal(messages.find(m => m.text === '@开发 改名后的发言').sender, '小林');
});
test('invalid format gets one repair in original session', async t => {
  const { post, calls } = setup(t, ['', reply('修正')]);
  const result = await post('@开发 一条');
  assert.equal(result.messages.length, 3);
  assert.ok(calls[1].member.sessionId);
});
test('model edits preserve sessions and record the per-call selection', async t => {
  const { room, store, post, calls } = setup(t, ['', reply('确认'), reply('完成')]);
  const dev = store.get(room.id).members[0];
  for (const provider of ['claude', 'unknown'])
    assert.throws(() => store.addMember(room.id, {name:'测试',role:'测试',provider}), /尚未接入/);
  store.setModel(room.id, dev.id, 'model-a');
  await post('@开发 开始');
  store.setModel(room.id, dev.id, '');
  await post('@开发 继续');
  assert.deepEqual(calls.map(c => c.member.model), ['model-a', 'model-a', '']);
  assert.equal(calls[0].member.sessionId, null);
  assert.ok(calls.slice(1).every(c => c.member.sessionId === 'session-' + dev.id));
  assert.deepEqual(store.calls(room.id, dev.id).map(c => c.model), ['model-a', 'model-a', '']);
  assert.equal(store.get(room.id).members[1].model, '');
});
test('two invalid replies pause with one notice', async t => {
  const { post, calls } = setup(t, ['', '  ']);
  const result = await post('@开发 开工');
  assert.equal(calls.length, 2);
  assert.equal(result.status, 'paused');
  assert.equal(result.messages[2].author, 'system');
});
test('invalid target correction survives a CLI error and keeps the original body', async t => {
  const { post, store, room, calls } = setup(t, [reply('第一次正文', 'missing'), new Error('中断'), '{"wake_who":null}']);
  const paused = await post('@开发 回复');
  assert.equal(paused.status, 'paused');
  store.retry(room.id);
  await store.jobs.get(room.id);
  const result = store.get(room.id);
  assert.match(calls[2].prompt, /目标不存在/);
  assert.equal(result.messages.filter(m => m.text === '第一次正文').length, 1);
  assert.equal(result.status, 'idle');
});
test('unresolved handoff publishes original text once and stops', async t => {
  const { post } = setup(t, [reply('保留正文', 'unknown'), '{}']);
  const result = await post('@开发 回复');
  assert.equal(result.messages[2].failed, true);
  assert.equal(result.messages[2].text, '保留正文');
  assert.equal(result.target, null);
  assert.equal(result.status, 'paused');
});
test('round limit keeps the intended recipient for continuation', async t => {
  const { room, post, store } = setup(t, [() => reply('交接', room.members[1].id), reply('结束')], 1);
  assert.equal((await post('@开发 回复')).status, 'paused');
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.equal(store.get(room.id).messages.at(-1).author, '评审');
});
test('failed CLI leaves messages unread so the user can retry', async t => {
  const { post, calls, store, room } = setup(t, [new Error('CLI 退出'), reply('恢复')]);
  const result = await post('@开发 带上编号 1234');
  assert.equal(result.members[0].cursor, 0);
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.match(calls[1].prompt, /编号 1234/);
});
test('reject unknown member, duplicate names, and concurrent sends', async t => {
  const { store, room } = setup(t, [reply('完成')]);
  assert.throws(() => store.post(room.id, '@不存在 嗨'));
  assert.throws(() => store.addMember(room.id, {name:'开发',role:'开发'}));
  store.post(room.id, '@开发 处理');
  assert.throws(() => store.post(room.id, '@评审 处理'));
  await store.jobs.get(room.id);
  assert.equal(store.get(room.id).messages.length, 3);
});
test('the steward welcomes a new member publicly without waking anyone', async t => {
  const { room, store, calls, post } = setup(t, [reply('已接收')]);
  await post('入群之前的群消息');
  const added = store.addMember(room.id, {name:'文档', role:'维护使用手册'});
  const welcome = added.messages.at(-1);
  assert.equal(welcome.memberId, '群管家');
  assert.equal(welcome.text, '欢迎新成员「文档」(维护使用手册)！');
  assert.equal(welcome.wake_who, null);
  assert.equal(added.status, 'idle');
  assert.equal(calls.length, 0);
  assert.deepEqual(store.calls(room.id, '文档'), []);
  await post('@文档 帮忙');
  assert.ok(calls[0].prompt.includes('新增群消息按时间顺序如下：'));
  assert.match(calls[0].prompt, /入群之前的群消息/);
  assert.ok(calls[0].prompt.includes(welcome.text));
  assert.doesNotMatch(calls[0].prompt, /群管家公开资料目录|text 使用 Markdown/);
  assert.match(calls[0].prompt, /维护使用手册/);
  assert.deepEqual(store.calls(room.id, '文档').map(c => c.phase), ['reply']);
  assert.equal(store.addMember(room.id,{name:'静静'}).messages.at(-1).text, '欢迎新成员「静静」！');
});
test('AI can address the human even at the turn limit; an unprefixed message stays in the group', async t => {
  const { store, room, post, calls } = setup(t, [reply('请决定', '用户'), reply('已收到')], 1);
  const dev = room.members[0];
  const waiting = await post({ text:'开始', wake_who:dev.id });
  assert.equal(waiting.status, 'idle');
  assert.equal(waiting.replyTo, null);
  assert.deepEqual(waiting.messages.slice(1).map(m => [m.memberId, m.wake_who]), [['用户', dev.id], [dev.id, '用户']]);
  const done = await post('同意');
  assert.equal(done.messages[3].wake_who, null);
  assert.equal(done.status, 'idle');
  assert.equal(calls.length, 1);
  assert.ok(calls.every(c => c.member.kind === 'ai'));
});
test('explicit human reply can redirect or end the pending handoff', async t => {
  const { room, post } = setup(t, [reply('请确认', '用户'), reply('请决定', '用户')]);
  await post('@开发 开始');
  const redirected = await post('@评审 核对');
  assert.equal(redirected.messages.at(-1).memberId, room.members[1].id);
  const ended = await post({text:'结束', wake_who:null});
  assert.equal(ended.status, 'idle');
  assert.equal(ended.messages.at(-1).wake_who, null);
});
test('direct human and AI mentions of the steward do not produce replies or wake the sender', async t => {
  const {room, store, post, calls} = setup(t, [reply('群资料', '管家')]);
  store.manageMember(room.id, '群管家', {name:'管家'});
  const direct = await post('@管家 成员名单');
  assert.equal(direct.status, 'idle');
  assert.equal(direct.messages.at(-1).memberId, '用户');
  assert.equal(direct.messages.length, 3);
  assert.equal(calls.length, 0);
  const fromAI = await post('@开发 请查询');
  assert.equal(fromAI.status, 'idle');
  assert.equal(fromAI.messages.length, 5);
  assert.equal(fromAI.messages.at(-1).memberId, '开发');
  assert.equal(calls.length, 1);
});
test('a returning member reads profile and removal announcements on the next wake', async t => {
  const {room, store, calls, post} = setup(t, [reply('收到'), reply('已读')]);
  const before = await post('@开发 开始');
  const edit = role => store.manageMember(room.id, '评审', {name:'评审', role});
  edit('检查文档');
  edit(' 检查文档 ');
  edit('');
  store.manageMember(room.id, '评审', {name:'复核'});
  const removed = store.manageMember(room.id, '复核', {}, true);
  const notices = removed.messages.slice(before.messages.length);
  assert.equal(notices.length, 4);
  assert.match(notices[0].text, /评审.*简介.*检查文档/);
  assert.match(notices[1].text, /评审.*简介.*清空/);
  assert.match(notices[2].text, /评审.*改名.*复核/);
  assert.match(notices[3].text, /复核.*移出/);
  assert.equal(calls.length, 1);
  await post('@开发 继续');
  const unread = JSON.parse(calls[1].prompt.split('如下：\n')[1]);
  assert.deepEqual(unread.slice(0, -1), notices.map(({seq, memberId, text}) =>
    ({seq, sender:memberId, text})));
});
test('profile and room edits preserve history and removal clears pending handoffs', async t => {
  const {room, store, calls, post} = setup(t, [reply('需要确认', '用户'), reply('请决定', '用户')]);
  const dev = room.members[0];
  await post('@开发 开始');
  room.id = store.rename(room.id, '新群名').id;
  assert.throws(() => store.manageMember(room.id, dev.id, {name:'群管家',role:'验证'}));
  store.manageMember(room.id, dev.id, {name:'验证员',role:'验证变更'});
  const plain = await post('继续');
  assert.equal(plain.messages.at(-1).wake_who, null);
  assert.equal(calls.length, 1);
  const next = await post('@验证员 继续');
  const unread = JSON.parse(calls[1].prompt.split('如下：\n')[1]);
  assert.equal(unread[0].text, '群名已由「测试」改为「新群名」。');
  assert.match(calls[1].prompt, /新群名.*验证员.*验证变更/s);
  assert.equal(next.messages[1].wake_who, '开发');
  assert.equal(next.messages[2].author, '开发');
  assert.equal(next.messages.at(-1).author, '验证员');
  const removed = store.manageMember(room.id, '验证员', {}, true);
  assert.equal(removed.status, 'idle');
  assert.equal(removed.replyTo, null);
  assert.equal(removed.formerMembers[0].id, '验证员');
  assert.throws(() => store.post(room.id, '@验证员 继续'));
  assert.ok(store.calls(room.id,removed.formerMembers[0].logId).length);
  await store.deleteRoom(room.id);
  assert.deepEqual(store.calls(room.id,dev.id), []);
  assert.throws(() => store.get(room.id));
});

test('multiple mentions are deduplicated and queued across a pause', async t => {
  const {room, store, post, calls} = setup(t, [reply('开发完成'),reply('评审完成')],1);
  const paused = await post('@开发 @评审 @开发 请检查正文中的 @评审');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.target, room.members[1].id);
  assert.equal(paused.messages[1].text, '@开发 @评审 @开发 请检查正文中的 @评审');
  assert.deepEqual(paused.messages[1].wake_who, room.members.slice(0, 2).map(m => m.id));
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.deepEqual(calls.map(c => c.member.id), ['开发','评审']);
  assert.match(calls[1].prompt, /本次点名来自消息 #2/);
});
test('all excludes the sender and steward and preserves queued AI handoffs', async t => {
  const {room, post, calls} = setup(t, [() => reply('请复核',[room.members[1].id,'用户']),reply('已读并复核')]);
  const result = await post('@全体成员 进度');
  assert.deepEqual(result.messages[1].wake_who, ['开发','评审']);
  assert.deepEqual(calls.map(c => c.member.id), ['开发','评审']);
  assert.match(calls[1].prompt, /合并回应这些点名：#2、#3/);
  assert.equal(result.status,'idle');
});
test('overlapping direct and group mentions produce one reply; a later mention still runs', async t => {
  const {room, post, calls} = setup(t, [
    () => reply('你想吃什么？', room.members[1].id),
    () => reply('拿铁和蛋糕', room.members[0].id),
    () => reply('还需要别的吗？', room.members[1].id),
    reply('不用了')
  ]);
  const result = await post('@开发 @评审 想吃什么？');
  assert.deepEqual(calls.map(c => c.member.id), ['开发','评审','开发','评审']);
  assert.deepEqual(result.messages.slice(2).map(m => m.text), ['你想吃什么？','拿铁和蛋糕','还需要别的吗？','不用了']);
});
test('resuming an already answered delivery from an older queue skips the model call', async t => {
  const {room, store, post, calls} = setup(t, [reply('已处理')]);
  const done = await post('@开发 请确认');
  Object.assign(done, {status:'paused', target:room.members[0].id, deliverySeq:1});
  store.save(done);
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.equal(calls.length, 1);
  assert.equal(store.get(room.id).status, 'idle');
});

test('optional Codex cleanup deletes only proven, room-exclusive fresh outputs; partial failure is retryable',async t=>{
  const uid=n=>'10223344-5566-4788-9aab-'+n.toString(16).padStart(12,'0');
  const data=mkdtempSync(join(tmpdir(),'room-delete-fixture-'));
  const attempts=[];let fail=true;
  const store=new Rooms(join(data,'fixture.sqlite'),undefined,0,async id=>{
    attempts.push(id);if(fail && id===uid(2)) throw new Error('fixture unavailable');
  });
  t.after(()=>{store.db.close();rmSync(data,{recursive:true,force:true});});
  const room=store.create({name:'要删除',cwd:data,members:[{name:'现任'},{name:'前任'}]});
  const other=store.create({name:'保留',cwd:data,members:[{name:'其他'}]});
  const record=(r,member,input,out,provider='codex')=>store.db.prepare(
    "INSERT INTO member_calls(roomId,memberId,phase,started,status,inputSession,outputSession,prompt,provider) VALUES(?,?,'reply','now','completed',?,?,'',?)"
  ).run(r.id,member,input,out,provider);
  for (const [name,id] of [['现任',1],['前任',2],['前任',3],['现任',4]]) record(room,name,null,uid(id));
  record(room,'现任',uid(5),uid(5)); // resume-only is not proof of creation
  record(room,'现任',null,uid(6),'other-provider');
  record(room,'现任',null,'../../other');
  record(other,'其他',uid(4),uid(4));
  room.members[0].sessionId=uid(1);room.members[1].sessionId=uid(2);store.save(room);
  store.manageMember(room.id,'前任',{},true);
  await assert.rejects(store.deleteRoom(room.id,{deleteCodexSessions:true}),/本群尚未删除/);
  assert.equal(store.get(room.id).members[0].sessionId,null);
  assert.deepEqual(attempts,[uid(1),uid(2)]);
  fail=false;
  await store.deleteRoom(room.id,{deleteCodexSessions:true});
  assert.deepEqual(attempts,[uid(1),uid(2),uid(2),uid(3)]);
  assert.equal(store.get(other.id).id,other.id);
  for(const option of [{},{deleteCodexSessions:false},{deleteCodexSessions:'true'}]){
    const retained=store.create({name:'默认保留',cwd:data});
    record(retained,'历史成员',null,uid(100));
    await store.deleteRoom(retained.id,option);
  }
  assert.equal(attempts.length,4);
});

test('archiving cannot move another room’s primary workspace', async t=>{
  const data=mkdtempSync(join(tmpdir(),'room-archive-guard-'));
  const store=new Rooms(join(data,'rooms.sqlite'));
  t.after(()=>{store.db.close();rmSync(data,{recursive:true,force:true});});
  store.create({name:'保留目录',cwd:data});
  store.create({name:'使用者',cwd:join(data,'保留目录','群管家')});
  await assert.rejects(store.deleteRoom('保留目录'),/主要工作目录/);
  assert.ok(existsSync(join(data,'保留目录','群管家','群指南.md')));
});

test('a confirmed missing session pauses, then explicit retry replays history, never duplicates published messages',async t=>{
  const {createAgentRegistry}=await import('../server/agents.js');
  const inputs=[];
  const registry=createAgentRegistry([{id:'fixture',name:'Fixture',features:{resume:true,permissions:true},async run(member,prompt){
    inputs.push({session:member.sessionId,prompt});
    if(inputs.length===2) throw Object.assign(new Error('missing'),{code:'SESSION_NOT_FOUND'});
    return {sessionId:'thread:'+inputs.length,sessionCreated:true,answer:reply('答复'+inputs.length)};
  }}]);
  const store=new Rooms(':memory:',undefined,0,undefined,registry);t.after(()=>store.db.close());
  const room=store.create({name:'会话恢复',cwd:process.cwd(),members:[{name:'甲',provider:'fixture'}]});
  const send=async text=>{store.post(room.id,'@甲 '+text);await store.jobs.get(room.id);};
  await send('第一条');await send('第二条');
  assert.equal(inputs.length,2);assert.equal(store.get(room.id).status,'paused');
  store.retry(room.id);await store.jobs.get(room.id);
  assert.deepEqual(inputs.map(x=>x.session),[null,'thread:1',null]);
  for(const doc of ['群指南.md 全文：','群成员资料.md 全文：']) assert.deepEqual(inputs.map(i=>i.prompt.includes(doc)),[true,false,true]);
  for(const text of ['第一条','第二条','答复1'])assert.ok(inputs[2].prompt.includes(text));
  assert.deepEqual(store.get(room.id).messages.filter(m=>m.author==='甲').map(m=>m.text),['答复1','答复3']);
  const calls=store.calls(room.id,'甲');
  assert.equal(calls[2].sourceCallId,calls[1].id);assert.equal(calls[2].replacesSession,'thread:1');
});

test('repair metrics are separate from the original published reply context',async t=>{
  const metrics=n=>({used:n,capacity:100});
  const seq=[{sessionId:'s',context:metrics(11),usage:{input:9,output:2},answer:reply('原始正文','不存在')},
    {sessionId:'s',context:metrics(33),usage:{input:30,output:3},answer:'{"wake_who":null}'}];
  const store=new Rooms(':memory:',async()=>seq.shift(),0);t.after(()=>store.db.close());
  const room=store.create({name:'指标',cwd:process.cwd(),members:[{name:'甲'}]});
  store.post(room.id,'@甲 运行');await store.jobs.get(room.id);
  const [original,repair]=store.calls(room.id,'甲');
  const published=store.get(room.id).messages.at(-1);
  assert.deepEqual(published.context,metrics(11));assert.equal(published.sourceCallId,original.id);
  assert.deepEqual(original.context,metrics(11));assert.deepEqual(repair.context,metrics(33));
  assert.equal(repair.usage.output,3);assert.equal(repair.sourceCallId,original.id);
});

test('agent cleanup accepts opaque owned session IDs, keeps legacy opt-in Codex-only and protects other scopes',async t=>{
  const {createAgentRegistry}=await import('../server/agents.js');const removed=[];
  let created=true,scope='home-one',serial=0;
  const adapter={id:'example',name:'Example',features:{resume:true,permissions:true},sessions:{
    scope:()=>scope,normalize:x=>typeof x==='string' && x.startsWith('thread:') ? x : null,
    remove:async id=>removed.push(id)},async run(){
      return {sessionId:'thread:'+ ++serial,sessionCreated:created,answer:reply('ok')};
    }};
  const store=new Rooms(':memory:',undefined,0,undefined,createAgentRegistry([adapter]));t.after(()=>store.db.close());
  const create=async name=>{
    const room=store.create({name,cwd:process.cwd(),members:[{name:'甲',provider:'example'}]});
    store.post(name,'@甲 去');await store.jobs.get(name);
    return store.get(room.id);
  };
  await create('兼容');await store.deleteRoom('兼容',{deleteCodexSessions:true});
  await create('来源明确');store.manageMember('来源明确','甲',{},true);
  await store.deleteRoom('来源明确',{deleteAgentSessions:true});
  created=false;await create('来源不明');await store.deleteRoom('来源不明',{deleteAgentSessions:true});
  created=true;await create('不同账号');scope='home-two';
  await store.deleteRoom('不同账号',{deleteAgentSessions:true});
  assert.deepEqual(removed,['thread:2']);
});

test('unsupported permission isolation never silently weakens a member policy',async t=>{
  const {createAgentRegistry}=await import('../server/agents.js');
  let ran=false;
  const registry=createAgentRegistry([{id:'unrestricted',name:'Local',async run(){ran=true;return {sessionId:'ok',answer:reply('OK')};}}]);
  const store=new Rooms(':memory:',undefined,0,undefined,registry);t.after(()=>store.db.close());
  store.create({name:'权限',cwd:process.cwd()});
  store.setDefaultPermission('权限','danger-full-access');
  const input={name:'甲',provider:'unrestricted'};
  assert.throws(()=>store.addMember('权限',input),/明确选择/);
  assert.throws(()=>store.addMember('权限',{...input,permission:'read-only'}),/权限隔离/);
  const room=store.addMember('权限',{...input,permission:'danger-full-access'});
  const member=room.members.find(m=>m.id==='甲');
  member.permission='workspace-write';store.save(room); // capability removed after member creation
  store.post('权限','@甲 运行');await store.jobs.get('权限');
  assert.equal(ran,false);assert.equal(store.get('权限').status,'paused');
});

test('DSH format retry clears the first draft and wakes the recipient only after publication',async t=>{
  let turns=0;
  const roomName='流式群';
  const store=new Rooms(':memory:',async (member,prompt,options)=>{
    turns++;
    assert.equal(options.promptTimeoutMs,420000);
    if (turns===1) {
      options.onPreview('待纠正');
      assert.equal(store.previews.get(roomName).text,'待纠正');
      return {sessionId:'first',answer:''};
    }
    if (turns===2) {
      assert.equal(store.previews.has(roomName),false);
      options.onPreview('已校正');
      assert.equal(store.get(roomName).target,'前台');
      assert.ok(!store.get(roomName).messages.some(m=>m.text==='已校正'));
      return {sessionId:'first',answer:reply('已校正','后勤')};
    }
    assert.equal(member.id,'后勤');
    assert.equal(store.previews.has(roomName),false);
    assert.equal(store.get(roomName).messages.filter(m=>m.text==='已校正').length,1);
    return {sessionId:'second',answer:reply('收到')};
  },0);
  t.after(()=>store.db.close());
  store.create({name:roomName,cwd:process.cwd(),members:['前台','后勤'].map(name=>({name,provider:'dsh',permission:'danger-full-access'}))});
  store.updateSettings(roomName,{dshPromptTimeoutMinutes:7});
  store.post(roomName,'@前台 开始');
  await store.jobs.get(roomName);
  assert.equal(turns,3);
  assert.equal(store.get(roomName).status,'idle');
});

test('plain Markdown replies route only edge mentions and preserve the full text',async t=>{
  const handoff='**已完成**。请检查。 @评审';
  const review='@用户 请确认，正文里的 @开发 仅作说明。';
  const {post,calls}=setup(t,[handoff,review]);
  const room=await post('@开发 请开始');
  assert.equal(calls.length,2);
  assert.deepEqual(room.messages.slice(-3).map(m=>[m.text,m.wake_who]),[
    ['@开发 请开始','开发'],[handoff,'评审'],[review,'用户']
  ]);
  assert.equal(room.status,'idle');
});

test('a stateless member receives current room guides on every fresh invocation',async t=>{
  const {createAgentRegistry}=await import('../server/agents.js');
  const prompts=[];
  const registry=createAgentRegistry([{id:'once',name:'Once',features:{permissions:true},
    async run(_,prompt){prompts.push(prompt);return {answer:'完成'};}}]);
  const store=new Rooms(':memory:',undefined,0,undefined,registry);t.after(()=>store.db.close());
  const room=store.create({name:'无状态群',cwd:process.cwd(),members:[{name:'甲',provider:'once'}]});
  for(const task of ['第一轮','第二轮']) {
    store.post(room.id,'@甲 '+task);await store.jobs.get(room.id);
  }
  assert.equal(prompts.length,2);
  for(const prompt of prompts) for(const file of ['群指南.md','群成员资料.md'])
    assert.equal(prompt.split(file+' 全文：\n').length,2);
});

test('forced interrupt is exact per call, discards late results, ends relay and allows fresh messages',async t=>{
  const turns=[];
  const roomId='打断测试';
  let started;
  const store=new Rooms(':memory:',async (member,prompt,options)=>{
    turns.push(member.id);
    if (turns.length>2) return {sessionId:'fresh',answer:'新的回复'};
    started(options);
    await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));
    options.onPreview('过期预览');
    return {sessionId:'ignore-late',answer:'不应发布 @乙'};
  },0);
  t.after(()=>store.db.close());
  store.create({name:roomId,cwd:process.cwd(),members:['甲','乙'].map(name=>({name,provider:'dsh',permission:'danger-full-access'}))});
  let stale;
  for (const withText of [false,true]) {
    const begun=new Promise(resolve=>{started=resolve});
    store.post(roomId,'@甲 @乙 开始');
    const job=store.jobs.get(roomId); const options=await begun;
    const current=store.view(roomId).activeReply;
    assert.equal(current.memberId,'甲'); assert.ok(current.runId);
    if (stale) assert.throws(()=>store.interrupt(roomId,stale),/不支持打断/);
    assert.throws(()=>store.interrupt(roomId,{...current,memberId:'乙'}),/不支持打断/);
    assert.equal(options.signal.aborted,false);
    if(withText) {options.onPreview('半句');assert.equal(store.previews.get(roomId).text,'半句');}
    assert.equal(store.interrupt(roomId,current).activeReply.interrupting,true);
    assert.equal(store.previews.has(roomId),false);
    await job;
    assert.throws(()=>store.interrupt(roomId,current),/不支持打断/);
    const room=store.view(roomId);
    assert.equal(room.status,'idle');assert.equal(room.target,null);assert.deepEqual(room.queue,[]);
    assert.equal(room.activeReply,undefined);
    assert.equal(room.members.find(m=>m.id==='甲').cursor,0);
    assert.ok(!room.messages.some(m=>m.author==='甲'||m.author==='乙'));
    assert.equal(store.calls(roomId,'甲').at(-1).status,'cancelled');
    assert.equal(store.calls(roomId,'甲').at(-1).answer,null);
    assert.equal(store.previews.has(roomId),false);stale=current;
  }
  store.post(roomId,'普通消息');store.post(roomId,'@乙 新工作');await store.jobs.get(roomId);
  assert.deepEqual(turns,['甲','甲','乙']);assert.equal(store.get(roomId).messages.at(-1).text,'新的回复');
});

test('群聊设置可单独修改每轮最多回复数', t => {
  const store = new Rooms(':memory:', async () => {});
  t.after(() => store.db.close());
  const {id} = store.create({name:'上限测试', cwd:process.cwd()});
  for (const limit of [1,30]) {
    store.updateSettings(id,{limit});
    assert.equal(store.get(id).limit,limit);
  }
  for (const limit of [0,31,1.5,null]) assert.throws(()=>store.updateSettings(id,{limit}),/每轮回复上限/);
  store.updateSettings(id,{dshPromptTimeoutMinutes:7});
  assert.equal(store.get(id).limit,30);
});
