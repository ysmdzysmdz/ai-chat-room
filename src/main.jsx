import MarkdownInput from './MarkdownInput.jsx';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createRoot } from 'react-dom/client';
import { maxFiles, maxFileBytes, maxTotalBytes, attachmentLimitHint } from '../shared/attachments.js';
import { privateDraft, broadcastId, broadcastLabel, mentionPrefix, mentionToken, parseMentions } from '../shared/mentions.js';
import {defaultSandbox, sandboxModes, unrestrictedPermissionLabel} from '../shared/permissions.js';
import { findGuide, guideLink, memberRoster, roomGuide } from '../shared/guide-links.js';
import { AtSign, Check, ChevronRight, Code2, FileText, Folder, Layers2, Menu, MessageSquare, MessagesSquare, Plus, ScanLine, Send, Square, SquareTerminal, UserRound, UsersRound, X } from 'lucide-react';
import './style.css';

async function api(url, input, method = 'POST') {
  let key=localStorage.getItem('private-view-v1');
  if(!key){key=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');localStorage.setItem('private-view-v1',key);}
  const response = await fetch('/api/rooms' + url, input === undefined ? {headers:{'X-Private-View':key}} : {
    method, headers: { 'Content-Type': 'application/json','X-Private-View':key }, body: JSON.stringify(input)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}
function modelLabel(provider, value) {
  if (provider !== 'dsh') return value || '默认模型';
  if (!value) return '沿用 DSH 会话模型';
  try {
    const route = JSON.parse(value);
    if (Array.isArray(route) && route.length === 2 && route.every(part => typeof part === 'string'))
      return route.join(' / ');
  } catch { /* ACP also permits plain string option values. */ }
  return value;
}
function Avatar({ index = 0, user = false }) {
  const Icon = user ? UserRound : index % 2 ? ScanLine : Code2;
  return <span className={'avatar ' + (user ? 'person' : index % 2 ? 'amber' : 'mint')}><Icon size={19}/></span>;
}
function Modal({ title, close, children, className, locked = false }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className={className} aria-label={title} onCancel={e=>{e.preventDefault();if(!locked) close();}}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon" aria-label="关闭" disabled={locked} onClick={close}><X/></button></div>{children}
  </dialog>;
}
const phases = {join:'入群初始化', reply:'群聊回复', format:'回复格式修正', handoff:'唤醒目标修正', lookup:'私下查询结果'};
const callStates = {running:'调用中', completed:'已返回', failed:'调用失败', cancelled:'用户已打断', interrupted:'已中断'};

const roomPath = id => '/by-name/' + encodeURIComponent(id);

function MemberContext({ roomId, member }) {
  const [calls, setCalls] = useState(null);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    api(roomPath(roomId) + '/calls?member=' + encodeURIComponent(member.logId || member.id))
      .then(rows => { if (active) { setCalls(rows); setError(''); } })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [roomId, member.id, member.logId, member.cursor, revision]);
  return <>
    <div className="log-meta"><span>群消息进度 · {member.cursor ? '至 #' + member.cursor : '尚未处理'}</span>
      <button onClick={() => refresh(n => n + 1)}>刷新记录</button></div>
    <p className="hint">按调用顺序显示群聊程序发给成员的原文及其返回。续接会话沿用先前历史，旧版调用未留存。</p>
    {error && <p className="error" role="alert">{error}</p>}
    {calls === null ? !error && <p>正在读取…</p> : !calls.length ? <p>暂无调用记录</p> :
      calls.map(c => <details className="call" key={c.id}><summary>{phases[c.phase]} · {callStates[c.status]} <time>{new Date(c.started).toLocaleString('zh-CN')}</time></summary>
        <p>运行配置 · {c.provider} / {modelLabel(c.provider, c.model)} · {c.effort || '默认思考程度'}</p>
        <p>输入会话 · <code>{c.inputSession || '新建会话'}</code></p>
        {c.outputSession && <p>返回会话 · <code>{c.outputSession}</code></p>}
        {c.context && <ContextUsage message={c}/>}
        {c.usage && <p>本次调用 tokens：输入 {c.usage.input ?? '未知'} · 缓存输入 {c.usage.cachedInput ?? '未知'} · 输出 {c.usage.output ?? '未知'}</p>}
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
function recipients(message) {
  const ids = Array.isArray(message.wake_who) ? message.wake_who : [message.wake_who];
  return ids.map(id => '@' + id).join(' ');
}
function AttachmentPreview({file,href}) {
  const [open,setOpen] = useState(false);
  return <><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起预览' : '预览'}</button>
    {open && (file.type.startsWith('image/') ? <img src={href+'?preview=1'} alt={file.name}/> :
      <pre aria-label="文本摘录">{file.excerpt}</pre>)}</>;
}
function encodeFile(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({name:file.name,data:reader.result.split(',')[1]});
    reader.onerror = () => reject(new Error('无法读取文件：' + file.name));
    reader.readAsDataURL(file);
  });
}
function previewUrl(roomId, file) {
  const guide = findGuide(file);
  const query = guide ? '/guides?file=' + encodeURIComponent(guide.file) : '/files?path=' + encodeURIComponent(file);
  return '/api/rooms' + roomPath(roomId) + query;
}
// In a filesystem path "%20" can be the literal filename. Preserve it before
// the Markdown renderer applies its normal URL encoding to link destinations.
function preservePathPercents() {
  function visit(node) {
    if (['link','definition','image'].includes(node.type) && /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(node.url))
      node.url = node.url.replaceAll('%', '%25');
    node.children?.forEach(visit);
  }
  return visit;
}
function localPath(href) {
  if (/^file:\/\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.hostname || url.search || url.hash) return '';
      href = url.pathname.replace(/^\/([a-z]:\/)/i, '$1');
    } catch { return ''; }
  }
  if (!/^(?:[a-z]:(?:\/|%5c)|\/(?!\/))/i.test(href)) return '';
  try {
    const path = decodeURIComponent(href).replace(/^\/(?=[a-z]:[\\/])/i, '');
    return /^[\\/]{2}|[\x00-\x1f]/.test(path) ? '' : path;
  } catch { return ''; }
}
function localFileHref(path) {
  const windows = /^[a-z]:[\\/]/i.test(path);
  const parts = (windows ? path.replaceAll('\\', '/') : path).split('/');
  return (windows ? 'file:///' : 'file://') + parts.map((part, index) =>
    windows && index === 0 ? part : encodeURIComponent(part)).join('/');
}
function chatUrl(url, key) {
  if (key !== 'href' && key !== 'src') return '';
  if (localPath(url) || (key === 'href' && findGuide(url))) return url;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}
const MarkdownBody = React.memo(function MarkdownBody({text, roomId, openGuide}) {
  const [image,setImage] = useState(null);
  const components = useMemo(() => ({
    table: ({children}) => <div className="md-table"><table>{children}</table></div>,
    a: ({href, children}) => {
      const guide = findGuide(href);
      const file = guide ? href : localPath(href);
      if (file) return <a className="guide-link" title={guide ? guide.file : file}
        href={guide ? previewUrl(roomId, file) : localFileHref(file)} onClick={event => {
        if (!openGuide || (guide && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey))) return;
        event.preventDefault();
        openGuide(file);
      }}><FileText size={14} aria-hidden="true"/>{children}</a>;
      return href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>;
    },
    img: ({src, alt}) => {
      if (!src) return <span className="md-image-label">[图片{alt ? '：' + alt : ''}]</span>;
      const path = localPath(src);
      const url = path ? previewUrl(roomId, path) + '&image=1' : src;
      return <button type="button" className="image-trigger" title="查看原图" onClick={event=>{
        event.preventDefault();
        event.stopPropagation();
        setImage({url, name:path?.split(/[\\/]/).pop() || alt || '图片'});
      }}><img className="preview-image" src={url}
        alt={alt || '图片'} loading="lazy" referrerPolicy="no-referrer"/></button>;
    }
  }), [roomId, openGuide]);
  return <><div className="body markdown-body"><Markdown skipHtml remarkPlugins={[remarkGfm,preservePathPercents]} urlTransform={chatUrl} components={components}>{text}</Markdown></div>
    {image && <Modal title={image.name} close={()=>setImage(null)} className="guide-dialog image-dialog">
      <ImageViewer src={image.url} name={image.name}/>
    </Modal>}</>;
});
function ImageViewer({src,name}) {
  const [actual,setActual] = useState(false);
  const label = actual ? '适应侧栏宽度' : '查看原始尺寸';
  return <div className="guide-content image-viewport">
    <button type="button" className="image-zoom" aria-pressed={actual} title={label} aria-label={label}
      onClick={()=>setActual(!actual)}>
      <img className="preview-image" src={src} alt={name} referrerPolicy="no-referrer"
        onLoad={({currentTarget:img})=>img.closest('dialog').style.setProperty('--picture-width',img.naturalWidth+'px')}/>
    </button>
  </div>;
}
function GuidePreview({roomId, file:initialFile, close}) {
  const [history,setHistory] = useState([initialFile]);
  const file = history.at(-1);
  function openGuide(path) {
    if (path !== file) setHistory(previous => [...previous,path]);
  }
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    setPreview(null);
    setError('');
    let imageUrl;
    fetch(previewUrl(roomId, file), {signal:request.signal})
      .then(async response => {
        if (!response.ok) throw new Error((await response.json()).error || '读取文档失败');
        if (response.headers.get('Content-Type')?.startsWith('image/')) {
          const blob = await response.blob();
          if (request.signal.aborted) return;
          imageUrl = URL.createObjectURL(blob);
          setPreview({imageUrl});
        } else if (response.headers.get('Content-Type')?.startsWith('application/json')) {
          const directory = await response.json();
          if (!request.signal.aborted) setPreview(directory);
        } else {
          const text = await response.text();
          if (!request.signal.aborted) setPreview({text});
        }
      })
      .catch(e => { if (!request.signal.aborted) setError(e.message); });
    return () => {
      request.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [roomId, file]);
  const name = findGuide(file)?.file ?? file.split(/[\\/]/).pop();
  return <Modal title={name} close={close} className={preview?.imageUrl ? 'guide-dialog image-dialog' : 'guide-dialog'}>
    <div className="guide-content">
      {history.length > 1 && <button onClick={() => setHistory(previous => previous.slice(0,-1))}>返回上一级</button>}
      {error ? <p role="alert" className="error">{error}</p> : !preview ? <p role="status">正在读取…</p> :
        preview.entries ? <div className="directory-preview">{preview.entries.length ? preview.entries.map(item =>
          <button key={item.path} onClick={() => openGuide(item.path)}>
            {item.directory ? <Folder size={18}/> : <FileText size={18}/>} {item.name}
          </button>) : <p>空文件夹</p>}</div> :
        preview.imageUrl ? <ImageViewer src={preview.imageUrl} name={name}/> :
        /\.(md|markdown)$/i.test(name) ? <MarkdownBody text={preview.text} roomId={roomId} openGuide={openGuide}/> : <pre>{preview.text}</pre>}
    </div>
  </Modal>;
}
const parallelSlotLabels = {waiting:'等待',responding:'回复中',completed:'已回复',interrupted:'已打断',failed:'失败'};
function ParallelRound({round, room, active, replies, renderMessage}) {
  const storageKey = 'ai-chat-parallel-tab:'+room.id+':'+round.id;
  const [selected,setSelected] = useState(() => {
    try { return sessionStorage.getItem(storageKey) || round.slots[0]?.runId; }
    catch { return round.slots[0]?.runId; }
  });
  const activeIndex = Math.max(0,round.slots.findIndex(slot=>slot.runId===selected));
  const slot = round.slots[activeIndex];
  const tabs = useRef([]);
  if (!slot) return null;
  const choose = (index,focus) => {
    const runId = round.slots[index].runId;
    setSelected(runId);
    try { sessionStorage.setItem(storageKey,runId); } catch { /* Selection still works in this view. */ }
    if (focus) tabs.current[index]?.focus();
  };
  const prefix = 'parallel-'+round.id;
  const result = replies.get(slot.messageSeq);
  return <section className="parallel-round" aria-label="并行发言">
    <p className="parallel-round-caption">并行发言</p>
    <div className="parallel-tabs" role="tablist" aria-label="并行成员">{round.slots.map((member,index) =>
      <button type="button" role="tab" id={prefix+'-tab-'+index} key={member.runId}
        aria-selected={index===activeIndex} aria-controls={prefix+'-panel'} tabIndex={index===activeIndex ? 0 : -1}
        ref={el=>{tabs.current[index]=el;}} onClick={()=>choose(index,false)} onKeyDown={event=>{
          const count=round.slots.length;
          const next={ArrowLeft:(index+count-1)%count,ArrowRight:(index+1)%count,Home:0,End:count-1}[event.key];
          if(next!==undefined){event.preventDefault();choose(next,true);}
        }}><strong>{member.memberId}</strong><small>{parallelSlotLabels[member.status]}</small></button>)}</div>
    <div id={prefix+'-panel'} role="tabpanel" aria-labelledby={prefix+'-tab-'+activeIndex}>
      {result?.parallelRoundId === round.id ? renderMessage(result,slot.runId) :
        <ParallelReplySlot key={slot.runId} slot={slot} roomId={room.id} active={active}
          avatarIndex={room.members.findIndex(member=>member.id===slot.memberId)}/>}
    </div>
  </section>;
}

