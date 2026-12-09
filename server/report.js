import {randomUUID, createHash} from 'node:crypto';
import {lstat, readFile, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {Rooms} from './rooms.js';
import {agentRegistry, defaultAgentId} from './agents.js';
import {sandboxMode, unrestrictedPermissionLabel} from '../shared/permissions.js';
import {guideFile, rosterFile, steward} from './steward.js';

export async function runtimeReport(store, roomId, memberId, live, registry = agentRegistry) {
  const room = store.get(roomId);
  const member = room.members.find(m => m.id === memberId && m.kind === 'ai');
  if (!member) throw new Error('请选择群内 AI 成员');
  const checks = [];
  const add = (name, status, detail) => checks.push({name, status, detail});
  const report = {at:new Date().toISOString(), checks};
  const provider = member.provider || defaultAgentId;
  const caps = registry.capabilities(provider);
  let adapter;
  try {adapter=registry.get(provider);} catch(error) {add('运行器','未接入',error.message);return report;}
  add('运行器能力','配置',Object.entries({续接:caps.resume,图片:caps.images,上下文统计:caps.context,会话删除:caps.removeSession,中止当前调用:caps.cancel,实时插话:caps.steer,流式显示:caps.stream})
    .map(([k,v])=>k+'：'+(v?'已接入':'未提供')).join('；'));
  const cli = await adapter.diagnose?.(member);
  if (cli) {
    add('CLI 启动', cli.error ? '失败' : '通过', [cli.command, cli.error || cli.version].filter(Boolean).join('\n'));
    add('Shell 搜索路径', '配置', cli.shell || '继承服务的 PATH');
  } else add('CLI 启动', '未提供', adapter.name + ' 未提供运行诊断');
  add('成员运行环境', '配置', [provider, member.model || '默认模型', caps.permissions ? sandboxMode(member.permission) : unrestrictedPermissionLabel(member.permission), member.cwd, member.secondWorkspace].filter(Boolean).join('\n'));
  add('认证与模型可用性','未验证','本机 CLI 可启动不代表已登录，快速检查不调用模型。');
  const last = store.calls(roomId, memberId).at(-1);
  add('最近成员调用', last ? '记录' : '无记录', last ? [last.started, last.status, last.error].filter(Boolean).join('\n') : '尚未调用');
  if (!live || cli?.error) return report;
  if (!adapter.shellProbe) {
    add('真实会话测试', '未提供', adapter.name + ' 未提供 Shell 探测');
    return report;
  }

  const token = randomUUID();
  const notice = randomUUID();
  const dir = steward(room).secondWorkspace;
  const files = dir ? [guideFile, rosterFile].map(file => join(dir, file)) : [];
  const directories = [member.cwd, member.secondWorkspace].filter(Boolean);
  const probes = directories.map((dir, i) => join(dir, '.runtime-' + token + '-' + i));

  const instructions = [
    '这是系统诊断。记住会话标记 ' + token + '。',
    adapter.shellProbe.instructions(process.platform),
    '分别读取这些文件并计算 SHA256，按顺序返回哈希或真实错误：' + JSON.stringify(files),
    '对以下每个文件分别调用工具，在默认权限下独占新建文件，以 UTF-8 写入会话标记并读回。Windows 可用 New-Item -ItemType File -Value 写入（不加 -Force），Get-Content -LiteralPath -Raw 读回。保留文件给报告服务核验和清理。writes 按顺序返回实际读回的标记或该次工具的原始错误：' + JSON.stringify(probes),
    '群聊 JSON 的 wake_who 填 null。text 填一段 JSON 字符串，字段为 shell、version、hashes（数组）、writes（数组）。'
  ].join('\n');
  // Exercise the regular delivery and prompt cursor against an isolated room record.
  const isolated = new Rooms(':memory:', registry.run, 0, undefined, registry);
  try {
    isolated.save({id:room.id, name:room.name, cwd:room.cwd, members:[
      {...member, provider, sessionId:null, cursor:0}, ...room.members.filter(m => m.kind !== 'ai')
    ], messages:[], limit:1, status:'idle', target:null, count:0});
    async function wake(text) {
      isolated.post(roomId, {text, wake_who:memberId});
      await isolated.jobs.get(roomId);
      const call = isolated.calls(roomId, memberId).at(-1);
      const msg = isolated.get(roomId).messages.at(-1);
      if (call?.status !== 'completed' || msg.memberId !== memberId) throw new Error(call?.error || msg.text);
      return {call, msg};
    }
    const first = await wake(instructions);
    add('模型调用与群聊回复', '通过', '收到真实会话返回');
    let result = {};
    try { result = JSON.parse(first.msg.text) || {}; } catch {
      add('诊断回报格式', '未验证', first.msg.text);
    }
    const shellOk = typeof result.shell === 'string' && adapter.shellProbe.accepts(result.shell, result.version, process.platform);
    add('实际 Shell（Agent 回报）', shellOk ? '通过' : result.shell ? '失败' : '未验证', [result.shell, result.version].filter(Boolean).join('\n') || first.msg.text);
    for (const [i, file] of files.entries()) {
      const expected = createHash('sha256').update(await readFile(file)).digest('hex');
      const got = String(result.hashes?.[i] || '未返回');
      add('读取' + [guideFile, rosterFile][i], got.toLowerCase() === expected ? '通过' : got === '未返回' ? '未验证' : '失败', file + '\n' + got);
    }
    for (const [i, path] of directories.entries()) {
      const got = String(result.writes?.[i] || '未返回');
      const blocked = /approval request failed|requires approval|审批|需要批准/i.test(got);
      const written = await readFile(probes[i], 'utf8').catch(() => '');
      const passed = got.trim() === token && written.trim() === token;
      let detail = got;
      if (passed) detail = '已核对写入内容与读回标记';
      else if (blocked) detail = '审批未完成，无法判定目录权限。\n' + got;
      else if (got.trim() === token) detail = 'Agent 返回了标记，但服务端未能读取到匹配内容';
      add(i ? '第二目录读写' : '项目目录读写', passed ? '通过' : blocked || got === '未返回' ? '未验证' : '失败', path + '\n' + detail);
    }
    const context = first.msg.context;
    add('本次上下文用量', context ? '通过' : '未提供', context ? context.used + ' / ' + context.capacity + ' tokens' : '会话日志未返回本轮用量');
    if (!caps.resume) {add('会话续接','未提供','运行器未声明续接能力');return report;}
    isolated.post(roomId, {text:'诊断通知 ' + notice, wake_who:null});
    const second = await wake('请在 text 中返回上一轮的会话标记和刚收到的诊断通知编号。wake_who 填 null。');
    add('会话续接', second.call.outputSession === first.call.outputSession && second.msg.text.includes(token) ? '通过' : '失败', second.call.outputSession);
    add('增量投递', second.call.prompt.includes(notice) && !second.call.prompt.includes(token) && second.msg.text.includes(notice) ? '通过' : '失败', second.msg.text);
  } catch (error) { add('真实会话测试', '失败', error.message); }
  finally {
    try {
      // Cleanup requires positive evidence from the adapter. Never infer ownership
      // from a successful resume or from a pre-existing member session.
      const sessions=adapter.sessions;
      const checkedScope=sessions?.scope?.(member);
      const created=isolated.calls(roomId,memberId).filter(c=>c.sessionCreated===1 && !c.inputSession);
      const ids=new Set(created.filter(c=>c.sessionScope===checkedScope).map(c=>sessions?.normalize(c.outputSession)).filter(Boolean));
      if (sessions?.remove && typeof checkedScope==='string' && checkedScope && store.db && typeof store.all==='function') {
        const referenced=store.db.prepare('SELECT inputSession,outputSession FROM member_calls').all()
          .flatMap(c=>[c.inputSession,c.outputSession]);
        for(const r of store.all()) for(const m of [...r.members,...(r.formerMembers||[])]) referenced.push(m.sessionId);
        for(const id of ids) {
          if(sessions.scope(member)!==checkedScope || referenced.some(v=>v && sessions.normalize(v)===id)) continue;
          await sessions.remove(id,member);
          add('清理诊断会话','通过','仅删除本次诊断新建的会话');
        }
      }
    } catch(error) { add('测试会话清理','未完成',error.message); }
    isolated.db.close();
    for (const path of probes) {
      try {
        if ((await lstat(path)).isFile() && (await readFile(path, 'utf8')).trim() === token) await unlink(path);
      } catch (error) {
        if (error.code !== 'ENOENT') add('临时文件清理 ' + path, '失败', error.message);
      }
    }
  }
  return report;
}
