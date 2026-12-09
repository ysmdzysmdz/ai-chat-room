export const broadcastId = '@all';
export const broadcastLabel = '@全体成员';
export function mentionToken(id, members) {
  // Pre-existing rooms could contain a real member named 全体成员.
  if (id === broadcastId) return members.some(m => m.id === '全体成员') ? broadcastId : broadcastLabel;
  return '@' + id;
}

// Members can be mentioned anywhere in a human draft, including consecutive
// mentions. The boundary before @ keeps email addresses in the message body.
export function parseMentions(text, members) {
  const names = [...members.map(m => m.id), 'all', '全体成员'];
  names.sort((a, b) => b.length - a.length);
  const targets = new Set();
  let body = '';
  let end = 0;
  for (const match of text.matchAll(/@/gu)) {
    if (match.index !== end && /[a-zA-Z0-9_.]/u.test(text[match.index - 1])) continue;
    const rest = text.slice(match.index + 1);
    const name = names.find(name => rest.startsWith(name) &&
      (!rest[name.length] || /[\s@，,:：。！？!?、；;.]/u.test(rest[name.length])));
    if (!name) throw new Error('未找到点名的成员');
    targets.add(name === 'all' || (name === '全体成员' && !members.some(m => m.id === name)) ? broadcastId : name);
    body += text.slice(end, match.index);
    end = match.index + 1 + name.length;
    if (!body || /\s$/u.test(body)) {
      while (text[end] === ' ' || text[end] === '\t') end++;
    }
  }
  body += text.slice(end);
  const ids = [...targets];
  return { text: body.trim(), wake_who: ids.length > 1 ? ids : ids[0] ?? null };
}
