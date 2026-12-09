import { randomUUID } from 'node:crypto';
import { maxFiles, maxFileBytes, maxTotalBytes, attachmentLimitHint } from '../shared/attachments.js';

export function rasterType(b) {
  if (b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))) return 'image/gif';
  if (b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP') return 'image/webp';
}

export function decodeFiles(input = []) {
  if (!Array.isArray(input) || input.length > maxFiles) throw new Error(attachmentLimitHint);
  let total = 0;
  return input.map(file => {
    const {name, data} = file ?? {};
    if (typeof name !== 'string' || !name.isWellFormed() || !name.trim() || name.length > 255 || /[/\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name))
      throw new Error('附件名无效');
    if (typeof data !== 'string' || data.length > 4*Math.ceil(maxFileBytes/3) || data.length % 4)
      throw new Error(attachmentLimitHint);
    const bytes = Buffer.from(data,'base64');
    total += bytes.length;
    if (bytes.length > maxFileBytes || total > maxTotalBytes) throw new Error(attachmentLimitHint);
    if (bytes.toString('base64') !== data) throw new Error('附件编码无效');
    const type = rasterType(bytes) || 'application/octet-stream';
    const meta = {id:randomUUID(),name,size:bytes.length,type};
    if (/\.(txt|md|csv|log|json)$/iu.test(name)) {
      try {
        const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,4096),{stream:bytes.length > 4096});
        if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text))
          meta.excerpt = [...text].slice(0,1000).join('');
      } catch { /* Non-UTF-8 files remain available as downloads. */ }
    }
    return {meta,bytes};
  });
}


// Prefer the newest unread messages when an accumulation exceeds one turn's budget.
// Reverse the selected batches back to chronological order for the prompt and CLI.
export function turnImages(db, roomId, messages) {
  const batches = [];
  let count = 0, total = 0;
  const get = db.prepare('SELECT type,bytes FROM attachments WHERE roomId=? AND id=? AND length(bytes)<=?');
  for (let i = messages.length - 1; i >= 0 && count < maxFiles; i--) {
    const batch = [];
    for (const file of messages[i].attachments || []) {
      if (count >= maxFiles || !file.type?.startsWith('image/') || !Number.isSafeInteger(file.size) ||
          file.size <= 0 || file.size > Math.min(maxFileBytes, maxTotalBytes-total)) continue;
      const row = get.get(roomId, file.id, file.size);
      if (!row || row.type !== file.type || row.bytes.length !== file.size) continue;
      const bytes = Buffer.from(row.bytes);
      if (rasterType(bytes) !== row.type) continue;
      batch.push({id:file.id, type:row.type, bytes});
      count++;
      total += bytes.length;
    }
    if (batch.length) batches.push(batch);
  }
  return batches.reverse().flat();
}