function ParallelReplySlot({slot, roomId, active, avatarIndex}) {
  const [request,setRequest] = useState(null);
  const canInterrupt = active && ['waiting','responding'].includes(slot.status) && slot.runId && slot.canInterrupt !== false;
  const isInterrupting = slot.interrupting || request === 'pending';
  const stateText = {waiting:'等待发言…',responding:'正在组织语言…',completed:'已回复',interrupted:'已打断',failed:'回复失败'}[slot.status];
  async function interrupt() {
    if (!canInterrupt || isInterrupting) return;
    setRequest('pending');
    try {
      await api(roomPath(roomId)+'/interrupt',{memberId:slot.memberId,runId:slot.runId});
    } catch (error) { setRequest({error:error.message}); }
  }
  return <article aria-label={slot.memberId+' 的并行回复'}><Avatar index={avatarIndex}/>
    <div className="entry">
      <div className="by"><strong>{slot.memberId}</strong>
        {canInterrupt && <button type="button" className="icon reply-interrupt" aria-label={slot.localOnly ? '停止接收' : '打断回复'}
          title={slot.localOnly ? '停止接收（原窗口可能继续执行）' : '打断回复'} disabled={isInterrupting} onClick={interrupt}>
          <Square size={12} aria-hidden="true"/></button>}
        {slot.localOnly && <small>原窗口可能继续执行</small>}
      </div>
      <p className="parallel-reply-state" role={active ? 'status' : undefined}>{isInterrupting && ['waiting','responding'].includes(slot.status) ? '正在打断…' : stateText}</p>
      {(slot.error || request?.error) && <small className="error">{slot.error || request.error}</small>}
    </div>
  </article>;
}
function MessageBody({message, roomId, openGuide}) {
  // Keep historical welcomes clickable without rewriting the stored history.
  const text = message.kind === 'welcome' ? message.text
    .replaceAll('《群指南.md》', guideLink(roomGuide)).replaceAll('《群成员资料.md》', guideLink(memberRoster)) : message.text;
  return <>{text && <MarkdownBody text={text} roomId={roomId} openGuide={openGuide}/>}
    {message.attachments?.map(file => {
      const href = '/api/rooms' + roomPath(roomId) + '/attachments/' + file.id;
      return <div className="sent-file" key={file.id}><a href={href} download={file.name}>下载 · {file.name}</a>
        <small>{Math.ceil(file.size / 1024)} KiB</small>
        {(file.type.startsWith('image/') || file.excerpt) && <AttachmentPreview file={file} href={href}/>}
      </div>;
    })}</>;
}
function RoomLog({ room, close, openGuide }) {
  const [view, setView] = useState('');
  const historyMembers = [...room.members, ...(room.formerMembers || [])];
  const member = historyMembers.find(m => m.kind === 'ai' && 'context:' + (m.logId || m.id) === view);
  const authors = ['bot', 'human'].map(kind => room.members.find(m => m.kind === kind)).filter(Boolean);
  const author = authors.find(m => 'author:' + m.kind === view);
  const messages = !author ? room.messages : room.messages.filter(m => {
    // Steward announcements keep their kind even after a display-name change.
    if (['welcome', 'member-change', 'room-rename'].includes(m.kind)) return author.kind === 'bot';
    if (author.kind === 'human') return m.author === 'user';
    return m.author === author.id && m.author !== 'system' && m.author !== 'user' && !Object.hasOwn(m, 'context');
  });

  return <Modal title="群聊日志" close={close} className="log-dialog">
    <select aria-label="日志视图" value={view} onChange={e => setView(e.target.value)}>
      <option value="">完整聊天记录（{room.messages.length}）</option>
      <optgroup label="成员实际上下文">{historyMembers.filter(m => m.kind === 'ai').map(m =>
        <option key={m.logId || m.id} value={'context:' + (m.logId || m.id)}>{m.id}{m.logId ? '（已移除）' : ''} · 成员上下文</option>)}</optgroup>
      <optgroup label="成员发言记录">{authors.map(m =>
        <option key={m.kind} value={'author:' + m.kind}>{m.id} · 聊天记录</option>)}</optgroup>
    </select>
    <div className="log-content" key={view}>{member ? <MemberContext roomId={room.id} member={member}/> :
      messages.length ? messages.map(m => <section className="log-message" key={m.seq}>
        <div className="log-meta"><strong>#{m.seq}　{m.author === 'system' ? '系统' : m.authorName || (m.author === 'user' ? m.memberId : m.author)}{m.wake_who && ' → ' + recipients(m)}</strong>
          {m.at && <time>{new Date(m.at).toLocaleString('zh-CN')}</time>}</div>
        <MessageBody message={m} roomId={room.id} openGuide={openGuide}/><ContextUsage message={m}/>{m.failed && <small className="error">唤醒失败</small>}
      </section>) : <p className="hint">{author ? '暂无该成员的发言' : '暂无群消息'}</p>}</div>
  </Modal>;
}
function DirectoryPicker({ cwd, close, select }) {
  const [request, setRequest] = useState({ path: cwd });
  const [listing, setListing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const currentPath = useRef(null);

  useEffect(() => {
    let active = true;
    api('/directories', request).then(result => {
      if (active) setListing(result);
    }).catch(e => {
      if (active) setError(e.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [request]);
  useEffect(() => { currentPath.current?.focus(); }, [listing]);

  function browse(path) {
    setLoading(true);
    setError('');
    setRequest({ path });
  }

  return <Modal title="选择工作目录" close={close} className="directory-dialog">
    {listing && <>
      <p tabIndex={-1} ref={currentPath} className="directory-path"><code>{listing.path ?? '所有驱动器'}</code></p>
      <div className="directory-nav">
        {listing.parent && <button onClick={() => browse(listing.parent)} disabled={loading}>上一级</button>}
        {listing.windows && listing.path !== null && <button onClick={() => browse(null)} disabled={loading}>所有驱动器</button>}
      </div>
      {listing.entries.length > 0 ? <ul className="directory-list" aria-label="子目录">
        {listing.entries.map(entry => <li key={entry.path}><button disabled={loading} onClick={() => browse(entry.path)}>
          <Folder size={16}/><span>{entry.name}</span><ChevronRight size={16}/>
        </button></li>)}
      </ul> : <p className="hint">没有子目录</p>}
    </>}
    {loading && <p className="hint" role="status">正在读取目录…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {error && !listing && <button className="directory-fallback" onClick={() => browse()}>打开启动目录</button>}
    <button className="primary full" disabled={loading || !listing?.path} onClick={() => select(listing.path)}>选择此目录</button>
  </Modal>;
}

function PermissionSelect({label, name, value = defaultSandbox}) {
  return <label>{label}<select name={name} defaultValue={value}>
    {Object.entries(sandboxModes).map(([mode, title]) => <option key={mode} value={mode}>{title}（{mode}）</option>)}
  </select></label>;
}

function ProviderSettings({agent, close, refresh}) {
  const [mode,setMode]=useState('preset');
  const [preset,setPreset]=useState(null);
  const [loadError,setLoadError]=useState('');
  const root='/agents/'+agent.id+'/model-providers';
  useEffect(()=>{
    let active=true;
    api(root+'/settings').then(value=>{if(active)setPreset(value);}).catch(e=>{if(active)setLoadError(e.message);});
    return ()=>{active=false;};
  },[root]);
  const [busy,setBusy]=useState(false);
  return <Modal title={agent.name+' 运行器设置'} close={close} locked={busy}>
    <div className="provider-tabs" aria-label="提供方类型">{[['preset','第三方模型提供商'],['custom','自定义模型 API']].map(([id,label])=>
      <button type="button" key={id} disabled={busy} aria-pressed={id===mode} onClick={()=>setMode(id)}>{label}</button>)}</div>
    {mode==='preset' && !preset ? <p role="status">{loadError || '正在读取提供商配置…'}</p> :
      <ProviderForm key={mode} {...{mode,preset,root,close,refresh,busy,setBusy}}/>}
  </Modal>;
}

function ProviderForm({mode,preset,root,close,refresh,busy,setBusy}) {
  const builtIn=mode==='preset';
  const [models,setModels]=useState(builtIn?preset.models:[]);
  const [baseURL,setBaseURL]=useState(builtIn?preset.baseURL:'');
  const [modelInputs,setModelInputs]=useState({});
  const configured=builtIn && baseURL===preset.baseURL ? preset.modelInputs ?? {} : {};
  const displayedInputs=new Map(Object.entries({...configured,...modelInputs}));
  const [message,setMessage]=useState('');
  const [saved,setSaved]=useState(false);
  const form=useRef(null);
  function values() {
    const data=Object.fromEntries(new FormData(form.current));
    const ids=[...new Set(models.map(id=>id.trim()).filter(Boolean))];
    return {...data,mode,models:ids,modelInputs:Object.fromEntries(ids.filter(id=>Object.hasOwn(modelInputs,id)).map(id=>[id,modelInputs[id]]))};
  }
  async function perform(save) {
    const data=values();
    setBusy(true); setMessage('');
    try {
      if(!save) {
        const rows=await api(root+'/discover',data);
        setModels(current=>[...new Set([...current.filter(Boolean),...rows])]);
        setMessage(rows.length?'已获取 '+rows.length+' 个模型':'目录为空，可手动添加模型');
        return;
      }
      if(!data.models.length && builtIn) data.models=await api(root+'/discover',data);
      const result=await api(root,data);
      form.current.elements.apiKey.value='';
      setSaved(true); refresh();
      setMessage(result.verified?'已注册，模型已出现在运行器列表中。':'配置已保存，运行器尚未列出全部模型。');
    } catch(error) { setMessage(error.message); }
    finally { setBusy(false); }
  }
  const keyField=<label>API 密钥<input name="apiKey" type="password" autoComplete="new-password"
    placeholder={builtIn?'留空沿用现有认证（OPENCODE_API_KEY）':'输入 API 密钥'}/></label>;
  return <form ref={form} onSubmit={e=>{e.preventDefault();perform(true);}}>
    <fieldset disabled={busy || saved} className="provider-fields">
      {builtIn ? <>
        <label>提供商<select name="id"><option>opencode-go</option></select></label>
        {keyField}
        <small>{preset.hasKey?'已检测到本机认证配置。':'可输入 API 密钥，或在启动环境中设置 OPENCODE_API_KEY。'}</small>
        <details><summary>自定义设置</summary>
          <label>API 地址<input name="baseURL" type="url" value={baseURL} onChange={e=>{setBaseURL(e.target.value);setModelInputs({});}}/></label>
          <label>重试策略<select name="retry" defaultValue={preset.retry}><option value="normal">默认（仅临时错误）</option><option value="always">持续重试直到成功或取消</option></select></label>
        </details>
      </> : <>
        <label>提供方 ID<input name="id" placeholder="acme-gateway" required pattern="[a-z][a-z0-9\-]{0,62}"/></label>
        <label>显示名称<input name="displayName" maxLength={100}/></label>
        <label>API 地址<input name="baseURL" type="url" required placeholder="https://gateway.example/v1"/></label>
        <label>API 协议<select name="api"><option value="openai-completions">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic-messages">Anthropic Messages</option><option value="google-generative-ai">Gemini</option></select></label>
        {keyField}
      </>}
      <div className="provider-catalog"><strong>模型目录</strong><button type="button" onClick={()=>perform(false)}>获取可用模型</button></div>
      {!models.length && <small>可从接口获取模型，或手动添加模型 ID。</small>}
      <div className="provider-models">{models.map((id,i)=><div key={i}><input aria-label={'模型 ID '+(i+1)} value={id}
        onChange={e=>setModels(models.map((old,k)=>k===i?e.target.value:old))}/>
        <select aria-label={'模型输入能力 '+(i+1)} disabled={!id.trim()}
          value={displayedInputs.get(id.trim()) ?? 'auto'}
          onChange={e=>setModelInputs({...modelInputs,[id.trim()]:e.target.value})}>
          <option value="auto">沿用 DSH 配置</option><option value="text">仅文字</option><option value="image">文字和图片</option>
        </select><button type="button" aria-label={'移除模型 '+(i+1)} onClick={()=>setModels(models.filter((_,k)=>k!==i))}>移除</button></div>)}</div>
      <button type="button" onClick={()=>setModels([...models,''])}>＋ 添加模型</button>
    </fieldset>
    {message && <p role="status">{message}</p>}
    <div className="provider-actions">{saved ? <button type="button" onClick={close}>返回模型选择</button> : <>
      <button type="button" disabled={busy} onClick={close}>取消</button>
      <button className="primary" disabled={busy || (!builtIn && !models.some(id=>id.trim()))}>{busy?'处理中…':builtIn?'保存':'创建提供方'}</button></>}</div>
  </form>;
}

function HostPicker({roomId}) {
  const [rows,setRows] = useState([]);
  const [selected,setSelected] = useState('');
  const [error,setError] = useState('');
  const [revision,refresh] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await api(roomPath(roomId)+'/dsh-host-pairs');
        if (!active) return;
        setRows(data);
        setSelected(id => data.some(row => row.bindingId === id) ? id : '');
        setError('');
      } catch (e) {
        if (active) setError(e.message);
      }
    }
    load();
    const timer = setInterval(load, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [roomId,revision]);
  const current = rows.find(p => p.bindingId === selected);
  return <section className="host-guide">
    <p>在想要加入的 DSH 会话里输入 <code>/ai-chat-room</code>，会话会自动出现在这里。</p>
    <div className="host-heading"><label htmlFor="host-session">待添加的会话</label>
      <button type="button" onClick={()=>refresh(n=>n+1)}>刷新</button>
    </div>
    <select id="host-session" name="hostBindingId" required value={selected} onChange={e=>setSelected(e.target.value)}>
      <option value="" disabled>{rows.length ? '选择原会话' : '等待 DSH 登记会话…'}</option>
      {rows.map(p=><option key={p.bindingId} value={p.bindingId}>{p.memberId || p.title || p.cwd} · {p.sessionId}</option>)}
    </select>
    {error && <p role="alert" className="error">{error}</p>}
    {current && <p>工作目录：{current.cwd}{current.memberId && '（旧版配对，成员名须为「'+current.memberId+'」）'}</p>}
    <details>
      <summary>首次使用？安装 DSH 插件</summary>
      <p>在 ai-chat-room 项目目录运行一次，完成后重启 DSH Web。</p>
      <pre><code>npm run install:dsh</code></pre>
      <p>每个会话可绑定一名群成员。在 DSH 输入 <code>/ai-chat-room off</code> 可撤销或解除绑定，之后可重新登记。Desktop 尚未验证。</p>
    </details>
    <small>沿用原会话的模型、工具和审批。群友看不到原历史，但回复可能引用其中的内容。</small>
  </section>;
}

function ChatGPTPicker({roomId}) {
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await api(roomPath(roomId) + '/chatgpt-chats');
        if (!active) return;
        const chats = data.chats || [];
        if (data.current && !chats.some(row => row.id === data.current.id)) chats.unshift({...data.current, active: true});
        setRows(chats);
        setSelected(id => chats.some(row => row.id === id) ? id : '');
        setError('');
      } catch (e) {
        if (active) { setRows([]); setError(e.message); }
      }
    }
    load();
    const timer = setInterval(load, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [roomId, revision, starting]);
  async function startDebug() {
    if (!window.confirm('将结束正在运行的 ChatGPT 桌面端，并以调试模式重启（本机 127.0.0.1:9222）。进行中的生成会被中断。继续？')) return;
    setStarting(true);
    try { await api('/chatgpt-start', {}); refresh(n => n + 1); }
    catch (e) { setError(e.message); }
    finally { setStarting(false); }
  }
  const kindLabel = kind => kind === 'local' ? ' · Codex 本地' : kind === 'chatgpt' ? ' · 云会话' : kind === 'dot' ? ' · Dot 会话' : '';
  return <section className="host-guide">
    <p>点名后，群聊程序会把未读消息发进所选 ChatGPT 会话，等回复完成再带回群里。群友看不到原历史，但回复可能引用其中的内容。</p>
    <div className="host-heading"><label htmlFor="chatgpt-chat">ChatGPT 桌面端的会话</label>
      <button type="button" onClick={() => refresh(n => n + 1)}>刷新</button>
    </div>
    <select id="chatgpt-chat" name="chatgptChatId" required value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="" disabled>{rows.length ? '选择原会话' : starting ? '正在启动调试模式…' : '等待连接 ChatGPT 桌面端…'}</option>
      {rows.map(row => <option key={row.id} value={row.id}>{row.title}{row.active ? '（当前打开）' : ''}{kindLabel(row.kind)}</option>)}
    </select>
    {error && <p role="alert" className="error">{error}</p>}
    <button type="button" disabled={starting} onClick={startDebug}>{starting ? '正在以调试模式启动…' : '以调试模式重启 ChatGPT 桌面端'}</button>
    <details>
      <summary>列表为空或提示未连接？</summary>
      <p>桥接需要桌面端带调试端口运行。点上方按钮会自动重启桌面端；也可手动运行：</p>
      <pre><code>powershell -ExecutionPolicy Bypass -File server\chatgpt-debug-start.ps1</code></pre>
      <p>调试端口只对本机开放。日常使用时从图标正常启动即可（无调试端口，桥接功能暂停）。</p>
    </details>
  </section>;
}

function Setup({ type, roomId, cwd, close, save, agents = [], member, defaultPermission, messages = [] }) {
  const [historyMode, setHistoryMode] = useState('none');
  const [selectedMessages, setSelectedMessages] = useState([]);
  const group = type === 'room';
  const editing = type === 'model';
  const [provider, setProvider] = useState(member?.provider || 'codex');
  const [model, setModel] = useState(member?.model || '');
  const [modelLookup, setModelLookup] = useState(null);
  const agent = agents.find(a => a.id === provider);
  const caps = agent?.capabilities ?? {};
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [revision,setRevision]=useState(0);
  const liveModels = agent?.liveModels;
  useEffect(() => {
    if (group || !liveModels) return;
    let active = true;
    api('/agents/' + encodeURIComponent(provider) + '/models')
      .then(rows => { if (active) setModelLookup({provider, rows}); })
      .catch(() => { if (active) setModelLookup({provider, failed:true}); });
    return () => { active = false; };
  }, [group, provider, liveModels, revision]);
  const lookup = modelLookup?.provider === provider ? modelLookup : null;
  const models = lookup?.rows ?? agent?.models ?? [];
  const source = liveModels ? (lookup?.failed ? (provider === 'dsh' ? 'DSH 模型查询失败，请检查 ACP 配置后重新打开' : 'CLI 查询失败，显示本地缓存') : lookup ? '来自本机 ' + agent.name : '正在查询本机 CLI…')
    : models.length ? '来自本地缓存' : '该运行器未提供模型列表，可手动输入';
  const selected = models.find(m => m.id === model);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [directory, setDirectory] = useState(() => group ? localStorage.getItem('lastRoomCwd') || cwd : cwd);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const directoryButton = useRef(null);

  function closeDirectoryPicker() {
    setPickingDirectory(false);
    requestAnimationFrame(() => directoryButton.current?.focus());
  }

  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (!values.role?.trim()) delete values.role;
    if (type === 'reset') {
      values.role ??= '';
      values.model ??= '';
      values.effort ??= '';
    }
    if (type === 'reset' && historyMode === 'all') values.historyMessages = messages.filter(m => !m.privateTo && m.author !== 'system').map(m => m.seq);
    if ((type === 'member' || type === 'reset') && historyMode !== 'all')
      values.historyMessages = historyMode === 'selected' ? selectedMessages : [];
    if (group) values.limit = Number(values.limit);
    setBusy(true);
    try { await save(values); close(); } catch (e) { setError(e.message); setBusy(false); }
  }
  return <><Modal title={group ? '新建群聊' : editing ? member.id + '的模型设置' : type === 'reset' ? '重置上下文' : '添加 AI 成员'} close={close}><form onSubmit={submit}>
    {!editing && <label>{group ? '群聊名称' : '成员名称'}<input name="name" defaultValue={member?.id} required maxLength={group ? 60 : 30} autoFocus/></label>}
    {!group && !editing && <><label>Agent 类型<select name="provider" value={provider} onChange={e => { setProvider(e.target.value); setModel(''); }}>
      {agents.map(a => <option key={a.id} value={a.id} disabled={!a.available}>{a.name}{a.available ? '' : '（尚未接入）'}</option>)}
    </select></label>
    {provider === 'dsh-host' && type === 'member' && <HostPicker roomId={roomId}/>}
    {provider === 'chatgpt' && type === 'member' && <ChatGPTPicker roomId={roomId}/>}
    <label>简介<textarea name="role" defaultValue={member?.role} maxLength={500} rows="3"/></label></>}
    {(type === 'member' || type === 'reset') && <>
      <label>入群前可见的消息<select value={historyMode} onChange={e => setHistoryMode(e.target.value)}>
        <option value="all">全部历史消息</option><option value="none">仅入群后的消息</option><option value="selected">选择历史消息</option>
      </select></label>
      {historyMode === 'selected' && <fieldset className="history-picker"><legend>勾选要发给成员的历史消息</legend>
        {messages.filter(m => !m.privateTo && m.author !== 'system').map(m => <label key={m.seq}>
          <input type="checkbox" checked={selectedMessages.includes(m.seq)} onChange={e => {
            const checked = e.target.checked;
            setSelectedMessages(ids => checked ? [...ids, m.seq] : ids.filter(id => id !== m.seq));
          }}/>
          <span>#{m.seq} · {m.memberId ?? m.authorName ?? m.author}　{m.text} {m.attachments?.map(a => a.name).join('、')}</span>
        </label>)}
        {!messages.some(m => !m.privateTo && m.author !== 'system') && <small>暂无历史消息</small>}
      </fieldset>}
    </>}
    {!group && !editing && (caps.permissions ? <PermissionSelect label="成员权限" name="permission" value={defaultPermission}/> :
      <label>运行器未提供权限隔离<select key={provider} name="permission" defaultValue={member?.provider === provider ? member.permission : ''} required>
        <option value="" disabled>请选择是否授权，不会沿用群默认权限</option>
        <option value="danger-full-access">明确允许不受限运行</option>
      </select></label>)}
    {!group && provider === 'dsh' && <p className="hint">新会话使用 DSH 配置的模型，续接时沿用会话模型。指定模型后，下次点名生效。</p>}
    {!group && provider === 'chatgpt' && <p className="hint">沿用原会话的模型、历史和工具。回复可能较慢，可随时点击「打断」；中断不会撤销已进入原会话的消息。</p>}
    {!group && caps.models && <><label>模型<select aria-label="模型" name="model" value={model} onChange={e => setModel(e.target.value)}>
      <option value="">{provider === 'dsh' ? '沿用 DSH 会话模型' : 'CLI 默认模型'}</option>{model && model !== '@custom' && !selected && <option value={model}>{modelLabel(provider,model)}</option>}
      {models.map(m => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}{provider !== 'dsh' && <option value="@custom">手动输入…</option>}</select></label>
      {model === '@custom' && <label>模型 ID<input name="model" required maxLength={200}/></label>}
      {caps.efforts && <label>思考程度<select key={model} name="effort" defaultValue={model === member?.model ? member.effort || '' : ''}>
        <option value="">CLI 默认</option>{Array.from(new Set([...(selected?.efforts || []), ...(model === member?.model && member.effort ? [member.effort] : [])])).map(e => <option key={e}>{e}</option>)}</select></label>}
      <p className="hint">{source}{selected?.contextCapacity ? ' · 标称上下文上限 '+selected.contextCapacity.toLocaleString()+' tokens' : ''}</p></>}
    {!group && caps.registerModelProvider && <button type="button" onClick={()=>setSettingsOpen(true)}>{agent.name} 运行器设置 · 添加第三方模型</button>}
    {!editing && !['dsh-host','chatgpt'].includes(provider) && <div className="directory-field">
      <input type="hidden" name="cwd" value={directory}/>
      <button className="directory-trigger" type="button" aria-haspopup="dialog" ref={directoryButton} disabled={busy}
        onClick={() => setPickingDirectory(true)}>
        <span>工作目录</span>
        <span className="directory-value"><Folder size={16}/><code>{directory}</code><ChevronRight size={16}/></span>
      </button>
    </div>}
    {group && <><label>每轮最多回复数<input name="limit" type="number" min="1" max="30" defaultValue="6"/></label>
      <p className="hint">新群包含你和群管家，可按需添加 AI 成员。</p></>}
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary full" disabled={busy}>{group ? '创建群聊' : editing ? '保存模型' : type === 'reset' ? '确认接替' : '添加成员'}</button>
  </form></Modal>
    {settingsOpen && <ProviderSettings agent={agent} close={()=>setSettingsOpen(false)} refresh={()=>setRevision(n=>n+1)}/>}
    {pickingDirectory && <DirectoryPicker cwd={directory} close={closeDirectoryPicker} select={path => {
      setDirectory(path);
      if (group) localStorage.setItem('lastRoomCwd', path);
      closeDirectoryPicker();
    }}/>}
  </>;
}

function RuntimeReport({room, close, agents}) {
  const members = room.members.filter(m => m.kind === 'ai');
  const [member, select] = useState(members[0]?.id || '');
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const caps=agents.find(a=>a.id===members.find(m=>m.id===member)?.provider)?.capabilities;
  async function check(live) {
    setBusy(true); setReport(null); setError('');
    try { setReport(await api(roomPath(room.id) + '/report', {member, live})); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <Modal title="系统运行报告" close={close} className="runtime-report">
    {members.length ? <>
      <label>测试成员<select value={member} disabled={busy} onChange={e => {select(e.target.value); setReport(null); setError('');}}>
        {members.map(m => <option key={m.id} value={m.id}>{m.id} · {m.provider || 'codex'}</option>)}
      </select></label>
      <p>快速检查列出运行器已接入的能力和最近调用。真实测试会调用模型；仅在支持会话续接时测试第二轮。</p>
      <div className="manage-actions"><button disabled={busy} onClick={() => check(false)}>快速检查</button>
        <button className="primary" disabled={busy || !caps?.shellProbe} onClick={() => check(true)}>真实会话测试</button></div>
    </> : <p>请先在本群添加一位 AI 成员。</p>}
    {busy && <p role="status">正在检查…</p>}
    {error && <p role="alert">{error}</p>}
    {report && <section aria-live="polite"><p>{new Date(report.at).toLocaleString()}</p>
      {report.checks.map(check => <section key={check.name}><strong>{check.name} · {check.status}</strong><pre>{check.detail}</pre></section>)}
    </section>}
  </Modal>;
}

function RoomSettings({room, close, save, openReport}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    try { await save({...values,limit:Number(values.limit),dshPromptTimeoutMinutes:Number(values.dshPromptTimeoutMinutes),codexPromptTimeoutMinutes:Number(values.codexPromptTimeoutMinutes)}); close(); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return <Modal title="群聊设置" close={close}>
    <button type="button" className="report-trigger" onClick={openReport}><SquareTerminal size={16} aria-hidden="true"/>系统运行报告</button>
    <form onSubmit={submit}>
      <label>每轮最多回复数<input name="limit" type="number" min="1" max="30" step="1" required defaultValue={room.limit ?? 6}/></label>
      <PermissionSelect label="成员默认权限" name="defaultPermission" value={room.defaultPermission}/>
      <p className="hint">添加新成员时预选此权限，可为每位新成员单独选择。</p>
      {['DSH','Codex'].map(name => {const key=name.toLowerCase()+'PromptTimeoutMinutes'; return <label key={key}>{name} 首段正文超时（分钟）<input type="number" name={key} min="1" max="60" step="1" required defaultValue={room[key] ?? (name==='Codex'?5:3)} aria-describedby="first-text-help"/></label>;})}
      <p className="hint" id="first-text-help">收到首段非空回复正文后不再自动超时；思考和工具输出不算正文。Codex 可能在整段完成后才报告正文。</p>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy || room.status === 'running'}>保存设置</button>
    </form>
  </Modal>;
}

function Manage({ room, member, close, save, remove, agents, reset }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sessions, setSessions] = useState(false);
  const [metrics,setMetrics]=useState(undefined);
  const [reading,setReading]=useState(false);
  async function readContext() {
    setReading(true);setError('');
    try {setMetrics((await api(roomPath(room.id)+'/members/'+encodeURIComponent(member.id)+'/context')).context);}
    catch(e) {setError(e.message);} finally {setReading(false);}
  }
  const item = member || room;
  const caps = agents.find(a=>a.id===member?.provider)?.capabilities;
  if (confirming) return <Modal key="delete-room" title="确认删除群聊" close={close} locked={busy}>
    <p>确认删除「{room.name}」？群消息、附件和调用日志将永久删除。</p>
    <p>将删除成员第二工作目录及其中的文件（包括手写的 SECOND-AGENTS.md 和工作成果）。这些目录将移出工作区并保留本地归档；主要工作目录不受影响。</p>
    {agents.some(a=>a.capabilities?.removeSession) && <label className="delete-session-option"><input type="checkbox" checked={sessions} disabled={busy} onChange={e=>setSessions(e.target.checked)}/>同时删除支持清理的运行器为本群创建的会话记录</label>}
    <p className="hint">仅清理可确认由本群创建的会话；其他群共用或来源不明的记录会保留。</p>
    {error && <p role="alert">{error}</p>}
    <div className="manage-actions"><button disabled={busy} onClick={()=>{setSessions(false);setError('');setConfirming(false);}}>取消</button>
      <button className="danger" disabled={busy} onClick={async()=>{setBusy(true);try {await remove({deleteAgentSessions:sessions});close();} catch(e){setError(e.message);setBusy(false);}}}>确认删除</button></div>
  </Modal>;
  async function submit(event) {
    event.preventDefault();
    const deleting = event.nativeEvent.submitter?.value === 'delete';
    if (deleting && !member) {setError('');setConfirming(true);return;}
    if (deleting && !window.confirm('确认移除成员「' + item.id + '」？移除后将保留历史消息和调用日志。')) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (!values.role?.trim()) delete values.role;
    setBusy(true);
    try {
      if (deleting) await remove(); else await save(values);
      close();
    } catch (e) { setError(e.message); setBusy(false); }
  }
  return <Modal title={member ? '成员资料' : '群聊资料'} close={close}><form onSubmit={submit}>
    <label>{member ? '成员名称' : '群聊名称'}<input name="name" defaultValue={item.id} maxLength={member ? 30 : 60} required/></label>
    {member && <label>简介<textarea name="role" defaultValue={member.role} readOnly={member.kind === 'bot'} maxLength={500}/></label>}
    <dl className="profile-info">
      {member && <><dt>成员类型</dt><dd>{member.provider || (member.kind === 'bot' ? '本地脚本' : '真人')}</dd></>}
      {member?.secondWorkspace && <><dt>第二工作目录</dt><dd>{member.secondWorkspace}</dd></>}
      {item.cwd && <><dt>主要工作目录</dt><dd>{item.cwd}</dd></>}
      {member?.kind === 'ai' && <><dt>模型 / 思考程度</dt><dd>{modelLabel(member.provider, member.model)} / {member.effort || '默认'}</dd>
        <dt>成员权限</dt><dd>{caps?.permissions ? sandboxModes[member.permission ?? defaultSandbox] : unrestrictedPermissionLabel(member.permission)}</dd>
        <dt>会话 ID</dt><dd>{member.sessionId || member.hostBinding?.sessionId || member.chatgptChat?.id || '尚未建立'}</dd>
        {member.chatgptChat && <><dt>ChatGPT 原会话</dt><dd>{member.chatgptChat.title}</dd></>}
        {member.hostBinding?.registeredAs && <><dt>DSH 接入端</dt><dd>
          {['Desktop','Web'].map(label=><button key={label} type="button" disabled={busy || room.status==='running'} onClick={async()=>{
            if(!window.confirm('将「'+member.id+'」切换到 '+label+' 的同一会话？将使用该端的模型和工具权限，原端解除绑定。未保存的资料修改会丢失。'))return;
            setBusy(true);
            try{await save({switchHost:label.toLowerCase()});close()}catch(e){setError(e.message);setBusy(false)}
          }}>切换到 {label}</button>)}
        </dd></>}
        <dt>会话续接</dt><dd>{caps?.resume ? '已接入' : '未接入，每次重新发送上下文'}</dd>
        {caps?.context && <><dt>会话上下文</dt><dd><button type="button" disabled={reading || !member.sessionId} onClick={readContext}>查询最近记录</button>
          {metrics ? ' '+metrics.used+' / '+metrics.capacity+' tokens' : metrics===null || !member.sessionId ? ' 暂无可验证记录' : ''}</dd></>}</>}
    </dl>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="manage-actions"><button className="primary" disabled={busy}>保存更改</button>
      {member?.kind === 'ai' && <button type="button" disabled={busy || room.status === 'running'} onClick={reset}>重置上下文</button>}
      {(!member || member.kind === 'ai') && <button className="danger" value="delete" formNoValidate disabled={busy}>{member ? '移除成员' : '删除群聊'}</button>}</div>
  </form></Modal>;
}

function Conversation({ id, onMenu, agents, onRename, onDelete }) {
  const [room, setRoom] = useState(null);
  const [guide, setGuide] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const fileInput = useRef(null);
  async function stageFiles(added) {
    if (!added.length || busy) return;
    if(/^\/私聊(?:\s|$)/u.test(draft.trimStart())){setError('私聊不支持上传共享附件');return;}
    const next = added;
    if (next.length > maxFiles || next.some(f => f.size > maxFileBytes) || next.reduce((n,f) => n+f.size,0) > maxTotalBytes) {
      setError(attachmentLimitHint); return;
    }
    const start = input.current.selectionStart;
    const end = input.current.selectionEnd;
    setBusy(true);
    try {
      const attachments = await Promise.all(next.map(encodeFile));
      const links = await api(roomPath(id)+'/uploads',{attachments});
      const before = draft.slice(0,start);
      const after = draft.slice(end);
      const inserted = (before && !/\s$/.test(before) ? ' ' : '') + links.join('\n') + (after && !/^\s/.test(after) ? ' ' : '');
      setDraft(before+inserted+after);
      setCompletion(null);
      setError('');
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(start+inserted.length,start+inserted.length);
      });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  function pasteFiles(event) {
    const clipboard = event.clipboardData;
    const pasted = clipboard.files.length ? Array.from(clipboard.files) :
      Array.from(clipboard.items).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
    if (pasted.length) { event.preventDefault(); stageFiles(pasted); }
  }
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState('');
  const [completion, setCompletion] = useState(null);
  const [choice, setChoice] = useState(0);
  const selectedOption = useRef(null);
  useEffect(() => {
    selectedOption.current?.scrollIntoView({block:'nearest', inline:'nearest', container:'nearest'});
  }, [choice, completion]);
  const input = useRef(null);
  const streamEl = useRef(null);
  const streamContent = useRef(null);
  const following = useRef(true);
  const [detached,setDetached] = useState(false);
  function jumpToLatest() {
    following.current=true;
    setDetached(false);
    const el=streamEl.current;
    if (el) el.scrollTop=el.scrollHeight;
  }
  function trackReadingPosition(e) {
    const el=e.currentTarget;
    following.current=el.scrollHeight-el.clientHeight-el.scrollTop<=40;
    setDetached(!following.current);
  }
  useLayoutEffect(() => {
    const el=streamEl.current, content=streamContent.current;
    if (!el || !content) return;
    jumpToLatest();
    // Observe only geometry: polling the same room must not move the viewport.
    // Follow intent is captured by scroll events, before any later content growth.
    const resize=new ResizeObserver(()=>{
      if (following.current && el.scrollHeight-el.clientHeight-el.scrollTop>1) el.scrollTop=el.scrollHeight;
    });
    resize.observe(el); resize.observe(content);
    return ()=>resize.disconnect();
  },[room?.id]);
  const [preview,setPreview] = useState(null);
  const [interruptRequest,setInterruptRequest] = useState(null);
  const streamMember = room?.status === 'running' && room.members.find(m => m.id === room.target && m.provider === 'dsh')?.id;
  useEffect(() => {
    setPreview(null);
    if (!streamMember) return;
    const events = new EventSource('/api/rooms' + roomPath(id) + '/preview');
    let active = true, last = null;
    events.onmessage = async event => {
      const next = JSON.parse(event.data);
      const previous = last;
      last = next;
      if (previous && !next) {
        const version = revision.current;
        try {
          const current = await api(roomPath(id));
          if (active && !last && version === revision.current) setRoom(current);
        } catch { /* The regular room poll also reconciles completed calls. */ }
      }
      if (active && last === next) setPreview(next);
    };
    return () => { active = false; events.close(); };
  },[id,streamMember]);
  const revision = useRef(0);
  useEffect(() => {
    let alive = true, timer;
    async function poll() {
      const version = revision.current;
      try {
        const next = await api(roomPath(id));
        if (alive && version === revision.current) setRoom(next);
      } catch (e) { if (alive) setError(e.message); }
      if (alive) timer = setTimeout(poll, 850);
    }
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [id]);

  function updated(next) { revision.current++; setRoom(next); }
  function mention(member) {
    const offset=draft.match(/^\s*\/私聊\s+/u)?.[0].length??0;
    const start = completion?.start ?? (offset+mentionPrefix(draft.slice(offset), room.members).end);
    const end = completion?.end ?? start;
    const token = member.command ? '/私聊 ' : mentionToken(member.id, room.members) + ' ';
    setDraft(draft.slice(0,start) + token + draft.slice(end));
    setPanel(''); setCompletion(null);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(start + token.length,start + token.length); });
  }
  function detectMention(el) {
    const pos = el.selectionStart;
    if(pos===el.selectionEnd && pos===el.value.length && el.value.startsWith('/') && '/私聊'.startsWith(el.value)){setChoice(0);setCompletion({command:true,start:0,end:pos});return;}
    const match = el.value.slice(0,pos).match(/@([^@\s，,:：。！？!?、；;]*)$/u);
    const start = match?.index;
    const offset=el.value.match(/^\s*\/私聊\s+/u)?.[0].length??0;
    const inPrefix = match && start>=offset && offset+mentionPrefix(el.value.slice(offset,start), room.members).end === start;
    setCompletion(inPrefix && el.selectionEnd === pos ? {start,end:pos,query:match[1]} : null);
    setChoice(0);
  }
  async function interruptReply(run) {
    const request = {roomId:id, runId:run.runId};
    setInterruptRequest(request);
    setError('');
    try {
      // Use the regular room/SSE reconciliation; a delayed POST must not replace a newer run.
      await api(roomPath(id) + '/interrupt', {runId:run.runId,memberId:run.memberId});
    } catch (e) {
      setInterruptRequest(current => current === request ? {...request,error:e.message} : current);
    }
  }
  async function pauseConversation() {
    setBusy(true); setError('');
    try { updated(await api(roomPath(id) + '/pause', {})); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function send(retry = false, mode = "serial") {
    if (busy || room.status === 'running' || (mode === 'parallel' && room.status !== 'idle') || (!retry && !draft.trim())) return;
    setBusy(true); setError('');
    try {
      const message = {};
      if (!retry) {
        const dm=privateDraft(draft.trim(),room.members);
        const parsed=dm?{wake_who:dm.id}:parseMentions(draft.trim(), room.members);
        message.text = draft.trim();
        message.wake_who = parsed.wake_who;
        if (mode === "parallel") message.mode = mode;
      }
      updated(await api(roomPath(id) + (retry ? '/retry' : '/messages'), message));
      if (!retry) { setDraft(''); setCompletion(null); }
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  if (!room) return <main className="loading">{error || '正在打开群聊…'}</main>;
  const members = [...room.members].sort((a,b) => Number(b.kind === 'bot') - Number(a.kind === 'bot'));
  const isDm=/^\/私聊(?:\s|$)/u.test(draft.trimStart());
  let dmProblem='';if(isDm){try{privateDraft(draft.trim(),members)}catch(e){dmProblem=e.message}}
  const candidates=members.filter(m=>m.kind==='ai' && (!isDm || !['dsh-host','chatgpt'].includes(m.provider)));
  const options = completion?.command ? [{id:'/私聊',command:true}] : completion ? [...(isDm?[]:[{id:broadcastId,role:'全体成员'}]), ...candidates].filter(m =>
    (m.id + ' ' + (m.role || '')).toLowerCase().includes(completion.query.toLowerCase())) : [];
  const profile = members.find(m => panel === 'profile-' + m.id);
  const running = room.status === 'running';
  const parallelActive = Boolean(running && room.parallelRoundId);
  const replying = running && !parallelActive && room.members.find(m => m.id === room.target && m.kind === 'ai');
  let canSendParallel = false;
  if (!isDm) {
    try {
      const parsed = parseMentions(draft.trim(), room.members);
      const targets = Array.isArray(parsed.wake_who) ? parsed.wake_who : [parsed.wake_who];
      canSendParallel = targets.includes(broadcastId) ? candidates.length > 0 :
        targets.length > 0 && targets.every(id => candidates.some(member => member.id === id));
    } catch { /* Incomplete mentions stay editable without displaying an error. */ }
  }
  const currentPreview = preview?.member === replying?.id && streamMember === replying?.id ? preview : null;
  const activeReply = replying && room.activeReply?.memberId === replying.id ? room.activeReply : null;
  const request = activeReply && interruptRequest?.roomId === id && interruptRequest.runId === activeReply.runId ? interruptRequest : null;
  const interrupting = activeReply?.interrupting || (request && !request.error);
  const waitingText = room.deliverAt ? '等待投递…' : ['正在理思路…','正在把想法串起来…','正在组织语言…'][(room.deliverySeq ?? 0) % 3];
  const ai = room.members.filter(m => m.kind === 'ai');
  const parallelReplies = new Map(room.messages.filter(m => m.parallelRoundId).map(m => [m.seq,m]));
  const claimed = new Set();
  for (const m of room.messages) {
    for (const slot of m.parallelRound?.slots ?? []) {
      if (parallelReplies.get(slot.messageSeq)?.parallelRoundId === m.parallelRound.id) claimed.add(slot.messageSeq);
    }
  }
  const renderMessage = (m, key) => m.author === 'system' ? <div className="notice" key={key}><MessageBody message={m} roomId={room.id} openGuide={setGuide}/></div> :
    <article key={key}><Avatar user={m.author === 'user'} index={room.members.findIndex(x => x.id === m.memberId)}/>
      <div className="entry"><div className="by">{m.privateTo && <small>私聊 · {m.privateTo}</small>}<strong>{m.author === 'user' ? '你' : m.author}</strong><time>{new Date(m.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}</time></div>
        <MessageBody message={m} roomId={room.id} openGuide={setGuide}/>{m.wake_who && <small className="handoff">{recipients(m)}</small>}<ContextUsage message={m}/>{m.failed && <small className="error">唤醒失败</small>}</div>
    </article>;
  const chatEntries = room.messages.map(m => {
    if (claimed.has(m.seq)) return null;
    if (!m.parallelRound) return renderMessage(m,m.seq);
    return <React.Fragment key={m.seq}>
      {renderMessage(m,m.seq)}
      <ParallelRound round={m.parallelRound} room={room} active={parallelActive && room.parallelRoundId===m.parallelRound.id}
        replies={parallelReplies} renderMessage={renderMessage}/>
    </React.Fragment>;
  });
  const replacingMember = ai.find(m => panel === 'reset-' + m.id);
  const editingMember = ai.find(m => 'model-' + m.id === panel);
  const memberLabel = m => m.kind === 'human' ? '你 · 真人成员' : m.kind === 'bot' ? '群管家 · 本地脚本' :
    (agents.find(a => a.id === m.provider)?.name || m.provider) + ' · ' + modelLabel(m.provider, m.model);
  const roster = <>
    <div className="room-buttons"><button className="log-open" onClick={() => setPanel('manage')}>群聊资料</button>
      <button className="log-open" onClick={() => setPanel('settings')}>群聊设置</button>
      <button className="log-open" onClick={() => setPanel('log')}>群聊日志</button>
      <button className="log-open" title="打开本群所有成员的第二工作目录" onClick={() =>
        api(roomPath(id) + '/open-directory', {}).catch(e => setError(e.message))}>第二目录</button></div>
    <div className="section-title"><h3>群成员 <small>{room.members.length}</small></h3>
    <button className="icon" disabled={running} onClick={() => setPanel('add')} aria-label="添加成员"><Plus size={17}/></button></div>
    {members.map((m, i) => <div className="member-row" key={m.id}><button className="member" onClick={() => mention(m)} title={'点名' + m.id}>
      <Avatar index={i} user={m.kind === 'human'}/><span><strong>{m.id}</strong><small>{memberLabel(m)}</small></span></button>
      <button className="model-edit" aria-label={m.id + '的资料'} onClick={() => setPanel('profile-' + m.id)}>资料</button>
      {m.kind === 'ai' && <button className="model-edit" disabled={running} aria-label={'修改' + m.id + '的模型'} onClick={() => setPanel('model-' + m.id)}>模型</button>}</div>)}
    <div className="room-info"><h3>工作目录</h3><p><Folder size={15}/><code>{room.cwd}</code></p></div></>;
  return <div className="workspace">
    <header><div className="crumb"><button className="icon mobile-nav" aria-label="选择群聊" onClick={onMenu}><Menu size={20}/></button><Layers2 size={17}/> 工作台 <ChevronRight size={14}/> <h1>{room.name}</h1></div>
      <div className="workspace-tools"><span className="local"><i/>本地工作区</span>
        <button className="icon roster-toggle" aria-label="查看群成员" onClick={() => setPanel('roster')}><UsersRound size={21}/></button></div></header>
    <div className="columns"><main className="chat">
      <div className="stream-frame"><div ref={streamEl} className={'stream' + (!room.messages.length ? ' empty' : '')} aria-live="polite" onScroll={trackReadingPosition}>
        <div ref={streamContent} className="stream-content">
        {!room.messages.length && <div className="welcome"><div className="welcome-art" aria-hidden="true">
          <div className="art-lines"/><div className="art-main"><Code2 size={33}/></div><div className="art-review"><Check size={22}/></div>
        </div><h2>{ai.length ? '从一次点名开始' : '群聊已就绪'}</h2><p>{ai.length ? '选择一位成员，发起这个群的第一条任务。' : '可以直接发送消息，也可以添加 AI 成员一起协作。'}</p>
          <div className="starters">{!ai.length && <button onClick={() => setPanel('add')}><Plus size={15}/>添加首位 AI 成员</button>}{ai.slice(0, 2).map(m => <button key={m.id} onClick={() => mention(m)}><AtSign size={15}/>{m.id}</button>)}</div></div>}
        {chatEntries}
        {!ai.length && room.messages.length > 0 && <button onClick={() => setPanel('add')}><Plus size={15}/>添加首位 AI 成员</button>}
        {replying && !(currentPreview && room.messages.some(m => m.sourceCallId === currentPreview.callId)) &&
          <article key={'pending-'+replying.id+'-'+room.deliverySeq} aria-label="回复预览"><Avatar index={room.members.indexOf(replying)}/>
            <div className="entry"><div className="by"><strong>{replying.id}</strong>
              {activeReply && <button type="button" className="icon reply-interrupt" aria-label="打断回复" title="打断回复"
                disabled={Boolean(interrupting)} onClick={() => interruptReply(activeReply)}><Square size={12} aria-hidden="true"/></button>}
              {interrupting && <small role="status">正在打断…</small>}</div>
              {request?.error && <small role="alert" className="error">{request.error}</small>}
              {currentPreview?.text?.trim()
                ? <MessageBody message={{text:currentPreview.text}} roomId={room.id} openGuide={setGuide}/>
                : <div className="reply-wait" role="status"><span aria-hidden="true" className="reply-pulse"/>{waitingText}</div>}
            </div></article>}
        </div></div>
        {detached && <button type="button" className="jump-latest" aria-label="回到最新" onClick={jumpToLatest}>↓ 回到最新</button>}
      </div>
      <div className="compose-area">{error && <p role="alert" className="error">{error}</p>}
        {running && !parallelActive && <button className="resume" title="当前回复会完成；仅暂停后续投递" disabled={busy || room.pausing} onClick={pauseConversation}>{room.pausing ? '本次回复后暂停' : '暂停对话'}</button>}
        {room.status === 'paused' && room.target && <button className="resume" disabled={busy} onClick={() => send(true)}>继续本轮接力</button>}
        <div className="composer">
          {completion && !parallelActive && <div className="mention-popup" role="listbox" aria-label={completion.command ? "命令候选" : "点名候选"}>
          {options.length ? options.map((m,i) => <button role="option" aria-selected={choice === i} ref={choice === i ? selectedOption : null} key={m.id}
            onMouseDown={e => e.preventDefault()} onClick={() => mention(m)}>{m.command ? m.id : m.id === broadcastId ? broadcastLabel : '@' + m.id + (m.id === '全体成员' ? '（个人）' : '')}</button>) : <small>没有匹配的成员</small>}</div>}<MarkdownInput input={input} value={draft} busy={busy || parallelActive}
          onPaste={parallelActive ? event => event.preventDefault() : pasteFiles} onBlur={() => setCompletion(null)}
          onLink={href => { if (findGuide(href) || /^(?:[A-Za-z]:[\\/]|\/)/.test(href)) setGuide(href); }}
          onEdit={(value,selection) => {setDraft(value); detectMention({value,selectionStart:selection.from,selectionEnd:selection.to});}}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (busy || parallelActive || e.defaultPrevented) return;
            if (completion && e.key === 'Escape') { setCompletion(null); return; }
            if (completion && options.length && ['ArrowDown','ArrowUp','Tab','Enter'].includes(e.key) && !e.shiftKey) {
              e.preventDefault(); e.stopPropagation();
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setChoice((choice + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
              else mention(options[choice] || options[0]);
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); send(); } }}/>
          <input type="file" aria-label="选择附件" ref={fileInput} hidden multiple disabled={parallelActive} onChange={e => {if (!parallelActive) stageFiles(Array.from(e.target.files)); e.target.value='';}}/>
          <div className="compose-tools"><div className="compose-actions"><div className="file-tool" onBlur={e => {if (!e.currentTarget.contains(e.relatedTarget) && panel === 'files') setPanel('');}}
            onKeyDown={e => {if(e.key === 'Escape') {setPanel(''); e.currentTarget.querySelector('button').focus();}}}>
            <button type="button" disabled={busy || parallelActive} className="icon" aria-label="附件操作" aria-expanded={panel === 'files'}
              onClick={() => setPanel(panel === 'files' ? '' : 'files')}><Plus size={18}/></button>
            {panel === 'files' && !parallelActive && <button className="file-option" onClick={() => {setPanel(''); fileInput.current.click();}}>添加文件</button>}</div><button className="mention" disabled={parallelActive} onClick={() => setPanel('mention')}><AtSign size={16}/> 点名成员</button></div>
            <div className="compose-send-actions">
              <button type="button" className="parallel-send" onClick={() => send(false,"parallel")}
                title="点名前缀里的 AI 各自作答，不互相接力。私聊不支持并行。"
                disabled={busy || room.status !== 'idle' || !canSendParallel}>并行发送</button>
              <button className="primary" onClick={() => send()} disabled={busy || running || Boolean(dmProblem) || (!draft.trim())}><Send size={15}/>发送</button>
            </div></div></div>
        <div className="keys">{isDm && <span role="status">{dmProblem||'仅此浏览器可查看；清除站点数据后私聊记录无法恢复。'}</span>}Enter 发送 <span>·</span> Shift + Enter 换行</div></div>
    </main><aside className="details">{roster}</aside></div>
    {panel === 'report' && <RuntimeReport agents={agents} room={room} close={() => setPanel('settings')}/>}
    {panel === 'settings' && <RoomSettings room={room} openReport={() => setPanel('report')} close={() => setPanel('')}
      save={async values => updated(await api(roomPath(id) + '/settings', values, 'PATCH'))}/>}
    {(profile || panel === 'manage') && <Manage reset={() => setPanel('reset-' + profile.id)} agents={agents} room={room} member={profile} close={() => setPanel('')} save={async values => {
      const next = await api(roomPath(id) + (profile ? '/members/' + encodeURIComponent(profile.id) : ''), values, 'PATCH');
      updated(next); if (!profile) onRename(next);
    }} remove={async (options = {}) => {
      const result = await api(roomPath(id) + (profile ? '/members/' + encodeURIComponent(profile.id) : ''), options, 'DELETE');
      if (profile) updated(result); else onDelete(id);
    }}/>}
    {panel === 'add' && <Setup type="member" roomId={room.id} messages={room.messages} agents={agents} cwd={room.cwd} defaultPermission={room.defaultPermission} close={() => setPanel('')} save={async values => updated(await api(roomPath(id) + '/members', values))}/>}
    {replacingMember && <Setup type="reset" agents={agents} member={replacingMember} messages={room.messages}
      cwd={replacingMember.cwd} defaultPermission={replacingMember.permission} close={() => setPanel('')} save={async values =>
        updated(await api(roomPath(id) + '/members/' + encodeURIComponent(replacingMember.id) + '/reset', values))}/>}
    {editingMember && <Setup type="model" agents={agents} member={editingMember} close={() => setPanel('')} save={async values =>
      updated(await api(roomPath(id) + '/members/' + encodeURIComponent(editingMember.id) + '/model', values))}/>}
    {panel === 'log' && <RoomLog room={room} close={() => setPanel('')} openGuide={setGuide}/>}
    {panel === 'roster' && <Modal title="群聊信息" close={() => setPanel('')}>{roster}</Modal>}
    {panel === 'mention' && !parallelActive && <Modal title="点名成员" close={() => setPanel('')}>{!isDm && <button className="member" onClick={() => mention({id:broadcastId})}><UsersRound size={18}/><strong>{broadcastLabel}</strong></button>}{candidates.map((m,i) => <button className="member" key={m.id} onClick={() => mention(m)}><Avatar index={i} user={m.kind === 'human'}/><span><strong>{m.id}{m.id === '全体成员' && '（个人）'}</strong><small>{m.role}</small></span></button>)}</Modal>}
    {guide && <GuidePreview key={guide} roomId={room.id} file={guide} close={() => setGuide(null)} openGuide={setGuide}/>}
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
    {id ? <Conversation key={id} id={id} agents={agents} onRename={next => { setRooms(old => old.map(r => r.id === id ? {id:next.id,name:next.name} : r)); select(next.id); }}
      onDelete={deleted => { const rest = rooms.filter(r => r.id !== deleted); setRooms(rest); select(rest[0]?.id || ''); }} onMenu={() => setNav(true)}/> : <main className="loading">{error || (cwd ? <button className="primary" onClick={() => setModal(true)}>新建群聊</button> : '正在载入工作台…')}</main>}
    {modal && <Setup type="room" cwd={cwd} close={() => setModal(false)} save={async values => {
      const r = await api('', values); setRooms(old => [...old, {id:r.id,name:r.name}]); select(r.id);
    }}/>}</div>;
}
createRoot(document.getElementById('root')).render(<App/>);
