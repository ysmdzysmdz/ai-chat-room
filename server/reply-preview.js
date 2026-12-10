// Read the top-level text string while its enclosing reply is still incomplete.
export function replyPreview() {
  let started = false, prefix = '', depth = 0, expectingKey = false, key = '';
  let string = '', escaped = false, unicode = null, body = '', keyText = '';
  let stopped = false;
  let plain=false;
  return chunk => {
    if (plain) return body+=chunk;
    if (stopped) return body;
    if (!started) {
      prefix += chunk;
      const start = prefix.match(/^\s*(?:```(?:json)?[^\S\r\n]*\r?\n\s*)?\{/i);
      if (!start) {
        prefix = prefix.trimStart();
        if (prefix && !'```json'.startsWith(prefix.toLowerCase()) && !/^```(?:json)?[ \t\r\n]*$/i.test(prefix)) {
          plain=true;
          return body=prefix;
        }
        return '';
      }
      chunk = prefix.slice(start[0].length);
      prefix = '';
      started = true;
      depth = 1;
      expectingKey = true;
    }
    for (const ch of chunk) {
      if (stopped) break;
      if (string) {
        let decoded = ch;
        if (unicode !== null) {
          if (!/[a-f\d]/i.test(ch)) { stopped = true; break; }
          unicode += ch;
          if (unicode.length < 4) continue;
          decoded = String.fromCharCode(parseInt(unicode,16));
          unicode = null;
        } else if (escaped) {
          escaped = false;
          if (ch === 'u') { unicode = ''; continue; }
          try { decoded = JSON.parse('"\\' + ch + '"'); } catch { stopped = true; break; }
        } else if (ch === '\\') { escaped = true; continue; }
        else if (ch === '"') {
          if (string === 'key') { key = keyText; expectingKey = false; }
          if (string === 'body') stopped = true;
          string = '';
          continue;
        }
        if (string === 'key') keyText += decoded;
        if (string === 'body') body += decoded;
      } else if (ch === '"') {
        string = depth === 1 && expectingKey ? 'key' : depth === 1 && key === 'text' ? 'body' : 'other';
        keyText = '';
      } else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { if (--depth === 0) stopped = true; }
      else if (ch === ',' && depth === 1) { expectingKey = true; key = ''; }
    }
    return body;
  };
}
