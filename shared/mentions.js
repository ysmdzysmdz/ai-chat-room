export const broadcastId = '@all';
export const broadcastLabel = '@全体成员';
export function mentionToken(id, members) {
  // Pre-existing rooms could contain a real member named 全体成员.
  if (id === broadcastId) return members.some(m => m.id === '全体成员') ? broadcastId : broadcastLabel;
  return '@' + id;
}

export function mentionPrefix(text, members) {
  const names = [...members.map(m => m.id), 'all', '全体成员'];
  names.sort((a, b) => b.length - a.length);
  const targets = new Set();
  let end = text.length - text.trimStart().length;
  while (text[end] === '@') {
    const rest = text.slice(end + 1);
    const name = names.find(name => rest.startsWith(name) &&
      (!rest[name.length] || /[\s@，,:：。！？!?、；;.]/u.test(rest[name.length])));
    if (!name) break;
    targets.add(name === 'all' || (name === '全体成员' && !members.some(m => m.id === name)) ? broadcastId : name);
    end += 1 + name.length;
    while (end < text.length && /\s/u.test(text[end])) end++;
  }
  return {end, ids:[...targets]};
}

export function parseMentions(text, members) {
  const {end, ids} = mentionPrefix(text, members);
  if (text[end] === '@') throw new Error('未找到点名的成员');
  return { text: text.slice(end).trim(), wake_who: ids.length > 1 ? ids : ids[0] ?? null };
}

// Only the outer edges of a reply can address the next speakers.
export function replyTargets(text, members) {
  const ids = new Set(mentionPrefix(text,members).ids);
  const names = [...new Set([...members.map(m=>m.id),'全体成员','all'])].sort((a,b)=>b.length-a.length);
  let tail = text.trimEnd().replace(/[，,。！？!?；;：:.]+$/u,'').trimEnd();
  const suffix = [];
  while (tail) {
    const name = names.find(id=>tail.endsWith('@'+id));
    if (!name) break;
    const before = tail.slice(0,-name.length-1);
    // Do not interpret an email address or quoted example as a handoff.
    if (before && /[\w.+%-]$/u.test(before) && !names.some(id=>before.endsWith('@'+id))) break;
    if (/(?:^|\n)[ \t]*(?:`{3,}|~{3,})/.test(before)) {
      let fence;
      for (const line of before.split('\n')) {
        const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (!marker) continue;
        if (!fence) fence=marker[1];
        else if (marker[1].startsWith(fence) && !marker[2].trim()) fence=null;
      }
      if (fence) break;
    }
    suffix.unshift(...mentionPrefix('@'+name,members).ids);
    tail=before.trimEnd();
  }
  for (const id of suffix) ids.add(id);
  return ids.size>1 ? [...ids] : [...ids][0] ?? null;
}

export const privatePrefix='(这是条私聊消息,该消息不会被其他成员看到)';
export function privateDraft(text,members){
  if(!/^\/私聊(?:\s|$)/u.test(text))return null;
  if(!/^\/私聊\s+/u.test(text))throw Error('用法：/私聊 @成员 正文');
  const body=text.slice(3).trimStart(),{ids,end}=mentionPrefix(body,members);
  if(ids.length!==1||body[end]==='@'||ids[0]===broadcastId||!members.some(m=>m.kind==='ai'&&m.id===ids[0]))throw Error('私聊必须在开头点名一位 AI 成员，不可点名多人或全体。');
  const content=body.slice(end).trim();
  if(!content)throw Error('请输入私聊正文。');
  const recipient=members.find(m=>m.id===ids[0]);
  if(recipient?.provider==='dsh-host')throw Error('原 Host 会话与公开发言共用上下文，不能安全私聊；请选择独立运行的成员。');
  if(recipient?.provider==='chatgpt')throw Error('ChatGPT 原会话与公开发言共用上下文，不能安全私聊；请选择独立运行的成员。');
  if(/附件-[^\s/\\]+[/\\]/u.test(content))throw Error('已上传到共享工作目录的文件不能作为私聊附件。');
  return {id:ids[0],text:content};
}
