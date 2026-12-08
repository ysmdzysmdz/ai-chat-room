import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AtSign, Check, ChevronRight, Code2, Folder, Hash, Layers2, Menu, MessageSquare, MessagesSquare, Plus, ScanLine, Send, SquareTerminal, UserRound, UsersRound, X } from 'lucide-react';
import './style.css';

async function api(url, input, method = 'POST') {
  const response = await fetch('/api/rooms' + url, input === undefined ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}
function Avatar({ index = 0, user = false }) {
  const Icon = user ? UserRound : index % 2 ? ScanLine : Code2;
  return <span className={'avatar ' + (user ? 'person' : index % 2 ? 'amber' : 'mint')}><Icon size={19}/></span>;
}
function Modal({ title, close, children, className }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className={className} aria-label={title} onCancel={close}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon" aria-label="关闭" onClick={close}><X/></button></div>{children}
  </dialog>;
}
const phases = {join:'入群初始化', reply:'群聊回复', format:'回复格式修正', handoff:'交接目标修正', lookup:'私下查询结果'};
const callStates = {running:'调用中', completed:'已返回', failed:'调用失败', interrupted:'已中断'};

function MemberContext({ roomId, member }) {
  const [calls, setCalls] = useState(null);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    api('/' + roomId + '/calls?member=' + encodeURIComponent(member.id))
      .then(rows => { if (active) { setCalls(rows); setError(''); } })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [roomId, member.id, member.cursor, member.introStatus, revision]);
  return <>
    <div className="log-meta"><span>群消息进度 · {member.cursor ? '至 #' + member.cursor : '尚未处理'}</span>
      <button onClick={() => refresh(n => n + 1)}>刷新记录</button></div>
    <p className="hint">按调用顺序显示群聊程序发给成员的原文及其返回。续接会话沿用先前历史，旧版调用未留存。</p>
    {error && <p className="error" role="alert">{error}</p>}
    {calls === null ? !error && <p>正在读取…</p> : !calls.length ? <p>暂无调用记录</p> :
      calls.map(c => <details className="call" key={c.id}><summary>{phases[c.phase]} · {callStates[c.status]} <time>{new Date(c.started).toLocaleString('zh-CN')}</time></summary>
        <p>运行配置 · {c.provider} / {c.model || '默认模型'} · {c.effort || '默认思考程度'}</p>
        <p>输入会话 · <code>{c.inputSession || '新建会话'}</code></p>
        {c.outputSession && <p>返回会话 · <code>{c.outputSession}</code></p>}
        <h3>实际输入</h3><pre>{c.prompt}</pre>
        {c.answer != null && <><h3>原始返回</h3><pre>{c.answer}</pre></>}
        {c.error && <pre className="error">{c.error}</pre>}
      </details>)}
  </>;
}
function ContextUsage({message}) {
  if (!Object.hasOwn(message, 'context')) return null;
  const c = message.context;
  return <small className="context-usage">{c ? '上下文 ' + c.used.toLocaleString() + ' / ' + c.capacity.toLocaleString() +
    ' tokens（' + Math.round(c.used / c.capacity * 100) + '%）' : '上下文用量未提供'}</small>;
}
function recipients(message, name) {
  return message.mentions?.map(m => '@' + m.name).join(' ') || (message.to ? '@' + (message.toName || name(message.to) || message.to) : '');
}
function RoomLog({ room, close }) {
  const [memberId, setMemberId] = useState('');
  const historyMembers = [...room.members, ...(room.formerMembers || [])];
  const member = historyMembers.find(m => m.id === memberId);
  const name = id => room.members.find(m => m.id === id)?.name || id;
  return <Modal title="群聊日志" close={close} className="log-dialog">
    <select aria-label="日志视图" value={memberId} onChange={e => setMemberId(e.target.value)}>
      <option value="">完整聊天记录（{room.messages.length}）</option>
      <optgroup label="成员实际上下文">{historyMembers.filter(m => m.kind === 'ai').map(m =>
        <option key={m.id} value={m.id}>{m.name} · 成员上下文</option>)}</optgroup>
    </select>
    <div className="log-content" key={memberId}>{member ? <MemberContext roomId={room.id} member={member}/> :
      room.messages.length ? room.messages.map(m => <section className="log-message" key={m.seq}>
        <div className="log-meta"><strong>#{m.seq}　{m.author === 'system' ? '系统' : m.authorName || (m.author === 'user' ? name(m.memberId) : m.author)}{m.to && ' → ' + recipients(m,name)}</strong>
          {m.at && <time>{new Date(m.at).toLocaleString('zh-CN')}</time>}</div>
        <div className="body">{m.text}</div><ContextUsage message={m}/>{m.failed && <small className="error">交接失败</small>}
      </section>) : <p className="hint">暂无群消息</p>}</div>
  </Modal>;
}
function Setup({ type, cwd, close, save, agents = [], member }) {
  const group = type === 'room';
  const editing = type === 'model';
  const [provider, setProvider] = useState(member?.provider || 'codex');
  const [model, setModel] = useState(member?.model || '');
  const [live, setLive] = useState(null);
  const [source, setSource] = useState('正在查询本机 CLI…');
  useEffect(() => {
    if (group || provider !== 'codex') return;
    let active = true;
    api('/codex-models').then(rows => { if (active) { setLive(rows); setSource('来自本机 Codex CLI'); } })
      .catch(() => { if (active) setSource('CLI 查询失败，显示本地缓存'); });
    return () => { active = false; };
  }, [group, provider]);
  const agent = agents.find(a => a.id === provider);
  const models = (provider === 'codex' && live) || agent?.models || [];
  const selected = models.find(m => m.id === model);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (!values.role?.trim()) delete values.role;
    if (group) values.limit = Number(values.limit);
    setBusy(true);
    try { await save(values); close(); } catch (e) { setError(e.message); setBusy(false); }
  }
  return <Modal title={group ? '新建群聊' : editing ? member.name + '的模型设置' : '添加 AI 成员'} close={close}><form onSubmit={submit}>
    {!editing && <label>{group ? '群聊名称' : '成员名称'}<input name="name" required maxLength={group ? 60 : 30} autoFocus placeholder={group ? '例如：产品开发' : '例如：测试'}/></label>}
    {!group && !editing && <><label>Agent 类型<select name="provider" value={provider} onChange={e => setProvider(e.target.value)}>
      {agents.map(a => <option key={a.id} value={a.id} disabled={!a.available}>{a.name}{a.available ? '' : '（尚未接入）'}</option>)}
    </select></label><label>职责<textarea name="role" maxLength={500} rows="3"/></label></>}
    {!group && <><label>模型<select aria-label="模型" name="model" value={model} onChange={e => setModel(e.target.value)}>
      <option value="">CLI 默认模型</option>{model && model !== '@custom' && !selected && <option>{model}</option>}
      {models.map(m => <option key={m.id}>{m.id}</option>)}<option value="@custom">手动输入…</option></select></label>
      {model === '@custom' && <label>模型 ID<input name="model" required maxLength={200}/></label>}
      <label>思考程度<select key={model} name="effort" defaultValue={model === member?.model ? member.effort || '' : ''}>
        <option value="">CLI 默认</option>{Array.from(new Set([...(selected?.efforts || []), ...(model === member?.model && member.effort ? [member.effort] : [])])).map(e => <option key={e}>{e}</option>)}</select></label>
      <p className="hint">{source}</p></>}
    {!editing && <label>工作目录<input name="cwd" defaultValue={cwd} required/></label>}
    {group && <><label>每轮最多回复数<input name="limit" type="number" min="1" max="30" defaultValue="6"/></label>
      <p className="hint">新群包含你和群管家，可按需添加 AI 成员。</p></>}
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary full" disabled={busy}>{group ? '创建群聊' : editing ? '保存模型' : '添加成员'}</button>
  </form></Modal>;
}

