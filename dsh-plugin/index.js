import { randomBytes, randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { listen } from './bridge.js';
import { openRegistry, online, registryRoot } from './registry.js';

export const name = 'ai-chat-room-host';
export const inject = ['commands','sessionController','remoteAccess','connection','typertGateway'];

export async function apply(ctx) {
  const db = openRegistry(true);
  const host = JSON.stringify([resolve(process.env.DSH_HOME || resolve(homedir(), '.dsh')), import.meta.url]);
  const bridges = new Map();
  const find = db.prepare('SELECT * FROM sessions WHERE host=? AND sessionId=?');
  const scope = db.prepare('SELECT roomId,memberId FROM sessions WHERE bindingId=? AND token=?');

  async function connect(row) {
    const { bindingId, sessionId, cwd } = row;
    const token = randomBytes(32).toString('hex');
    const bridge = await listen(ctx, { bindingId, sessionId, cwd, token, port:0 },
      registryRoot(), () => scope.get(bindingId, token));
    try {
      const saved = db.prepare(`INSERT INTO sessions(host,sessionId,cwd,bindingId,token,port,pid)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(bindingId) DO UPDATE SET
        token=excluded.token,port=excluded.port,pid=excluded.pid WHERE sessions.token=?`)
        .run(host,sessionId,cwd,bindingId,token,bridge.port,process.pid,row.token ?? null);
      if (!saved.changes) throw Error('Host changed');
      bridges.set(bindingId, { bridge, token });
    } catch (error) {
      await bridge.close();
      throw error;
    }
  }

  async function command({ agent, rawInput }) {
    const arg = rawInput.trim();
    const sessionId = agent.id;
    const cwd = agent.session.header.cwd;
    const row = find.get(host, sessionId);
    const ok = text => ({ kind:'success', text });
    const fail = text => ({ kind:'error', text });
    if (arg && arg !== 'off') return fail('用法：/ai-chat-room 或 /ai-chat-room off');
    if (row && !bridges.has(row.bindingId) && online(row)) return fail('该会话已由另一 DSH 进程接入，请在原进程操作。');
    if (arg === 'off') {
      if (row) {
        db.prepare('DELETE FROM sessions WHERE bindingId=? AND token=?').run(row.bindingId,row.token);
        const active = bridges.get(row.bindingId);
        bridges.delete(row.bindingId);
        await active?.bridge.close();
      }
      return ok('已撤销本会话的群聊接入。已发送的消息和正在执行的操作不会撤回。');
    }
    if (!sessionId || !isAbsolute(cwd || '') || (row && row.cwd !== cwd))
      return fail('无法确认原工作目录，请检查会话。');
    if (!row || !bridges.has(row.bindingId))
      await connect(row || { bindingId:randomUUID(), sessionId, cwd });
    const title = ctx.get?.('sessionTitle')?.get(agent.session)?.title;
    if (title) db.prepare('UPDATE sessions SET title=? WHERE host=? AND sessionId=?').run(title.slice(0,120),host,sessionId);
    if (row?.roomId) return ok('已绑定「'+row.roomId+'」的「'+row.memberId+'」。如需重新添加，请先输入 /ai-chat-room off。');
    return ok('已加入本机待添加列表。打开 ai-chat-room → 添加成员 → DSH 原会话，选择本会话。回复可能引用原历史并使用原工具。输入 /ai-chat-room off 可撤销。');
  }

  // Serialize registration, revocation and disposal, including double submissions.
  let queue = Promise.resolve();
  ctx.on('dispose', async () => {
    await queue;
    for (const [id, { bridge, token }] of bridges) {
      db.prepare('UPDATE sessions SET port=NULL,pid=NULL WHERE bindingId=? AND token=?').run(id,token);
      await bridge.close();
    }
    db.close();
  });
  for (const row of db.prepare('SELECT * FROM sessions WHERE host=?').all(host)) {
    if (!online(row)) await connect(row);
  }
  const unregister = ctx.commands.register({
    definitionId:'dsh-ai-chat-room', name:'ai-chat-room',
    description:'将当前会话加入本机 ai-chat-room 待添加列表，off 撤销',
    input: { hint: '[off]' },
    handler(invocation) {
      queue = queue.then(() => command(invocation)).catch(() =>
        ({ kind:'error', text:'无法更新待添加列表，请检查本机目录权限及 DSH 是否重复启动。' }));
      return queue;
    }
  });
  ctx.on('dispose', unregister);
}
