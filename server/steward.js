import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { roomGuide, memberRoster, markdownContract } from '../shared/guide-links.js';

export const guideFile = roomGuide.file;
export const rosterFile = memberRoster.file;
export const steward = room => room.members.find(m => m.kind === 'bot');
export const stewardRole = '维护群指南和群成员资料，欢迎新成员，公告群名变更以及成员移除、改名和简介变更。';
const retiredQueryTip = '也可唤醒下方群资料中列出的群管家，正文填“群资料”或“成员名单”。管家会公开答复并唤醒提问者。';
const instructionsFile = 'SECOND-AGENTS.md';
const profileStart = '<!-- 成员资料自动维护 -->';
const profileEnd = '<!-- 成员资料维护结束 -->';

function memberProfile(room, member) {
  const identity = '你是「' + room.name + '」的成员「' + member.id + '」。';
  if (!member.role) return identity;
  return identity + '\n简介：' + member.role.replaceAll(profileEnd, '&lt;' + profileEnd.slice(1));
}

function withProfile(previous, profile) {
  const section = profileStart + '\n' + profile + '\n' + profileEnd;
  const begin = previous?.indexOf(profileStart) ?? -1;
  const end = begin < 0 ? -1 : previous.indexOf(profileEnd, begin + profileStart.length);
  if (end >= 0) return previous.slice(0, begin) + section + previous.slice(end + profileEnd.length);
  return (previous ? previous + '\n\n' : '') + section + '\n';
}

const oldReplyGuide = [
  '收到唤醒后，阅读新增群消息并回复。每条发言全群可见。回复只输出 JSON。',
  'text 填正文。wake_who 填要唤醒的成员名，多人填名称数组，无需唤醒时填 null。唤醒真人时，群聊会等待本人回复。',
  '', '`{"text":"本轮工作已完成。","wake_who":null}`', ''
].join('\n');

const guide = [
  '# 群指南', '', '## 群内发言', '',
  markdownContract, '',
  '成员名称、类型和简介见同目录下的《群成员资料.md》。'
].join('\n');

function contents(room, file, previous) {
  const start = '<!-- 群管家自动维护 -->';
  const end = '<!-- 群管家维护结束 -->';
  const types = {ai:'AI', human:'真人', bot:'本地机器人'};
  const bot = steward(room);
  // This sentence was originally written outside the generated section.
  if (file === guideFile && previous) {
    previous = previous.replace(retiredQueryTip, '').replace(oldReplyGuide,markdownContract+'\n')
      .replace('成员名称、类型和职责见同目录下的《群成员资料.md》。', '成员名称、类型和简介见同目录下的《群成员资料.md》。');
  }
  const data = file === guideFile
    ? ['## 群资料', '', '群名：' + room.name, '', '## 正文与文档链接', '', markdownContract, '', '要向成员传递图片、文件，能下载就保存到工作目录或者第二工作目录，用 `![说明](图片路径)` 展示；有可用的图片直链也可以直接展示。',
      '', '## 工作目录', '', '主要工作目录是 ' + room.cwd + '。用户和全体成员在这里共同处理项目文件。',
      '', '每位成员都有自己的第二工作目录，可以用来存放与项目无关的临时文件。',
      ...(bot.secondWorkspace ? ['各成员的第二工作目录都在 ' + dirname(bot.secondWorkspace) + ' 下，文件夹名就是成员名。'] : []),
      '需要时，你可以查看其他成员第二工作目录中的任意文件。请尊重目录的主人，不要修改其中的文件。'
    ].join('\n')
    : room.members.map(m =>
        '- ' + m.id + '（' + types[m.kind] + '）' + (m.role ? '：' + m.role : '')
      ).join('\n');
  const section = start + '\n' + data + '\n' + end;
  const begin = previous?.indexOf(start) ?? -1;
  const finish = previous?.lastIndexOf(end) ?? -1;
  if (begin >= 0 && finish > begin) return previous.slice(0, begin) + section + previous.slice(finish + end.length);
  return (previous ?? (file === guideFile ? guide : '# 群成员资料')).trimEnd() + '\n\n' + section + '\n';
}

function readFile(path) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('资料文件必须是普通文件：' + path);
  return readFileSync(path, 'utf8');
}

function replaceFile(path, value) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, value, {flag:'wx'});
  try { renameSync(tmp, path); }
  catch (error) { unlinkSync(tmp); throw error; }
}

export function saveWithGuides(room, save) {
  const directory = steward(room).secondWorkspace;
  if (!directory) return save();
  const changed = [];
  function update(path, render) {
    const previous = readFile(path);
    const next = render(previous);
    if (next === previous) return;
    replaceFile(path, next);
    changed.push({path, previous});
  }
  try {
    for (const file of [guideFile, rosterFile]) {
      update(join(directory, file), previous => contents(room, file, previous));
    }
    for (const member of room.members) {
      if (member.kind === 'ai' && member.secondWorkspace) {
        update(join(member.secondWorkspace, instructionsFile), previous => withProfile(previous, memberProfile(room, member)));
      }
    }
    return save();
  } catch (error) {
    for (const {path, previous} of changed.reverse()) {
      if (previous === null) unlinkSync(path); else replaceFile(path, previous);
    }
    throw error;
  }
}

export function secondInstructions(room, member) {
  if (!member.secondWorkspace) return '';
  const profile = memberProfile(room, member);
  if (member.sessionId && member.sentSecondInstructions === profile) return '';
  const path = join(member.secondWorkspace, instructionsFile);
  const previous = readFile(path);
  if (previous === null) return '';
  const text = withProfile(previous, profile);
  if (text !== previous) replaceFile(path, text);
  member.sentSecondInstructions = profile;
  return instructionsFile + ' 全文：\n' + text;
}

export function readGuide(room, file) {
  if (![guideFile, rosterFile].includes(file)) throw new Error('未知群资料文件');
  const path = steward(room).secondWorkspace;
  if (!path) return contents(room, file, null);
  const text = readFile(join(path, file));
  if (text === null) throw new Error('资料文件不存在：' + file);
  return text;
}