function Manage({ room, member, close, save, remove }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const item = member || room;
  async function submit(event) {
    event.preventDefault();
    const deleting = event.nativeEvent.submitter?.value === 'delete';
    const warning = member ? '移除后将保留历史消息和调用日志。' : '删除后本群的消息和调用日志将永久删除。';
    if (deleting && !window.confirm('确认' + (member ? '移除成员' : '删除群聊') + '「' + item.name + '」？' + warning)) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (!values.role?.trim()) delete values.role;
    setBusy(true);
    try {
      if (deleting) await remove(); else await save(values);
      close();
    } catch (e) { setError(e.message); setBusy(false); }
  }
  return <Modal title={member ? '成员资料' : '群聊设置'} close={close}><form onSubmit={submit}>
    <label>{member ? '成员名称' : '群聊名称'}<input name="name" defaultValue={item.name} maxLength={member ? 30 : 60} required/></label>
    {member && <label>职责<textarea name="role" defaultValue={member.role} readOnly={member.kind === 'bot'} maxLength={500}/></label>}
    <dl className="profile-info"><dt>ID</dt><dd>{item.id}</dd>
      {member && <><dt>成员类型</dt><dd>{member.provider || (member.kind === 'bot' ? '本地脚本' : '真人')}</dd></>}
      {item.cwd && <><dt>工作目录</dt><dd>{item.cwd}</dd></>}
      {member?.kind === 'ai' && <><dt>模型 / 思考程度</dt><dd>{member.model || '默认'} / {member.effort || '默认'}</dd>
        <dt>会话 ID</dt><dd>{member.sessionId || '尚未建立'}</dd></>}
    </dl>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="manage-actions"><button className="primary" disabled={busy}>保存更改</button>
      {(!member || member.kind === 'ai') && <button className="danger" value="delete" formNoValidate disabled={busy}>{member ? '移除成员' : '删除群聊'}</button>}</div>
  </form></Modal>;
}

