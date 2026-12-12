import {homedir} from 'node:os';
import { constants } from 'node:fs';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { maxFileBytes } from '../shared/attachments.js';
import { rasterType } from './attachments.js';

function within(root, path) {
  const rest = relative(root, path);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

// A human can share a specific local picture from outside the workspaces.
// Match the whole path in their message, including filenames containing spaces.
function sharedImagePath(room, candidate) {
  const windows = process.platform === 'win32';
  const literal = (windows ? candidate.replaceAll('\\', '/') : candidate).replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const mention = new RegExp('(?:^|[\\s"\'(<（，：\x60])' + literal + '(?=$|[\\s"\'）)>，。！？\x60])', windows ? 'iu' : 'u');
  return room.messages.some(m => !m.privateOwner && m.author === 'user' && mention.test(windows ? m.text.replaceAll('\\', '/') : m.text));
}

export async function readLocalPreview(room, path, imageOnly) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[\\/]{2}/.test(path) || /[\x00-\x1f]/.test(path))
    throw new Error('请选择本地文件的绝对路径');
  const roots = new Set([room.cwd, ...room.members.flatMap(m => [m.cwd, m.secondWorkspace])].filter(Boolean));
  const candidate = resolve(path);
  const matches = [...roots].filter(root => within(root, candidate));
  const sharedImage = !matches.length && sharedImagePath(room, candidate);
  if (!matches.length && !sharedImage) throw new Error('文件位于当前群的工作目录之外');
  const target = await realpath(candidate);
  // Native runner homes include transcripts, credentials and debug logs, not shareable workspaces.
  for (const reserved of [process.env.CODEX_HOME||join(homedir(),'.codex'),process.env.DSH_HOME||join(homedir(),'.dsh')]){
    const actual=await realpath(reserved).catch(()=>resolve(reserved));
    if(within(actual,target))throw Error('不能通过群聊预览运行器数据目录');
  }
  const allowed = await Promise.all(matches.map(root => realpath(root)));
  if (!sharedImage && !allowed.some(root => within(root, target))) throw new Error('文件位于当前群的工作目录之外');
  if (!sharedImage && !imageOnly && (await stat(target)).isDirectory()) {
    const entries = [];
    for await (const entry of await opendir(target)) {
      if (!entry.isFile() && !entry.isDirectory()) continue;
      entries.push({name:entry.name, path:join(candidate,entry.name), directory:entry.isDirectory()});
    }
    entries.sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
    return {type:'application/json',body:JSON.stringify({entries})};
  }
  const file = await open(target, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('请选择普通文件');
    if (stat.size > maxFileBytes) throw new Error('文件过大，无法预览');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const body = bytes.subarray(0, offset);
    const type = rasterType(body);
    if (type) return {type, body};
    if (imageOnly || sharedImage) throw new Error('此文件无法作为图片预览');
    try {
      const text = new TextDecoder('utf-8', {fatal:true}).decode(body);
      if (!text.includes('\0')) return {type:'text/plain; charset=utf-8', body:text};
    } catch { /* Binary and non-UTF-8 documents have no text preview. */ }
    throw new Error('此文件无法作为 UTF-8 文本预览');
  } finally {
    await file.close();
  }
}
