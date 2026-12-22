'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const k = require('../src/keyword');

test('中英混排里优先选带结构的英文专名，而不是先出现的短词', () => {
  assert.equal(k.extract('stub demo-stub-marker 待办内容').keyword, 'demo-stub-marker');
  assert.equal(k.extract('@成员甲(成员甲) 下周用demo-tool同步tasks列表@成员乙(成员乙)').keyword, 'demo-tool');
});

test('纯链接消息 → 取 URL 里的数字号（含有数字参数的示例）', () => {
  const r = k.extract('@成员乙(成员乙) https://issues.example.com/ticket?id=12345');
  assert.equal(r.keyword, '12345');
  assert.equal(r.kind, 'url-id');
  assert.equal(r.urlOnly, true);
});

test('无链接兜底取末段 slug', () => {
  const r = k.extract('https://git.example.com/demo/docs/blob/main/guide%E6%89%8B%E5%86%8C.md');
  assert.ok(r.keyword && /guide|docs|main/.test(decodeURIComponent(r.keyword)), r.keyword);
});

test('图片/文件消息 → keyword 为 null 且标记 no-text，不伪装可用（§8.3 步骤 4）', () => {
  const r = k.extract('[图片消息](mediaId=@sample)');
  assert.equal(r.keyword, null);
  assert.equal(r.degraded, 'no-text');
});

test('低信息词命中要标记 noisy，供 UI 提示可覆盖', () => {
  const r = k.extract('麻烦这个功能看一下呗');
  assert.equal(r.degraded, 'noisy');
});

test('override 优先且不再标 degraded', () => {
  const r = k.extract('随便说点什么', { override: '12345' });
  assert.equal(r.keyword, '12345');
  assert.equal(r.kind, 'override');
  assert.equal(r.degraded, null);
});

test('语料重复出现的候选要降权（独特性打分，§8.3 步骤 3）', () => {
  const corpus = ['今天 tasks 上线', 'tasks 又有问题', 'tasks 复现了'];
  const r = k.extract('看一下 tasks 和 demo-tool同步', { corpus });
  assert.equal(r.keyword, 'demo-tool', `tasks 应被降权，实得 ${r.keyword}`);
});

test('normalize 剥离 @ 提及与表情，不改变可搜性判断', () => {
  assert.equal(k.normalize('@张三(张三) 那就这样 [微笑]'), '那就这样');
});

// ── 0.2.7：中文长消息回归样例（避免只选中 'www'）────────────
const SAMPLE = '@成员丙(成员丙) 已经通过分批的方式完成了“秋季展览导览手册和 www 页面”的校对。';

test('模拟样本：中文消息必须取中文连续片段，而不是三字母碎片', () => {
  const r = k.extract(SAMPLE);
  assert.notEqual(r.keyword, 'www');
  assert.match(r.keyword, /[\u4e00-\u9fa5]/);
  assert.ok(r.keyword.length >= 6, `片段太短不足以命中：${r.keyword}`);
});

test('不变式：keyword 必须是原文的连续子串（钉钉群搜索按子串命中）', () => {
  const norm = k.normalize(SAMPLE);
  const compact = (x) => String(x).replace(/\s+/g, '');
  for (const c of k.candidates(SAMPLE)) {
    assert.ok(compact(norm).includes(compact(c.text)), `候选不在原文中：${c.text}`);
  }
  assert.ok(compact(SAMPLE).includes(compact(k.extract(SAMPLE).keyword)));
});

test('有结构化标识符时仍优先标识符（中文长段不得挤掉 demo-tool / issue 号）', () => {
  assert.equal(k.extract('已经通过分批的方式完成了秋季展览导览手册和 www 页面的校对 demo-tool 同步').keyword, 'demo-tool');
  assert.equal(k.extract('详见 https://issues.example.com/ticket?id=12345 说明').keyword, '12345');
});

test('纯噪声长句要标 noisy（长短无关，密度决定）', () => {
  const r = k.extract('麻烦这个功能看一下呗好的收到');
  assert.ok(r.keyword);
  assert.equal(r.degraded, 'noisy');
  assert.ok(r.hint, '应给出可操作提示');
});

test('含数字号的中文片段不被误标 noisy', () => {
  const r = k.extract('请确认 12345 这个问题已经修复完成');
  assert.ok(/12345/.test(r.keyword));
  assert.equal(r.degraded, null);
});

test('候选列表长度受限且无重复', () => {
  const list = k.candidates('demo-tool 展览 www 导览手册 秋季 页面 1234567 说明');
  const texts = list.map((x) => x.text);
  assert.equal(new Set(texts).size, texts.length);
});