function Conversation({ id, onMenu, agents, onRename, onDelete }) {
  const [room, setRoom] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState('');
  const [finishReply, setFinishReply] = useState(false);
  const [completion, setCompletion] = useState(null);
  const [choice, setChoice] = useState(0);
  const input = useRef(null);
  const tail = useRef(null);
  const revision = useRef(0);
  useEffect(() => {
    let alive = true, timer;
    async function poll() {
      const version = revision.current;
      try {
        const next = await api('/' + id);
        if (alive && version === revision.current) setRoom(next);
      } catch (e) { if (alive) setError(e.message); }
      if (alive) timer = setTimeout(poll, 850);
    }
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [id]);
  useEffect(() => { tail.current?.scrollIntoView({ block: 'nearest' }); }, [room?.messages.length, room?.target]);
  function updated(next) { revision.current++; setRoom(next); }
  function mention(member) {
    const start = completion?.start ?? input.current.selectionStart;
    const end = completion?.end ?? input.current.selectionEnd;
    const token = '@' + member.name + ' ';
    setDraft(draft.slice(0,start) + token + draft.slice(end));
    setPanel(''); setCompletion(null);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(start + token.length,start + token.length); });
  }
  function detectMention(el) {
    const pos = el.selectionStart;
    const match = el.value.slice(0,pos).match(/(?<![a-zA-Z0-9_.])@([^@\s，,:：。！？!?、；;]*)$/u);
    setCompletion(match && el.selectionEnd === pos ? {start:pos-match[0].length,end:pos,query:match[1]} : null);
    setChoice(0);
  }
  async function pauseConversation() {
    setBusy(true); setError('');
    try { updated(await api('/' + id + '/pause', {})); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function send(retry = false) {
    if (busy || room.status === 'running' || (!retry && !draft.trim())) return;
    setBusy(true); setError('');
    try {
      const message = {};
      if (!retry) {
        const text = draft.trim();
        message.text = text;
        if (finishReply && !text.includes('@')) message.handoff_to = null;
      }
      updated(await api('/' + id + (retry ? '/retry' : '/messages'), message));
      if (!retry) { setDraft(''); setCompletion(null); setFinishReply(false); }
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (!room) return <main className="loading">{error || '正在打开群聊…'}</main>;
  const members = [...room.members].sort((a,b) => Number(b.kind === 'bot') - Number(a.kind === 'bot'));
  const options = completion ? [{id:'@all',name:'all',role:'全体成员'}, ...members].filter(m =>
    (m.name + ' ' + (m.role || '')).toLowerCase().includes(completion.query.toLowerCase())) : [];
  const profile = members.find(m => panel === 'profile-' + m.id);
  const running = room.status === 'running';
  const memberName = target => room.members.find(m => m.id === target)?.name;
  const ai = room.members.filter(m => m.kind === 'ai');
  const editingMember = ai.find(m => m.id === panel);
  const memberLabel = m => m.kind === 'human' ? '你 · 真人成员' : m.kind === 'bot' ? '群管家 · 本地脚本' : ({
    pending: '正在初始化会话…', failed: '入群失败 · 点名可重试', legacy: '首次点名时同步群规'
  }[m.introStatus] || (agents.find(a => a.id === m.provider)?.name || m.provider) + ' · ' + (m.model || '默认模型'));
  const pendingTarget = room.members.find(m => m.id === room.target)?.introStatus === 'pending';
  const roster = <><div className="section-title"><h3>群成员 <small>{room.members.length}</small></h3>
    <button className="icon" disabled={running} onClick={() => setPanel('add')} aria-label="添加成员"><Plus size={17}/></button></div>
    {members.map((m, i) => <div className="member-row" key={m.id}><button className="member" onClick={() => mention(m)} title={'点名' + m.name}>
      <Avatar index={i} user={m.kind === 'human'}/><span><strong>{m.name}</strong><small title={m.introError}>{memberLabel(m)}</small></span></button>
      <button className="model-edit" aria-label={m.name + '的资料'} onClick={() => setPanel('profile-' + m.id)}>资料</button>
      {m.kind === 'ai' && <button className="model-edit" disabled={running} aria-label={'修改' + m.name + '的模型'} onClick={() => setPanel(m.id)}>模型</button>}</div>)}
    <button className="log-open" onClick={() => setPanel('manage')}>群聊设置</button>
    <div className="room-info"><h3>工作目录</h3><p><Folder size={15}/><code>{room.cwd}</code></p></div></>;
  return <div className="workspace">
    <header><div className="crumb"><button className="icon mobile-nav" aria-label="选择群聊" onClick={onMenu}><Menu size={20}/></button><Layers2 size={17}/> 工作台 <ChevronRight size={14}/> <b>{room.name}</b></div>
      <span className="local"><i/>本地工作区</span></header>
    <div className="columns"><main className="chat">
      <div className="chat-head"><div className="channel-icon"><Hash size={24}/></div><div><h1>{room.name}</h1><p>{room.members.length} 位成员</p></div>
        <button className="log-open" onClick={() => setPanel('log')}>群聊日志</button>
        <button className="icon roster-toggle" aria-label="查看群成员" onClick={() => setPanel('roster')}><UsersRound size={21}/></button></div>
      <div className={'stream' + (!room.messages.length ? ' empty' : '')} aria-live="polite">
        {!room.messages.length && <div className="welcome"><div className="welcome-art" aria-hidden="true">
          <div className="art-lines"/><div className="art-main"><Code2 size={33}/></div><div className="art-review"><Check size={22}/></div>
        </div><h2>{ai.length ? '从一次点名开始' : '群聊已就绪'}</h2><p>{ai.length ? '选择一位成员，发起这个群的第一条任务。' : '可以直接发送消息，也可以添加 AI 成员一起协作。'}</p>
          <div className="starters">{!ai.length && <button onClick={() => setPanel('add')}><Plus size={15}/>添加首位 AI 成员</button>}{ai.slice(0, 2).map(m => <button key={m.id} onClick={() => mention(m)}><AtSign size={15}/>{m.name}</button>)}</div></div>}
        {room.messages.map(m => m.author === 'system' ? <div className="notice" key={m.seq}>{m.text}</div> :
          <article key={m.seq}><Avatar user={m.author === 'user'} index={room.members.findIndex(x => x.id === m.memberId)}/>
            <div className="entry"><div className="by"><strong>{m.author === 'user' ? '你' : m.author}</strong><time>{new Date(m.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</time></div>
              <div className="body">{m.text}</div>{m.to && <small className="handoff">{recipients(m,memberName)}</small>}<ContextUsage message={m}/>{m.failed && <small className="error">交接失败</small>}</div>
          </article>)}
        {running && <p className="activity">{memberName(room.target)} {room.deliverAt ? '等待投递（3 秒）' : pendingTarget ? '正在准备会话…' : '正在回复…'}</p>}
        <div ref={tail}/>
      </div>
      <div className="compose-area">{error && <p role="alert" className="error">{error}</p>}
        {room.status === 'waiting' && room.replyTo && <div className="notice"><p role="status">{memberName(room.replyTo)} 点名了你。直接发送即可回复，也可以点名其他成员。</p>
          <label className="finish-reply"><input type="checkbox" checked={finishReply} onChange={e => setFinishReply(e.target.checked)}/>未指定接手人时，发到群里并结束本轮</label></div>}
        {running && <button className="resume" disabled={busy || room.pausing} onClick={pauseConversation}>{room.pausing ? '本次回复后暂停' : '暂停对话'}</button>}
        {room.status === 'paused' && room.target && <button className="resume" disabled={busy} onClick={() => send(true)}>继续本轮接力</button>}
        <div className="composer">{completion && <div className="mention-popup" role="listbox" aria-label="点名候选">
          {options.length ? options.map((m,i) => <button role="option" aria-selected={choice === i} key={m.id}
            onMouseDown={e => e.preventDefault()} onClick={() => mention(m)}>@{m.name} {m.id === '@all' && '· 全体成员'}</button>) : <small>没有匹配的成员</small>}</div>}<textarea ref={input} aria-label="群消息" value={draft} rows="2" maxLength={24000}
          onChange={e => { setDraft(e.target.value); detectMention(e.target); }} onClick={e => detectMention(e.target)} onBlur={() => setCompletion(null)} placeholder="输入消息，或 @成员 分配任务…"
          onKeyUp={e => { if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) detectMention(e.target); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (completion && e.key === 'Escape') { setCompletion(null); return; }
            if (completion && options.length && ['ArrowDown','ArrowUp','Tab','Enter'].includes(e.key) && !e.shiftKey) {
              e.preventDefault();
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setChoice((choice + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
              else mention(options[choice] || options[0]);
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); } }}/>
          <div className="compose-tools"><button className="mention" onClick={() => setPanel('mention')}><AtSign size={16}/> 点名成员</button>
            <button className="primary" onClick={() => send()} disabled={busy || running || !draft.trim()}><Send size={15}/>发送</button></div></div>
        <div className="keys">Enter 发送 <span>·</span> Shift + Enter 换行</div></div>
    </main><aside className="details">{roster}</aside></div>
    {(profile || panel === 'manage') && <Manage room={room} member={profile} close={() => setPanel('')} save={async values => {
      const next = await api('/' + id + (profile ? '/members/' + profile.id : ''), values, 'PATCH');
      updated(next); if (!profile) onRename(next);
    }} remove={async () => {
      const result = await api('/' + id + (profile ? '/members/' + profile.id : ''), {}, 'DELETE');
      if (profile) updated(result); else onDelete(id);
    }}/>}
    {panel === 'add' && <Setup type="member" agents={agents} cwd={room.cwd} close={() => setPanel('')} save={async values => updated(await api('/' + id + '/members', values))}/>}
    {editingMember && <Setup type="model" agents={agents} member={editingMember} close={() => setPanel('')} save={async values =>
      updated(await api('/' + id + '/members/' + editingMember.id + '/model', values))}/>}
    {panel === 'log' && <RoomLog room={room} close={() => setPanel('')}/>}
    {panel === 'roster' && <Modal title="群聊信息" close={() => setPanel('')}>{roster}</Modal>}
    {panel === 'mention' && <Modal title="点名成员" close={() => setPanel('')}>{members.map((m,i) => <button className="member" key={m.id} onClick={() => mention(m)}><Avatar index={i} user={m.kind === 'human'}/><span><strong>{m.name}</strong><small>{m.role}</small></span></button>)}</Modal>}
  </div>;
}

function App() {
  const [agents, setAgents] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [id, setId] = useState('');
  const [cwd, setCwd] = useState('');
  const [modal, setModal] = useState(false);
  const [nav, setNav] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api('').then(data => {
    setRooms(data.rooms); setCwd(data.cwd); setAgents(data.agents);
    const prev = localStorage.getItem('room');
    setId(data.rooms.find(r => r.id === prev)?.id || data.rooms[0]?.id);
  }).catch(e => setError(e.message)); }, []);
  function select(id) { setId(id); localStorage.setItem('room', id); setNav(false); }
  return <div className="app">{nav && <button className="scrim" onClick={() => setNav(false)} aria-label="收起导航"/>}
    <aside className={'sidebar' + (nav ? ' open' : '')}><div className="brand"><span className="mark"><MessagesSquare size={24}/></span>群间</div>
      <button className="new-room" onClick={() => { setNav(false); setModal(true); }}><Plus size={16}/> 新建群聊</button>
      <div className="nav-label">我的群聊 <span>{rooms.length}</span></div><nav>{rooms.map(r => <button key={r.id} className={r.id === id ? 'selected' : ''} onClick={() => select(r.id)}><MessageSquare size={17}/>{r.name}</button>)}</nav>
      <div className="runtime"><SquareTerminal size={19}/><div>本地运行时<small>{agents.filter(a => a.available).map(a => a.name).join(' · ')}</small></div></div></aside>
    {id ? <Conversation key={id} id={id} agents={agents} onRename={next => setRooms(old => old.map(r => r.id === next.id ? {id:r.id,name:next.name} : r))}
      onDelete={deleted => { const rest = rooms.filter(r => r.id !== deleted); setRooms(rest); select(rest[0]?.id || ''); }} onMenu={() => setNav(true)}/> : <main className="loading">{error || (cwd ? <button className="primary" onClick={() => setModal(true)}>新建群聊</button> : '正在载入工作台…')}</main>}
    {modal && <Setup type="room" cwd={cwd} close={() => setModal(false)} save={async values => {
      const r = await api('', values); setRooms(old => [...old, {id:r.id,name:r.name}]); select(r.id);
    }}/>}</div>;
}
createRoot(document.getElementById('root')).render(<App/>);
