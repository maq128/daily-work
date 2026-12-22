'use strict';
// 路径 1（dws-cli 采集）的回归测试。
// 背景：0.2.1 及以前 server.js 调 fetchInbox() 未 await（它是 async），
// 导致 refresh 永远拿不到数据；冒烟跑的是 push 模式，绕过了这段代码，所以漏检。
// 这里用独立子进程 + 独立 env 覆盖三条分支；桩为跨平台实现，Windows 同样真实执行。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { makeStub, cleanup, favoritesPayload } = require('../testtools/stub');

const ROOT = path.resolve(__dirname, '..');
const PROBE = path.join(ROOT, 'scripts', 'collect-probe.js');

// node:sqlite 会打印 ExperimentalWarning（README §2.1 已说明是预期噪声）
// 因此只断言"没有真异常"：不要求 stderr 为空
function assertNoCrash(out) {
  assert.equal(out.status, 0, `子进程异常退出 code=${out.status} stderr=${out.stderr}`);
  assert.doesNotMatch(out.stderr, /\n\s+at |^Error:|EISDIR|Unhandled|TypeError|ReferenceError/s,
    `子进程出现真实异常: ${out.stderr}`);
}

function runProbe(env) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-probe-'));
  const r = spawnSync(process.execPath, [PROBE], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 40000,
    env: { ...process.env, DATA_DIR: dataDir, USER_TZ: 'UTC', ...env },
  });
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  return { stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim(), status: r.status };
}

test('路径 1 未就绪时明确失败，不误报成功、不崩溃', () => {
  const out = runProbe({ DWQ_COLLECTOR: 'dws-cli', DWQ_DWS_BIN: 'definitely-not-a-real-dws-binary' });
  assertNoCrash(out);
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.status, 400);
  assert.equal(parsed.body.error, 'DWS_NOT_FOUND',
    'spawn ENOENT 必须映射成 DWS_NOT_FOUND（旧实现会掉到 DWS_BAD_OUTPUT / undefined）');
});

test('push 模式下 refresh 明确拒绝（不触碰 dws）', () => {
  const out = runProbe({ DWQ_COLLECTOR: 'push' });
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.body.error, 'PUSH_MODE');
});

test('stub dws：路径 1 端到端可读能入库（验证 await + 解析契约，跨平台）', () => {
  // 桩由 testtools/stub.js 生成：POSIX 用 sh 包装，Windows 用 .cmd + node
  // 之前该用例在 Windows 直接 skip，等于最关键的平台没有真实覆盖
  const stub = makeStub();
  try {
    const out = runProbe({
      DWQ_COLLECTOR: 'dws-cli',
      DWQ_DWS_BIN: stub.bin,
      STUB_FAVORITES: favoritesPayload(),
    });
    assertNoCrash(out);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
    assert.ok(parsed.body.ingest, '应返回 ingest 结果（未 await 时这里是 undefined → 400）');
    assert.equal(parsed.body.queue.length, 1);
    assert.equal(parsed.body.queue[0].openMessageId, 'msgStub==');
    assert.equal(parsed.body.queue[0].openConversationId, 'cidStub==');
    assert.equal(parsed.body.queue[0].senderName, '成员丙');
    assert.match(parsed.body.queue[0].keyword || '', /demo-stub-marker/, '定位词应在入库时生成');
  } finally { cleanup(stub); }
});
