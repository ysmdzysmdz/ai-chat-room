import { readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const windows = process.platform === 'win32';

async function isDirectory(path) {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}

export async function browseDirectories(path = process.cwd()) {
  if (windows && path === null) {
    const drives = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => letter + ':\\');
    const available = await Promise.all(drives.map(isDirectory));
    return { path, windows, entries: drives.filter((_, i) => available[i]).map(drive => ({ name: drive, path: drive })) };
  }
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new Error('无效的工作目录');

  path = resolve(path);
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new Error('工作目录不存在');
    if (['EACCES', 'EPERM'].includes(error.code)) throw new Error('没有权限浏览此目录');
    throw error;
  }
  const children = await Promise.all(entries.map(async entry => {
    const child = join(path, entry.name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && await isDirectory(child))) return { name: entry.name, path: child };
  }));
  const parent = dirname(path);
  return { path, windows, parent: parent === path ? undefined : parent,
    entries: children.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })) };
}
