'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { dedupeMediaList } = require('../src/media');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

test('相同内容哈希只保留一条，并保持首次出现的位置顺序', () => {
  const list = [
    { mediaId: 'id-1', key: `${SHA_A}.png`, sha256: SHA_A },
    { mediaId: 'id-2', key: `${SHA_B}.png`, sha256: SHA_B },
    { mediaId: 'id-3', key: `${SHA_A}.png`, sha256: SHA_A },
  ];
  const out = dedupeMediaList(list, '');
  assert.deepEqual(out.map((m) => m.mediaId), ['id-1', 'id-2']);
});

test('重复内容优先保留正文 mediaId 引用的那条', () => {
  const list = [
    { mediaId: 'id-body', key: `${SHA_A}.png`, sha256: SHA_A },
    { mediaId: 'id-extra', key: `${SHA_A}.png`, sha256: SHA_A },
  ];
  const out = dedupeMediaList(list, '看图 [图片](mediaId=id-extra)');
  assert.equal(out.length, 1);
  assert.equal(out[0].mediaId, 'id-extra');
});

test('无正文引用时保留第一条', () => {
  const list = [
    { mediaId: 'id-first', key: `${SHA_A}.png`, sha256: SHA_A },
    { mediaId: 'id-second', key: `${SHA_A}.png`, sha256: SHA_A },
  ];
  const out = dedupeMediaList(list, '没有媒体引用');
  assert.equal(out.length, 1);
  assert.equal(out[0].mediaId, 'id-first');
});

test('内容不同的媒体都保留', () => {
  const list = [
    { mediaId: 'id-1', key: `${SHA_A}.png`, sha256: SHA_A },
    { mediaId: 'id-2', key: `${SHA_B}.png`, sha256: SHA_B },
  ];
  assert.equal(dedupeMediaList(list, '').length, 2);
});

test('无法确定内容标识的记录不合并', () => {
  const list = [
    { mediaId: 'id-1', type: 'image' },
    { mediaId: 'id-2', type: 'image' },
  ];
  assert.equal(dedupeMediaList(list, '').length, 2);
});

test('仅有 key 的旧快照也能按 key 前缀哈希去重', () => {
  const list = [
    { mediaId: 'id-1', key: `${SHA_A}.png` },
    { mediaId: 'id-2', key: `${SHA_A}.png` },
  ];
  const out = dedupeMediaList(list, '');
  assert.equal(out.length, 1);
  assert.equal(out[0].mediaId, 'id-1');
});
