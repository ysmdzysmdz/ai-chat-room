import { testMembers } from './members.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Rooms } from '../server/rooms.js';

const reply = (text, handoff_to = null) => JSON.stringify({ text, handoff_to });
test('pause stops a pending delivery; an in-flight reply finishes before the next delivery', async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const delivered = [];
  const store = new Rooms(':memory:', async (member, prompt) => {
    if (prompt.startsWith('入群初始化')) return {sessionId:member.id,answer:reply('已就绪')};
    delivered.push(member.id);
    if (delivered.length === 1) {
      started.resolve();
      return {sessionId:member.id,answer:await finish.promise};
    }
    return {sessionId:member.id,answer:reply('结束')};
  }, 30);
  t.after(() => store.db.close());
  const room = store.create({name:'暂停测试',cwd:process.cwd(),members:testMembers});
  await Promise.all(store.introductions.values());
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
  const joins = [];
  const store = new Rooms(':memory:', async (member, prompt) => {
    if (prompt.startsWith('入群初始化')) {
      joins.push({ member, prompt });
      return { sessionId: member.sessionId || 'session-' + member.id, answer: reply('已就绪') };
    }
    calls.push({ member: { ...member }, prompt });
    const next = sequence.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, 'unexpected CLI invocation');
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
  return { room, store, calls, joins, post };
}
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
  assert.equal(result.messages.length, 6);
});
test('invalid format gets one repair in original session', async t => {
  const { post, calls } = setup(t, ['plain text', reply('修正')]);
  const result = await post('@开发 一条');
  assert.equal(result.messages.length, 2);
  assert.ok(calls[1].member.sessionId);
});
test('model edits preserve sessions and record the per-call selection', async t => {
  const { room, store, post, calls } = setup(t, ['invalid', reply('确认'), reply('完成')]);
  await Promise.all(store.introductions.values());
  const dev = store.get(room.id).members[0];
  for (const provider of ['claude', 'dsh', 'unknown'])
    assert.throws(() => store.addMember(room.id, {name:'测试',role:'测试',provider}), /尚未接入/);
  store.setModel(room.id, dev.id, 'model-a');
  await post('@开发 开始');
  store.setModel(room.id, dev.id, '');
  await post('@开发 继续');
  assert.deepEqual(calls.map(c => c.member.model), ['model-a', 'model-a', '']);
  assert.ok(calls.every(c => c.member.sessionId === dev.sessionId));
  assert.deepEqual(store.calls(room.id, dev.id).map(c => c.model), ['', 'model-a', 'model-a', '']);
  assert.equal(store.get(room.id).members[1].model, '');
});
test('two invalid replies pause with one notice', async t => {
  const { post, calls } = setup(t, ['{}', '{"text":"缺字段"}']);
  const result = await post('@开发 开工');
  assert.equal(calls.length, 2);
  assert.equal(result.status, 'paused');
  assert.equal(result.messages[1].author, 'system');
});
test('invalid target correction survives a CLI error and keeps the original body', async t => {
  const { post, store, room, calls } = setup(t, [reply('第一次正文', 'missing'), new Error('中断'), '{"handoff_to":null}']);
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
  assert.equal(result.messages[1].failed, true);
  assert.equal(result.messages[1].text, '保留正文');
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
  assert.equal(store.get(room.id).messages.length, 2);
});
test('private join includes rules, roles and the human; members can mention the steward to request current room and roster', async t => {
  const { room, store, calls, joins, post } = setup(t, [reply('成员名单','room-steward'), reply('群资料','room-steward'), reply('已接收')]);
  await Promise.all(store.introductions.values());
  assert.equal(joins.length, 2);
  for (const { prompt } of joins) {
    for (const { id, role } of room.members) {
      assert.ok(prompt.includes(id));
      if (role) assert.ok(prompt.includes(role));
    }
    assert.match(prompt, /handoff_to/);
  }
  assert.ok(store.get(room.id).members.filter(m => m.kind === 'ai').every(m => m.sessionId));
  store.addMember(room.id, { name:'文档', role:'维护使用手册' });
  await Promise.all(store.introductions.values());
  assert.equal(joins.length, 3);
  assert.equal(store.get(room.id).messages.length, 0);
  await post('@开发 帮忙');
  assert.doesNotMatch(calls[0].prompt, /职责|维护使用手册|私下查询/);
  assert.match(calls[1].prompt, /维护使用手册/);
  assert.match(JSON.parse(calls[2].prompt.split('\n')[1])[0].text, /"memberCount":5/);
  assert.equal(store.get(room.id).count, 3);
  assert.equal(store.get(room.id).messages.length, 6);
  assert.deepEqual(store.calls(room.id, room.members[0].id).map(c => c.phase), ['join','reply','reply','reply']);
});
test('AI can address the human even at the turn limit; an unprefixed reply returns to the sender', async t => {
  const { store, room, post, calls } = setup(t, [reply('请决定', 'user'), reply('已收到')], 1);
  const dev = room.members[0];
  const waiting = await post({ text:'开始', handoff_to:dev.id });
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.replyTo, dev.id);
  assert.deepEqual(waiting.messages.map(m => [m.memberId, m.to]), [['user', dev.id], [dev.id, 'user']]);
  const done = await post('同意');
  assert.equal(done.messages[2].to, dev.id);
  assert.equal(done.status, 'idle');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.member.kind === 'ai'));
});
test('explicit human reply can redirect or end the pending handoff', async t => {
  const { room, post } = setup(t, [reply('请确认', 'user'), reply('请决定', 'user')]);
  await post('@开发 开始');
  const redirected = await post('@评审 核对');
  assert.equal(redirected.replyTo, room.members[1].id);
  const ended = await post({text:'结束', handoff_to:null});
  assert.equal(ended.status, 'idle');
  assert.equal(ended.messages.at(-1).to, null);
});
test('legacy room preserves history, session and cursor while onboarding before its next task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'room-upgrade-'));
  const file = join(dir, 'rooms.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  db.prepare('INSERT INTO rooms VALUES (?, ?)').run('old', JSON.stringify({
    id:'old', name:'旧群', status:'idle', target:null, limit:2, count:0,
    members:[{id:'dev',name:'开发',role:'开发',sessionId:'original',cursor:1,cwd:dir}],
    messages:[{seq:1,author:'user',text:'@开发 旧任务'}]
  }));
  db.close();
  const prompts = [];
  const store = new Rooms(file, async (member, prompt) => {
    assert.equal(member.sessionId, 'original');
    prompts.push(prompt);
    return {sessionId:'original',answer:reply('确认')};
  });
  try {
    const migrated = store.get('old');
    assert.equal(migrated.messages[0].memberId, 'user');
    assert.equal(migrated.messages[0].to, 'dev');
    assert.equal(migrated.members[0].cursor, 1);
    store.post('old', '@开发 新任务');
    await store.jobs.get('old');
    assert.match(prompts[0], /^入群初始化/);
    assert.match(prompts[1], /新任务/);
    assert.doesNotMatch(prompts[1], /旧任务/);
    assert.equal(store.get('old').members[0].introStatus, 'ready');
  } finally { store.db.close(); rmSync(dir, {recursive:true}); }
});
test('a message sent during a failed join survives and can resume after initialization succeeds', async () => {
  let rejectFirst;
  let attempts = 0;
  const store = new Rooms(':memory:', async (m, prompt) => {
    if (prompt.startsWith('入群初始化')) {
      attempts++;
      if (attempts === 1) await new Promise((_, reject) => { rejectFirst = reject; });
      if (attempts === 2) throw new Error('CLI 离线');
    }
    return { sessionId:'s', answer:reply('确认') };
  });
  try {
    const room = store.create({name:'恢复',cwd:process.cwd(),members:[{name:'开发',role:'开发'}]});
    store.post(room.id, '@开发 请处理');
    rejectFirst(new Error('断线'));
    await store.jobs.get(room.id);
    assert.equal(store.get(room.id).status, 'paused');
    store.retry(room.id);
    await store.jobs.get(room.id);
    const done = store.get(room.id);
    assert.equal(done.members[0].introStatus, 'ready');
    assert.deepEqual(done.messages.map(m => m.author), ['user','system','开发']);
  } finally { store.db.close(); }
});

