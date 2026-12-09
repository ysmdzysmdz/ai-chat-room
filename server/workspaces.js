import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export function uniqueName(value, others, member = false) {
  const label = member ? '成员名' : '群名';
  const limit = member ? 30 : 60;
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    throw new Error(label + '不能为空，且最多 ' + limit + ' 个字符');
  const name = value.normalize('NFC');
  if (name !== name.trim() || /[<>:"/\\|?*\x00-\x1f]|\.$/u.test(name) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\s*\.|$)/iu.test(name))
    throw new Error(label + '必须是有效的 Windows 文件夹名');
  if (member && (/[\s@，,:：]/u.test(name) || /^(user|system|all|全体成员)$/i.test(name)))
    throw new Error('成员名含点名分隔符或保留名称');
  if (others.some(other => other.toUpperCase() === name.toUpperCase())) throw new Error(label + '已存在');
  return name;
}

export function createDirectories(paths, save) {
  const created = [];
  try {
    for (const path of paths) {
      try { mkdirSync(path); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error('工作区名称已被占用：' + path);
        throw error;
      }
      created.push(path);
    }
    return save();
  } catch (error) {
    for (const path of created.reverse()) rmdirSync(path);
    throw error;
  }
}

export function moveDirectory(from, to) {
  if (!from || from === to) return;
  const dest = lstatSync(to, { throwIfNoEntry:false });
  if (dest && (dirname(from) !== dirname(to) || basename(from).toUpperCase() !== basename(to).toUpperCase() ||
      dest.ino !== lstatSync(from).ino)) throw new Error('目标工作区已存在：' + to);
  renameSync(from, to);
}

export function secondInstructions(member) {
  if (!member.secondWorkspace || member.sentSecondInstructions) return '';
  const file = join(member.secondWorkspace, 'SECOND-AGENTS.md');
  const stat = lstatSync(file, { throwIfNoEntry:false });
  if (!stat) return '';
  if (!stat.isFile()) throw new Error('SECOND-AGENTS.md 必须是普通文件');
  const text = readFileSync(file, 'utf8');
  member.sentSecondInstructions = true;
  return 'SECOND-AGENTS.md 全文：\n' + text;
}
