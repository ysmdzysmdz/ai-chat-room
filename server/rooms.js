import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { agentRunner, runAgent } from './agents.js';

const userId = 'user';
const stewardId = 'room-steward';
const mentionGuide = '需要多人接手时，handoff_to 填成员 ID 数组；点名除自己外的全体成员填 "@all"。';
const stewardGuide = '需要群资料或成员名单时，点名群管家：handoff_to 填 "room-steward"，text 填“群资料”或“成员名单”。查询和答复会在群内公开，管家会将结果交回给你，再继续原任务。';
function addSteward(room) {
  let name = '群管家';
  while (room.members.some(m => m.name === name)) name += '助手';
  room.members.push({ id: stewardId, name, kind: 'bot', role: '查询群资料和成员名单的本地机器人。' });
}
function stewardAnswer(room, question) {
  const members = /members|成员|名单|群友|都有谁|有哪些人/i.test(question);
  const info = /room|群资料|群信息|群名|群设置|工作目录/i.test(question);
  const parts = [];
  if (info) parts.push('群资料：' + JSON.stringify({id:room.id, name:room.name, cwd:room.cwd, replyLimit:room.limit, memberCount:room.members.length}));
  if (members) parts.push('成员名单：' + roster(room));
  return parts.join('\n') || '可以点名我查询“群资料”或“成员名单”。';
}
function addUser(room) {
  let name = '用户';
  while (room.members.some(m => m.name === name)) name += '本人';
  room.members.push({ id: userId, kind: 'human', name });
}
function roster(room) {
  return JSON.stringify([...room.members].sort((a,b) => Number(b.kind === 'bot') - Number(a.kind === 'bot')).map(({ id, name, kind, role }) => ({ id, name, kind, role })));
}
function introduction(room, member) {
  return [
    '入群初始化。你已加入「' + room.name + '」，你的名字是「' + member.name + '」，ID 为 ' + member.id + '。',
    ...(member.role ? ['职责：' + member.role] : []), '群成员介绍：' + roster(room),
    '群消息共享，收到点名后回复。handoff_to 可填一个成员 ID、多个 ID 的数组或 @all（除自己外的全体）。可点名 AI（自动接力）或真人（等待本人回复）。',
    '最终只输出 JSON：{"text":"给全群看的正文","handoff_to":"目标成员ID"}。交接请填名单中的实际 ID，结束填 null。',
    '当需要同事接手或需要真人确认时，请填写 handoff_to；只在正文中写 @姓名 不会投递。',
    stewardGuide, mentionGuide,
    '本轮只初始化会话，不执行任务或使用工具。请返回 {"text":"已就绪","handoff_to":null}。此确认只供程序读取。'
  ].join('\n');
}
function required(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new Error(label + '不能为空，且最多 ' + max + ' 个字符');
  return value.trim();
}
function optionalRole(value) {
  if (value == null || (typeof value === 'string' && !value.trim())) return undefined;
  return required(value, '职责', 500);
}
function directory(value) {
  const path = resolve(required(value, '项目目录', 4096));
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error('工作目录不存在');
  return path;
}
function modelId(value) {
  if (typeof value !== 'string' || value.trim().length > 200 || /[\s\x00-\x1f]/u.test(value.trim()) || value.trim().startsWith('-'))
    throw new Error('请输入有效的模型 ID，或留空使用默认模型');
  return value.trim();
}
function memberName(value, members) {
  const name = required(value, '成员名称', 30);
  if (/[\s@，,:：]/u.test(name) || ['user', 'system', 'all'].includes(name) || members.some(m => m.name === name))
    throw new Error('成员名重复、被保留或含无效分隔符');
  return name;
}
function newMember(input, cwd, members) {
  const provider = input.provider ?? 'codex';
  agentRunner(provider);
  const name = memberName(input.name, members);
  return { id: randomUUID(), kind: 'ai', name, role: optionalRole(input.role), cwd: directory(input.cwd || cwd),
    provider, effort: modelId(input.effort ?? ''), model: modelId(input.model ?? ''), sessionId: null, cursor: 0, introStatus: 'pending' };
}
function append(room, author, text, extra = {}) {
  room.messages.push({ seq: room.messages.length + 1, at: new Date().toISOString(), author, text, ...extra });
}
function parseReply(answer) {
  let reply;
  try { reply = JSON.parse(answer); } catch { return null; }
  if (!reply || typeof reply.text !== 'string' || !reply.text.trim()) return null;
  if (reply.handoff_to !== null && typeof reply.handoff_to !== 'string' && !Array.isArray(reply.handoff_to)) return null;
  return reply;
}
function alreadyAnswered(room, id, seq) {
  const member = room.members.find(m => m.id === id);
  // The cursor includes the member's own reply. An explicit self-handoff on
  // that reply is a new delivery, while earlier inputs have been consumed.
  return member?.kind === 'ai' && Number.isInteger(seq) && seq < member.cursor;
}
function requestPrompt(room, member) {
  const messages = room.messages.slice(member.cursor).filter(m => m.author !== 'system')
    .map(({context, ...message}) => message);
  const changes = member.profileChanged ? '资料更新：' + JSON.stringify({群名:room.name,姓名:member.name,职责:member.role}) + '\n' : '';
  const origin = room.messages[room.deliverySeq - 1];
  const sequences = [origin?.seq, ...(room.queue ?? []).filter(item => item.id === member.id).map(item => item.seq)];
  const trigger = sequences.length > 1
    ? '请合并回应这些点名：' + [...new Set(sequences)].map(seq => '#' + seq).join('、') + '\n'
    : origin && origin.seq !== messages.at(-1)?.seq ? '本次点名来自消息 #' + origin.seq + (origin.seq <= member.cursor ? '：' + origin.text : '') + '\n' : '';
  const prompt = trigger + changes + '新增群消息按时间顺序如下：\n' + JSON.stringify(messages);
  const guide = [!member.knowsSteward && stewardGuide, !member.knowsMulti && mentionGuide].filter(Boolean);
  return [...guide, prompt].join('\n');
}