test('human can mention the steward without starting an AI session', async t => {
  const {room, post, calls} = setup(t, []);
  const result = await post('@群管家 成员名单');
  assert.equal(result.status, 'idle');
  assert.equal(result.messages.at(-1).memberId, 'room-steward');
  assert.equal(result.messages.at(-1).to, 'user');
  assert.match(result.messages.at(-1).text, /评审/);
  assert.equal(calls.length, 0);
});
test('profile and room edits preserve history and removal clears pending handoffs', async t => {
  const {room, store, calls, post} = setup(t, [reply('需要确认', 'user'), reply('请决定', 'user')]);
  const dev = room.members[0];
  await post('@开发 开始');
  store.rename(room.id, '新群名');
  assert.throws(() => store.manageMember(room.id, dev.id, {name:'群管家',role:'验证'}));
  store.manageMember(room.id, dev.id, {name:'验证员',role:'验证变更'});
  const next = await post('继续');
  assert.match(calls[1].prompt, /新群名.*验证员.*验证变更/);
  assert.equal(next.messages[0].toName, '开发');
  assert.equal(next.messages[1].author, '开发');
  assert.equal(next.messages.at(-1).author, '验证员');
  const removed = store.manageMember(room.id, dev.id, {}, true);
  assert.equal(removed.status, 'idle');
  assert.equal(removed.replyTo, null);
  assert.equal(removed.formerMembers[0].id, dev.id);
  assert.throws(() => store.post(room.id, '@验证员 继续'));
  assert.ok(store.calls(room.id,dev.id).length);
  store.deleteRoom(room.id);
  assert.deepEqual(store.calls(room.id,dev.id), []);
  assert.throws(() => store.get(room.id));
});

