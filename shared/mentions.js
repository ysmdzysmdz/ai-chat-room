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
