import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Shared only by processes of this local user. Never put tokens in a room or HTTP response.
export function registryRoot() {
  return join(process.platform === 'win32' ? join(homedir(),'AppData','Local') : homedir(), '.ai-chat-room-host');
}

export function openRegistry(create = false) {
  const root = registryRoot();
  const file = join(root, 'sessions.sqlite');
  if (!create && !existsSync(file)) return null;
  mkdirSync(root, { recursive:true, mode:0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=3000');
  if (create) db.exec(`CREATE TABLE IF NOT EXISTS sessions (
    host TEXT NOT NULL, sessionId TEXT NOT NULL, cwd TEXT NOT NULL,
    bindingId TEXT PRIMARY KEY, token TEXT NOT NULL, port INTEGER, pid INTEGER,
    title TEXT, roomId TEXT, memberId TEXT, UNIQUE(host, sessionId)
  )`);
  return db;
}

export function online(row) {
  if (!row?.port || !row.pid) return false;
  try { process.kill(row.pid, 0); return true; } catch { return false; }
}
