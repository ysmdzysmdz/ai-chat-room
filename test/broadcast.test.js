import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseMentions,mentionToken,replyTargets} from '../shared/mentions.js';
import {uniqueName} from '../server/workspaces.js';
test('Chinese broadcast and legacy shorthand keep one canonical target', () => {
  assert.deepEqual(parseMentions('@all @全体成员 请检查',[]),{text:'请检查',wake_who:'@all'});
  assert.equal(mentionToken('@all',[]),'@全体成员');
});
test('a legacy member named 全体成员 cannot accidentally broadcast', () => {
  const members=[{id:'全体成员'}];
  assert.equal(parseMentions('@全体成员',members).wake_who,'全体成员');
  assert.equal(mentionToken('@all',members),'@all');
  assert.throws(() => uniqueName('全体成员',[],true));
});

test('only a leading mention list routes the message', () => {
  const members = [{id:'静静'}, {id:'珠珠'}];
  for (const text of ['阿斯顿撒打算@撒旦', '请 @静静 联系 a@example.com', '示例：\n@all']) {
    assert.deepEqual(parseMentions(text, members), {text, wake_who:null});
  }
  assert.deepEqual(parseMentions('  @静静@珠珠 看 @全体成员 和 @撒旦', members),
    {text:'看 @全体成员 和 @撒旦', wake_who:['静静','珠珠']});
});

test('reply handoffs combine the beginning and end, keeping mentions in prose or code inert',()=>{
  const members=[{id:'甲'},{id:'乙'}];
  assert.deepEqual(replyTargets('@甲 请复查 @乙 @甲。',members),['甲','乙']);
  assert.equal(replyTargets('请处理@乙',members),'乙');
  assert.equal(replyTargets('讨论 @乙 的建议',members),null);
  assert.equal(replyTargets('mail@乙',members),null);
  assert.equal(replyTargets('```text\n@乙',members),null);
  assert.equal(replyTargets('请查看 @全体成员',members),'@all');
});
