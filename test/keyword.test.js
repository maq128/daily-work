'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const k = require('../src/keyword');

test('直接清洗正文：去掉提及、标点并保留空格分词', () => {
  const r = k.extract('@成员甲(成员甲) 请明天前完成接口联调，并更新文档！@成员乙(成员乙)');
  assert.equal(r.keyword, '请明天前完成接口联调 并更新文档');
  assert.equal(r.kind, 'cleaned');
  assert.equal(r.degraded, null);
});

test('英文标识符中的连字符转为空格分词', () => {
  const r = k.extract('stub demo-stub-marker 待办内容');
  assert.equal(r.keyword, 'stub demo stub marker 待办内容');
});

test('剥离 URL、媒体占位、表情标记后使用剩余正文', () => {
  const r = k.extract('[图片消息](mediaId=@sample) @成员甲(成员甲) 请看 https://example.com/a?b=1 [微笑] 这份文档。');
  assert.equal(r.keyword, '请看 这份文档');
});

test('定位词总长度受限，并尽量在完整词段边界截断', () => {
  const text = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron';
  const r = k.extract(text);
  assert.ok(Array.from(r.keyword).length <= k.MAX_KEYWORD_LENGTH);
  assert.equal(r.keyword, 'alpha beta gamma delta epsilon zeta eta theta');
  assert.equal(r.keyword.endsWith(' '), false);
});

test('单个超长连续片段按最大长度截断', () => {
  const r = k.extract('一'.repeat(100));
  assert.equal(Array.from(r.keyword).length, k.MAX_KEYWORD_LENGTH);
});

test('短文本保留原清洗结果，并标记 short 供界面提示', () => {
  const r = k.extract('好的');
  assert.equal(r.keyword, '好的');
  assert.equal(r.degraded, 'short');
  assert.match(r.hint, /发送人 \+ 日期/);
});

test('纯链接消息保留 URL 内数字或末段 slug 作为兜底', () => {
  const numeric = k.extract('https://issues.example.com/ticket?id=12345');
  assert.equal(numeric.keyword, '12345');
  assert.equal(numeric.urlOnly, true);
  const slug = k.extract('https://git.example.com/demo/docs/blob/main/guide.md');
  assert.equal(slug.keyword, 'guide');
  assert.equal(slug.urlOnly, true);
});

test('纯图片或空白消息没有定位词，并标记 no-text', () => {
  const r = k.extract('[图片消息](mediaId=@sample)');
  assert.equal(r.keyword, null);
  assert.equal(r.degraded, 'no-text');
  assert.match(r.hint, /发送人 \+ 日期/);
});

test('candidates 只返回当前清洗后的单一结果，不再提供手工候选列表', () => {
  const list = k.candidates('@成员甲(成员甲) 请用 demo-tool 检查，随后更新文档。');
  assert.deepEqual(list.map((item) => item.text), ['请用 demo tool 检查 随后更新文档']);
});
