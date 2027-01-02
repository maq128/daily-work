'use strict';
// 0.2.4 回归：文本型子命令（--version / doctor）不得被当成失败
// 真机现象：doctor 报 `FAIL dws 可执行`，但手跑 `dws.cmd doctor` 五项全绿 —— 误报来自我用 JSON 解析器读人读文本
// 0.2.5：桩改为跨平台（POSIX sh / Windows .cmd + node），Windows 上也真正执行，不再 skip
const assert = require('node:assert/strict');
const { test } = require('node:test');
const collector = require('../src/providers/dingtalk/collector');
const { parseVersion, parseDoctorCounts, classifyShellFailure } = collector;
const { cfg } = require('../src/config');
const { makeStub, cleanup } = require('../testtools/stub');

function withBin(bin, fn) {
  const original = cfg.dwsBin;
  cfg.dwsBin = bin;
  collector.resetSpawnMode();
  try { return fn(); } finally { cfg.dwsBin = original; collector.resetSpawnMode(); }
}

test('纯文本 version + doctor 退出码 0 → 判定为可用（真实 dws 的输出形状）', () => {
  const stub = makeStub();
  try {
    withBin(stub.bin, () => {
      const p = collector.probe();
      assert.equal(p.dwsFound, true, `dwsFound 应 true，versionRaw=${p.versionRaw}`);
      assert.equal(p.version, 'v1.0.73');
      assert.equal(p.doctorOk, true);
      assert.deepEqual(p.doctorCounts, { pass: 5, warn: 0, fail: 0 });
      assert.ok(p.via === 'shell' || p.via === 'direct', `via 应为实际调用方式，得到 ${p.via}`);
    });
  } finally { cleanup(stub); }
});

test('version 命令非零退出 → 才判 dwsFound false', () => {
  const stub = makeStub();
  const original = cfg.dwsBin;
  process.env.STUB_FAIL_VERSION = '1';
  cfg.dwsBin = stub.bin;
  collector.resetSpawnMode();
  try {
    const p = collector.probe();
    assert.equal(p.dwsFound, false);
    assert.ok(p.versionRaw, '应给出可诊断的失败原因，而不是空值');
  } finally {
    delete process.env.STUB_FAIL_VERSION;
    cfg.dwsBin = original; collector.resetSpawnMode(); cleanup(stub);
  }
});

test('解析器对无版本号/无计数文本要优雅降级（不误判成功）', () => {
  assert.equal(parseVersion('啥也没有'), null);
  assert.equal(parseDoctorCounts('随机输出'), null);
  assert.equal(parseDoctorCounts('诊断完成: 3 项通过, 1 项警告, 0 项失败'), null);
  assert.equal(parseVersion('dws version v1.0.74-qwenwork.1 (sha)'), 'v1.0.74-qwenwork.1');
});

test('shell 兜底时不得吞掉"命令不存在"（0.2.5 真机修）', () => {
  assert.equal(classifyShellFailure(9009, "'dws' 不是内部或外部命令"), 'DWS_NOT_FOUND');
  assert.equal(classifyShellFailure(1, "'dws' is not recognized as an internal or external command"), 'DWS_NOT_FOUND');
  assert.equal(classifyShellFailure(127, 'sh: dws: command not found'), 'DWS_NOT_FOUND');
  assert.equal(classifyShellFailure(0, ''), 'DWS_EMPTY_OUTPUT');
  assert.equal(classifyShellFailure(1, '随机错误输出'), 'DWS_BAD_OUTPUT');
});

test('不存在的 bin → run/runText 一致地报 DWS_NOT_FOUND 且不崩溃', () => {
  const original = cfg.dwsBin;
  cfg.dwsBin = 'definitely-not-a-real-dws-binary-xyz';
  collector.resetSpawnMode();
  try {
    assert.equal(collector.run(['auth', 'status']).code, 'DWS_NOT_FOUND');
    assert.equal(collector.runText(['--version']).code, 'DWS_NOT_FOUND');
  } finally { cfg.dwsBin = original; collector.resetSpawnMode(); }
});
