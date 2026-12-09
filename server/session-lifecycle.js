// Stored session IDs are opaque. Their validation and storage authority belong
// to the adapter, not to the room or to the model's generated answer.
export function sessionScope(adapter, member) {
  if (!adapter.sessions?.scope) return '';
  const scope=adapter.sessions.scope(member);
  if (typeof scope !== 'string' || scope.length === 0) throw new Error('无法确认 Agent 会话的存储范围');
  return scope;
}
const key = (provider,scope,id) => JSON.stringify([provider,scope,id]);

export async function cleanupSessions(store,room,codexOnly) {
  const calls = store.db.prepare('SELECT memberId,roomId,provider,status,inputSession,outputSession,sessionCreated,sessionScope FROM member_calls').all();
  const others = [];
  for (const r of store.all()) if (r.id !== room.id)
    for (const m of [...r.members,...(r.formerMembers || [])])
      if (m.sessionId) others.push([m.provider,m.sessionScope,m.sessionId]);
  for (const c of calls) if (c.roomId !== room.id)
    for (const id of [c.inputSession,c.outputSession]) if (id) others.push([c.provider,c.sessionScope,id]);

  const done = new Set(store.db.prepare('SELECT session FROM deleted_room_sessions WHERE roomId=?').all(room.id).map(r=>r.session));
  const members = [...room.members,...(room.formerMembers || [])];
  for (const c of calls) {
    if (c.roomId !== room.id || c.status !== 'completed' || !c.provider || (codexOnly && c.provider !== 'codex')) continue;
    let agent;
    try { agent=store.registry.get(c.provider); } catch {continue;} // removed adapter: no deletion authority
    const sessions=agent.sessions;
    if (!sessions?.remove || !(c.sessionCreated === 1 ||
        (c.provider === 'codex' && sessions.legacyFreshOwnership === true && c.sessionCreated == null && c.inputSession == null))) continue;
    const member = members.find(m=>m.provider===c.provider && (m.logId || m.id)===c.memberId);
    if (!member && sessions.scope && !(c.provider === 'codex' && sessions.legacyFreshOwnership)) continue;
    // Only the old Codex-specific option retains its historical assumption that
    // the active Codex profile is also the profile of a pre-migration call.
    if (sessions.scope && c.sessionScope == null && !codexOnly) continue;
    const currentScope=sessionScope(agent,member);
    if (typeof currentScope !== 'string' || (c.sessionScope != null && currentScope !== c.sessionScope)) continue;
    const id=sessions.normalize(c.outputSession);
    if (!id) continue;
    const progress=key(c.provider,currentScope,id);
    if (done.has(progress) || (c.provider==='codex' && done.has(id))) continue;
    // A missing namespace/provider in an older reference is a wildcard, not proof of isolation.
    if (others.some(([provider,scope,raw])=>(!provider || provider===c.provider) &&
        (scope==null || scope===currentScope) && sessions.normalize(raw)===id)) continue;
    try {
      if (c.provider === 'codex' && store.deleteThread) await store.deleteThread(id);
      else await sessions.remove(id,member);
    } catch(e) {throw new Error('本群尚未删除。'+agent.name+' 会话清理未完成，可重试；已清理的会话不会恢复。'+e.message);}
    done.add(progress);
    store.db.prepare('INSERT OR IGNORE INTO deleted_room_sessions VALUES (?,?)').run(room.id,progress);
    for (const m of room.members) if (m.provider===c.provider && sessions.normalize(m.sessionId)===id &&
        (m.sessionScope ?? sessionScope(agent,m))===currentScope) {
      m.sessionId=null; m.cursor=0; delete m.sessionScope;
    }
    store.save(room);
  }
}
