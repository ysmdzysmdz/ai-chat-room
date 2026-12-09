import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseMentions,mentionToken} from '../shared/mentions.js';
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