export class Rooms {
  constructor(file, run = runAgent, deliveryDelay = 3000) {
    this.db = new DatabaseSync(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.db.exec(`CREATE TABLE IF NOT EXISTS member_calls (
      id INTEGER PRIMARY KEY, roomId TEXT NOT NULL, memberId TEXT NOT NULL,
      phase TEXT NOT NULL, started TEXT NOT NULL, status TEXT NOT NULL,
      inputSession TEXT, outputSession TEXT, prompt TEXT NOT NULL, answer TEXT, error TEXT
    );
    CREATE INDEX IF NOT EXISTS calls_by_member ON member_calls(roomId, memberId, id);
    UPDATE member_calls SET status = 'interrupted' WHERE status = 'running'`);
    this.run = run;
    const columns = this.db.prepare('PRAGMA table_info(member_calls)').all();
    if (!columns.some(c => c.name === 'provider')) this.db.exec("ALTER TABLE member_calls ADD COLUMN provider TEXT DEFAULT 'codex'");
    if (!columns.some(c => c.name === 'effort')) this.db.exec("ALTER TABLE member_calls ADD COLUMN effort TEXT DEFAULT ''");
    if (!columns.some(c => c.name === 'model')) this.db.exec("ALTER TABLE member_calls ADD COLUMN model TEXT DEFAULT ''");
    this.deliveryDelay = deliveryDelay;
    this.controls = new Map();
    this.jobs = new Map();
    this.introductions = new Map();
    for (const room of this.all()) {
      if (!room.members.some(m => m.kind === 'human')) {
        for (const member of room.members) {
          member.kind = 'ai';
          member.introStatus = 'legacy';
        }
        addUser(room);
        for (const msg of room.messages.filter(m => m.author === 'user')) {
          msg.memberId = userId;
          const name = msg.text.match(/^@([^\s，,:：]+)/u)?.[1];
          msg.to ??= room.members.find(m => m.name === name)?.id ?? null;
        }
        this.save(room);
      }
      if (!room.members.some(m => m.id === stewardId)) {
        addSteward(room);
        this.save(room);
      }
      const existingAI = room.members.filter(m => m.kind === 'ai' && (m.provider == null || m.model == null));
      if (existingAI.length) {
        for (const m of existingAI) { m.provider ??= 'codex'; m.model ??= ''; }
        this.save(room);
      }
      if (room.status === 'running') this.pause(room, '上次运行中断，点击重试继续。');
      for (const m of room.members.filter(m => m.introStatus === 'pending')) this.introduce(room.id, m.id);
    }
  }
  all() { return this.db.prepare('SELECT data FROM rooms ORDER BY rowid').all().map(row => JSON.parse(row.data)); }
  calls(roomId, memberId) {
    return this.db.prepare('SELECT * FROM member_calls WHERE roomId = ? AND memberId = ? ORDER BY id')
      .all(roomId, memberId);
  }
  async invoke(room, member, phase, prompt, options) {
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO member_calls
      (roomId, memberId, phase, started, status, inputSession, prompt, provider, model, effort)
      VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`)
      .run(room.id, member.id, phase, new Date().toISOString(), member.sessionId, prompt, member.provider, member.model, member.effort || '');
    let result;
    try {
      result = await this.run(member, prompt, options);
    } catch (error) {
      this.db.prepare("UPDATE member_calls SET status = 'failed', error = ? WHERE id = ?")
        .run(error.message || String(error), lastInsertRowid);
      throw error;
    }
    this.db.prepare("UPDATE member_calls SET status = 'completed', outputSession = ?, answer = ? WHERE id = ?")
      .run(result.sessionId, result.answer, lastInsertRowid);
    return result;
  }
  get(id) {
    const row = this.db.prepare('SELECT data FROM rooms WHERE id = ?').get(id);
    if (!row) throw new Error('群聊不存在');
    return JSON.parse(row.data);
  }
  save(room) {
    this.db.prepare('INSERT INTO rooms VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(room.id, JSON.stringify(room));
    return room;
  }
  create({ name, cwd, members = [], limit = 6 }) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('每轮回复上限应为 1–30');
    if (!Array.isArray(members)) throw new Error('成员列表格式错误');
    const room = { id: randomUUID(), name: required(name, '群名称', 60), cwd: directory(cwd),
      members: [], messages: [], limit, status: 'idle', target: null, count: 0 };
    for (const input of members) room.members.push(newMember(input, room.cwd, room.members));
    addUser(room);
    addSteward(room);
    this.save(room);
    for (const m of room.members.filter(m => m.kind === 'ai')) this.introduce(room.id, m.id);
    return room;
  }
  addMember(id, input) {
    const room = this.get(id);
    if (room.status === 'running') throw new Error('请等待当前回复完成');
    const member = newMember(input, room.cwd, room.members);
    room.members.push(member);
    this.save(room);
    this.introduce(id, member.id);
    return room;
  }
  manageable(id) {
    const room = this.get(id);
    if (room.status === 'running' || room.members.some(m => this.introductions.has(m.id)))
      throw new Error('请等待成员初始化或本轮回复完成');
    return room;
  }
  rename(id, name) {
    const room = this.manageable(id);
    room.name = required(name, '群名称', 60);
    for (const m of room.members) if (m.kind === 'ai') m.profileChanged = true;
    return this.save(room);
  }
  deleteRoom(id) {
    this.manageable(id);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM member_calls WHERE roomId = ?').run(id);
      this.db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return {deleted:id};
  }
  manageMember(id, memberId, values, remove = false) {
    const room = this.manageable(id);
    const member = room.members.find(m => m.id === memberId);
    if (!member) throw new Error('成员不存在');
    if (remove && member.kind !== 'ai') throw new Error('仅可移除 AI 成员');
    for (const msg of room.messages) {
      if (msg.to === memberId) msg.toName ??= member.name;
      if (msg.memberId === memberId) msg.authorName ??= member.name;
    }
    if (remove) {
      (room.formerMembers ??= []).push(member);
      room.members = room.members.filter(m => m.id !== memberId);
      room.queue = room.queue?.filter(item => item.id !== memberId);
      if (room.target === memberId || room.replyTo === memberId) {
        this.advance(room);
        room.pendingReply = null;
        if (room.target) this.pause(room, '成员已移除，点击继续投递。');
      }
    } else {
      member.name = memberName(values.name, room.members.filter(m => m !== member));
      if (member.kind !== 'bot') member.role = optionalRole(values.role);
      if (member.kind === 'ai') member.profileChanged = true;
    }
    return this.save(room);
  }
  setModel(id, memberId, model, effort = '') {
    const room = this.get(id);
    if (room.status === 'running') throw new Error('请等待当前回复完成');
    const member = room.members.find(m => m.id === memberId && m.kind === 'ai');
    if (!member) throw new Error('未找到 AI 成员');
    member.model = modelId(model);
    member.effort = modelId(effort);
    return this.save(room);
  }
  introduce(id, memberId) {
    if (this.introductions.has(memberId)) return this.introductions.get(memberId);
    const room = this.get(id);
    const member = room.members.find(m => m.id === memberId);
    member.introStatus = 'pending';
    delete member.introError;
    this.save(room);
    const job = (async () => {
      let result, failure;
      try {
        result = await this.invoke(room, member, 'join', introduction(room, member));
        const ack = parseReply(result.answer);
        if (!ack || ack.query || ack.handoff_to !== null) throw new Error('入群确认格式无效');
      } catch (error) { failure = error.message; }
      // Other participants can join or send messages while Codex initializes.
      const latest = this.get(id);
      const current = latest.members.find(m => m.id === memberId);
      if (result?.sessionId) current.sessionId = result.sessionId;
      current.introStatus = failure ? 'failed' : 'ready';
      if (!failure) { current.knowsSteward = true; current.knowsMulti = true; }
      if (failure) current.introError = failure;
      this.save(latest);
    })().finally(() => this.introductions.delete(memberId));
    this.introductions.set(memberId, job);
    return job;
  }
  targets(room, value, senderId) {
    const targets = new Set();
    for (const id of Array.isArray(value) ? value : value === null ? [] : [value]) {
      if (id === '@all') {
        for (const m of room.members) if (m.id !== senderId) targets.add(m.id);
      } else {
        if (!room.members.some(m => m.id === id)) throw new Error('未找到点名的成员');
        targets.add(id);
      }
    }
    return [...targets];
  }
  advance(room) {
    // Finish automatic deliveries before waiting for a human response.
    const queue = (room.queue ?? []).filter(item => !alreadyAnswered(room, item.id, item.seq));
    room.queue = queue;
    const index = queue.findIndex(item => item.id !== userId);
    const [next] = queue.splice(Math.max(index, 0), 1);
    room.deliverySeq = next?.seq ?? null;
    room.target = next?.id ?? null;
    room.replyTo = null;
    room.status = next ? 'running' : 'idle';
    room.deliverAt = next ? Date.now() + this.deliveryDelay : null;
  }
  deliver(room, sender, reply) {
    const targets = this.targets(room, reply.handoff_to, sender.id);
    const extra = {memberId:sender.id, to:targets[0] ?? null};
    if (targets.length > 1 || reply.handoff_to === '@all') {
      extra.mentions = targets.map(id => ({id, name:room.members.find(m => m.id === id).name}));
    }
    if (sender.kind === 'ai') extra.context = reply.context ?? null;
    append(room, sender.kind === 'human' ? 'user' : sender.name, reply.text, extra);
    room.queue ??= [];
    for (const id of targets) room.queue.push({id,seq:room.messages.length});
    this.advance(room);
  }
  post(id, value) {
    const room = this.get(id);
    if (room.status === 'running') throw new Error('请等待当前回复完成');
    const text = required(typeof value === 'string' ? value : value?.text, '消息', 24000);
    let target = value?.handoff_to;
    if (target === undefined) {
      const names = ['all', ...room.members.map(m => m.name)].sort((a,b) => b.length - a.length);
      const mentions = [];
      for (const match of text.matchAll(/(?<![a-zA-Z0-9_.])@/gu)) {
        const rest = text.slice(match.index + 1);
        const name = names.find(n => rest.startsWith(n) && (!rest[n.length] || /[\s@，,:：。！？!?、；;.]/u.test(rest[n.length])));
        if (!name) throw new Error('未找到点名的成员');
        mentions.push(name === 'all' ? '@all' : room.members.find(m => m.name === name).id);
      }
      target = mentions.length ? mentions : room.status === 'waiting' ? room.replyTo : null;
    }
    this.targets(room, target, userId);
    if (target === null && room.status === 'paused') {
      append(room, 'user', text, { memberId: userId, to: null });
      return this.save(room);
    }
    if (room.status === 'paused') { room.queue = []; room.pendingReply = null; }
    this.deliver(room, room.members.find(m => m.id === userId), { text, handoff_to: target });
    if (room.status === 'running') {
      room.count = 0;
      room.pendingReply = null;
      this.start(room);
    } else this.save(room);
    return this.get(id);
  }
  retry(id) {
    const room = this.get(id);
    if (room.status !== 'paused' || !room.target) throw new Error('没有待继续的交接');
    room.count = 0;
    this.start(room);
    return this.get(id);
  }
  manualPause(id) {
    const room = this.get(id);
    if (room.status === 'paused') return room;
    const control = this.controls.get(id);
    if (!control || room.status !== 'running') throw new Error('当前没有进行中的接力');
    control.abort();
    if (!control.inFlight) this.pause(room, '已手动暂停，等待继续投递。');
    return this.view(id);
  }
  view(id) {
    const room = this.get(id);
    room.pausing = room.status === 'running' && Boolean(this.controls.get(id)?.signal.aborted);
    return room;
  }
  start(room) {
    room.status = 'running';
    room.deliverAt = Date.now() + this.deliveryDelay;
    this.save(room);
    const control = new AbortController();
    this.controls.set(room.id, control);
    this.jobs.set(room.id, this.chain(room.id, control).catch(error => {
      if (error.name === 'AbortError' && control.signal.aborted) return;
      if (this.controls.get(room.id) === control) this.pause(this.get(room.id), error.message);
    }).finally(() => {
      if (this.controls.get(room.id) === control) {
        this.controls.delete(room.id);
        this.jobs.delete(room.id);
      }
    }));
  }
  pause(room, reason) {
    room.deliverAt = null;
    room.status = 'paused';
    append(room, 'system', reason);
    this.save(room);
  }
  async chain(id, control) {
    // Finish concurrent join writes before taking ownership of this turn's snapshot.
    const initial = this.get(id);
    await Promise.all(initial.members.map(m => this.introductions.get(m.id)));
    if (control.signal.aborted) return;
    let room = this.get(id);
    while (room.target) {
      let member = room.members.find(m => m.id === room.target);
      // Older versions may have persisted a covered delivery as the active target.
      if (!room.pendingReply && alreadyAnswered(room, member.id, room.deliverySeq)) {
        this.advance(room);
        this.save(room);
        continue;
      }
      await delay(Math.max(0, room.deliverAt - Date.now()), undefined, {signal:control.signal});
      if (control.signal.aborted) return;
      room.deliverAt = null;
      this.save(room);
      if (member.kind !== 'ai') {
        const message = room.messages[room.deliverySeq - 1];
        const sender = room.members.find(m => m.id === message.memberId);
        if (member.kind === 'bot') {
          this.deliver(room, member, {text:stewardAnswer(room, message.text), handoff_to:sender?.id ?? null});
          this.save(room);
          continue;
        }
        room.replyTo = sender?.kind === 'ai' ? sender.id : null;
        room.status = room.replyTo ? 'waiting' : 'idle';
        if (!room.replyTo) { this.advance(room); this.save(room); if (room.target) continue; }
        this.save(room);
        return;
      }
      if (member.introStatus !== 'ready') {
        await this.introduce(id, member.id);
        if (control.signal.aborted) return;
        room = this.get(id);
        member = room.members.find(m => m.id === room.target);
        if (member.introStatus !== 'ready') throw new Error(member.name + ' 入群失败：' + member.introError);
      }
      control.inFlight = true;
      const ask = async (phase, prompt) => {
        const result = await this.invoke(room, member, phase, prompt);
        member.sessionId = result.sessionId;
        if (phase === 'reply') { member.knowsSteward = true; member.knowsMulti = true; delete member.profileChanged; }
        this.save(room);
        const parsed = parseReply(result.answer);
        if (parsed) parsed.context = result.context ?? null;
        return parsed;
      };
      let reply = room.pendingReply || await ask('reply', requestPrompt(room, member));
      if (!reply) reply = await ask('format', '格式错误，请按入群约定重发有效的发言 JSON。');
      if (!reply) { this.pause(room, member.name + ' 的回复格式错误，已暂停。'); return; }
      const valid = target => {
        try { this.targets(room, target, member.id); return true; } catch { return false; }
      };
      if (!valid(reply.handoff_to)) {
        room.pendingReply = reply;
        this.save(room);
        const fix = await this.invoke(room, member, 'handoff', '目标不存在。只输出 JSON {"handoff_to": ...}，填有效 id 或 null。成员：' +
          roster(room), { correction: true });
        member.sessionId = fix.sessionId;
        room.pendingReply = null;
        let target;
        try { target = JSON.parse(fix.answer)?.handoff_to; } catch { /* Invalid correction. */ }
        if (!valid(target)) {
          append(room, member.name, reply.text, { memberId: member.id, failed: true, context:fix.context ?? reply.context ?? null });
          member.cursor = room.messages.length;
          this.advance(room);
          this.pause(room, room.target ? '交接失败，可继续投递其他点名。' : '交接失败，请重新点名。');
          return;
        }
        reply.handoff_to = target;
        reply.context = fix.context ?? reply.context;
      }
      member.cursor = room.messages.length + 1;
      this.deliver(room, member, reply);
      control.inFlight = false;
      room.count++;
      if (control.signal.aborted && room.target) {
        this.pause(room, '本次回复已完成，后续投递已手动暂停。');
        return;
      }
      if (room.status === 'running' && room.target !== userId && room.count >= room.limit) {
        this.pause(room, '已达到本轮回复上限，接力暂停。');
        return;
      }
      this.save(room);
    }
  }
}
