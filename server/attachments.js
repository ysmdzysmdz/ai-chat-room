import { randomUUID } from 'node:crypto';
import { maxFiles, maxFileBytes, maxTotalBytes, attachmentLimitHint } from '../shared/attachments.js';

function rasterType(b) {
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
