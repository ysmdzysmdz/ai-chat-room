import test from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from '../server/rooms.js';
import { createAgentRegistry, agentRegistry } from '../server/agents.js';
import { chatgptAgent, resolveChatBinding } from '../server/chatgpt.js';
import { privateDraft } from '../shared/mentions.js';

const reply = (text, wake_who = null) => JSON.stringify({ text, wake_who });
const binding = { id: '6b1cf492-e998-83ee-b6fb-d3a77a039022', title: '修复群聊目录记忆', kind: 'chatgpt' };

function chatgptStore(t, run) {
  const registry = createAgentRegistry([{
    id: 'chatgpt', name: 'ChatGPT 原会话',
    features: { resume: true, cancel: true },
    sessions: { normalize: id => typeof id === 'string' && id ? id : null, scope: () => 'chatgpt-desktop' },
    run
  }]);
  const store = new Rooms(':memory:', undefined, 0, undefined, registry);
  t.after(() => store.db.close());
  return store;
}

test('the adapter contract holds and the runtime is listed as available', () => {
  const registry = createAgentRegistry([chatgptAgent]);
  const caps = registry.capabilities('chatgpt');
  assert.equal(caps.resume, true);
  assert.equal(caps.cancel, true);
  assert.equal(caps.permissions, false);
  assert.equal(caps.models, false);
  assert.equal(caps.removeSession, false); // 绝不删除用户真实的 ChatGPT 会话
  assert.deepEqual(agentRegistry.catalog().find(a => a.id === 'chatgpt'),
    { id: 'chatgpt', name: 'ChatGPT 原会话', available: true,
      capabilities: agentRegistry.capabilities('chatgpt'), models: [], liveModels: false });
});

test('run refuses an unbound member before touching the desktop app', async () => {
  await assert.rejects(agentRegistry.run({ provider: 'chatgpt', cwd: process.cwd() }, 'hi'), /未绑定 ChatGPT 原会话/);
  await assert.rejects(resolveChatBinding(''), /请选择要接入的 ChatGPT 原会话/);
});

test('members require an explicit conversation binding', async t => {
  const store = chatgptStore(t, async member => ({ sessionId: member.chatgptChat.id, sessionCreated: false, answer: reply('好') }));
  const room = store.create({ name: '桥接', cwd: process.cwd() });
  const input = { name: '小智', provider: 'chatgpt', permission: 'danger-full-access' };
  assert.throws(() => store.addMember(room.id, { name: '小智', provider: 'chatgpt' }), /须明确选择完全访问/);
  assert.throws(() => store.addMember(room.id, input), /请从「ChatGPT 原会话」列表中选择/);
  for (const bad of [{}, { id: '' }, { id: 'x'.repeat(201), title: 't' }, { id: binding.id, title: '' }])
    assert.throws(() => store.addMember(room.id, { ...input, chatgptChat: bad }), /列表中选择/);
  const added = store.addMember(room.id, { ...input, chatgptChat: binding });
  const member = added.members.find(m => m.id === '小智');
  assert.deepEqual(member.chatgptChat, binding);
  assert.equal(added.messages.at(-1).text, '欢迎新成员「小智」！');
});

test('a mention is delivered to the bound conversation and the answer returns to the room', async t => {
  const seen = [];
  const store = chatgptStore(t, async (member, prompt, options) => {
    seen.push({ chat: member.chatgptChat.id, session: member.sessionId, prompt, signal: Boolean(options?.signal) });
    return { sessionId: member.chatgptChat.id, sessionCreated: false, answer: reply('桥接正常') };
  });
  const room = store.create({ name: '桥接', cwd: process.cwd(), members: [
    { name: '小智', provider: 'chatgpt', permission: 'danger-full-access', chatgptChat: binding }
  ] });
  store.post(room.id, '@小智 在吗');
  await store.jobs.get(room.id);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].chat, binding.id);
  assert.equal(seen[0].session, null);
  assert.match(seen[0].prompt, /在吗/);
  assert.equal(seen[0].signal, true);
  const after = store.get(room.id);
  assert.equal(after.messages.at(-1).text, '桥接正常');
  const member = after.members.find(m => m.id === '小智');
  assert.equal(member.sessionId, binding.id);
  assert.equal(member.sessionScope, 'chatgpt-desktop');
  assert.equal(store.calls(room.id, '小智').at(-1).sessionCreated, 0);
  store.post(room.id, '@小智 再说一次');
  await store.jobs.get(room.id);
  assert.equal(seen[1].session, binding.id);
});

test('bound members cannot be reset or replaced into another runtime', async t => {
  const store = chatgptStore(t, async member => ({ sessionId: member.chatgptChat.id, sessionCreated: false, answer: reply('好') }));
  const room = store.create({ name: '桥接', cwd: process.cwd(), members: [
    { name: '小智', provider: 'chatgpt', permission: 'danger-full-access', chatgptChat: binding }
  ] });
  store.post(room.id, '@小智 记住');
  await store.jobs.get(room.id);
  assert.throws(() => store.resetMember(room.id, '小智', {}), /绑定的 ChatGPT 原会话不能重置或替换/);
  assert.throws(() => store.resetMember(room.id, '小智', { provider: 'chatgpt' }), /不能重置或替换/);
});

test('private drafts refuse chatgpt members like host sessions', () => {
  const members = [{ id: '小智', kind: 'ai', provider: 'chatgpt' }, { id: '用户', kind: 'human' }];
  assert.throws(() => privateDraft('/私聊 @小智 秘密', members), /ChatGPT 原会话与公开发言共用上下文/);
});

test('binding survives member renaming and removal keeps the native conversation untouched', async t => {
  const store = chatgptStore(t, async member => ({ sessionId: member.chatgptChat.id, sessionCreated: false, answer: reply('好') }));
  const room = store.create({ name: '桥接', cwd: process.cwd(), members: [
    { name: '小智', provider: 'chatgpt', permission: 'danger-full-access', chatgptChat: binding }
  ] });
  store.manageMember(room.id, '小智', { name: '老智' });
  assert.equal(store.get(room.id).members.find(m => m.id === '老智').chatgptChat.id, binding.id);
  store.manageMember(room.id, '老智', {}, true);
  // 原生会话归 ChatGPT 应用所有：适配器未声明 remove，删除群聊不触碰它。
  const removed = await store.deleteRoom(room.id, { deleteAgentSessions: true });
  assert.equal(removed.deleted, room.id);
});
