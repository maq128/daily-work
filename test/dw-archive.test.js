'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDw, readDw } = require('../src/dw-archive');

test('.dw ZIP 压缩包可读写并校验内容', () => {
  const archive = createDw([
    { name: 'manifest.json', data: Buffer.from('{"format":"test"}') },
    { name: 'data.json', data: Buffer.from('{"rows":[]}'.repeat(200)) },
  ]);
  const files = readDw(archive);
  assert.equal(files.get('manifest.json').toString('utf8'), '{"format":"test"}');
  assert.equal(files.get('data.json').toString('utf8'), '{"rows":[]}'.repeat(200));
});

test('.dw 压缩包拒绝非法路径、重复条目和损坏内容', () => {
  assert.throws(() => createDw([{ name: '../evil.txt', data: Buffer.from('x') }]), (error) => error.code === 'DW_ARCHIVE_NAME');
  assert.throws(() => createDw([
    { name: 'manifest.json', data: Buffer.from('a') },
    { name: 'manifest.json', data: Buffer.from('b') },
  ]), (error) => error.code === 'DW_ARCHIVE_NAME');
  const archive = createDw([{ name: 'manifest.json', data: Buffer.from('valid-json') }]);
  const damaged = Buffer.from(archive);
  const marker = damaged.indexOf(Buffer.from('valid-json'));
  assert.ok(marker >= 0);
  damaged[marker] ^= 0xff;
  assert.throws(() => readDw(damaged), (error) => error.code === 'DW_ARCHIVE_INVALID');
  assert.throws(() => readDw(Buffer.from('not a zip')), (error) => error.code === 'DW_ARCHIVE_INVALID' || error.code === 'DW_ARCHIVE_LIMIT');
});
