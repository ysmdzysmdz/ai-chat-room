import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deleteCodexThread} from '../server/codex.js';

test('Codex deletion validates IDs before launching its CLI', async () => {
  await assert.rejects(deleteCodexThread('../sessions'), /无效/);
});

test('Codex deletion calls native RPC and only ignores exact missing-thread errors',
  {skip:process.platform === 'win32' && 'fixture uses a POSIX shebang'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-codex-delete-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const bin = join(dir,'codex'), log = join(dir,'rpc.jsonl');
  const previous = process.env.CHAT_CODEX_BIN;
  t.after(() => { if (previous === undefined) delete process.env.CHAT_CODEX_BIN; else process.env.CHAT_CODEX_BIN = previous; });
  process.env.CHAT_CODEX_BIN = bin;
  await writeFile(bin,`#!/usr/bin/env node
const readline = require('node:readline');
const fs = require('node:fs');
if (process.argv.length !== 3 || process.argv[2] !== 'app-server') process.exit(3);
let initialized = false;
readline.createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line);
  if (method === 'initialize') return console.log(JSON.stringify({id,result:{}}));
  if (method === 'initialized') {initialized = true; return;}
  if (method !== 'thread/delete' || !initialized) process.exit(4);
  const {threadId} = params;
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(params)+'\\n');
  const error = threadId.endsWith('2') ? {code:-32600,message:'no rollout found for thread id '+threadId}
    : threadId.endsWith('3') ? {code:-32600,message:'unrelated request error'}
    : threadId.endsWith('4') ? {code:-32601,message:'method not found'} : null;
  console.log(JSON.stringify(error ? {id,error} : {id,result:{}}));
});`,{mode:0o700});
  const prefix = 'abcdef00-0000-4000-a000-00000000000';
  await deleteCodexThread(prefix.toUpperCase() + '1');
  await deleteCodexThread(prefix + '2');
  await assert.rejects(deleteCodexThread(prefix + '3'), /未能删除/);
  await assert.rejects(deleteCodexThread(prefix + '4'), /不支持/);
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n').map(line => JSON.parse(line).threadId),
    ['1','2','3','4'].map(suffix=>prefix+suffix));
});