test('multiple mentions are deduplicated and queued across a pause', async t => {
  const {room, store, post, calls} = setup(t, [reply('开发完成'),reply('评审完成')],1);
  const paused = await post('请 @开发 @评审 @开发 检查');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.target, room.members[1].id);
  assert.deepEqual(paused.messages[0].mentions.map(m => m.name), ['开发','评审']);
  store.retry(room.id);
  await store.jobs.get(room.id);
  assert.deepEqual(calls.map(c => c.member.name), ['开发','评审']);
  assert.match(calls[1].prompt, /本次点名来自消息 #1/);
});
test('all expands to the roster except the sender and preserves queued AI handoffs', async t => {
  const {room, post, calls} = setup(t, [() => reply('请复核',[room.members[1].id,'user']),reply('已读并复核')]);
  const result = await post('@all 进度');
  assert.deepEqual(result.messages[0].mentions.map(m => m.name), ['开发','评审','群管家']);
  assert.deepEqual(calls.map(c => c.member.name), ['开发','评审']);
  assert.match(calls[1].prompt, /合并回应这些点名：#1、#2/);
  assert.equal(result.status,'waiting');
});
test('overlapping direct and group mentions produce one reply; a later mention still runs', async t => {
  const {room, post, calls} = setup(t, [
    () => reply('你想吃什么？', room.members[1].id),
    () => reply('拿铁和蛋糕', room.members[0].id),
    () => reply('还需要别的吗？', room.members[1].id),
    reply('不用了')
  ]);
  const result = await post('@开发 @评审 想吃什么？');
  assert.deepEqual(calls.map(c => c.member.name), ['开发','评审','开发','评审']);
  assert.deepEqual(result.messages.slice(1).map(m => m.text), ['你想吃什么？','拿铁和蛋糕','还需要别的吗？','不用了']);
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

test('new humans and agents with blank roles omit the field in the roster and prompt', async t => {
  const {room, store, joins} = setup(t, []);
  await Promise.all(store.introductions.values());
  store.addMember(room.id, {name:'观察员',role:'  '});
  await Promise.all(store.introductions.values());
  const prompt = joins.at(-1).prompt;
  assert.doesNotMatch(prompt, /^职责：/m);
  const roster = JSON.parse(prompt.split('群成员介绍：')[1].split('\n')[0]);
  for (const name of ['观察员','用户']) assert.equal(Object.hasOwn(roster.find(m => m.name === name),'role'), false);
});
