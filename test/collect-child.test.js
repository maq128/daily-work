'use strict';
// 路径 1（dws-cli 采集）的回归测试。
// 这里用独立子进程 + 独立 env 覆盖采集路径；桩为跨平台实现，Windows 同样真实执行。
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

function runProbe(env, inspect = null) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-probe-'));
  const r = spawnSync(process.execPath, [PROBE], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 40000,
    env: { ...process.env, DATA_DIR: dataDir, USER_TZ: 'UTC', ...env },
  });
  try {
    if (inspect) inspect(dataDir);
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
  return { stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim(), status: r.status };
}

test('路径 1 未就绪时明确失败，不误报成功、不崩溃', () => {
  const out = runProbe({ DWQ_DWS_BIN: 'definitely-not-a-real-dws-binary' });
  assertNoCrash(out);
  const parsed = JSON.parse(out.stdout);
  assert.equal(parsed.status, 200);
  assert.equal(parsed.body.providers[0].ok, false);
  assert.equal(parsed.body.providers[0].code, 'DWS_NOT_FOUND');
});

test('stub dws：路径 1 端到端可读能入库（验证 await + 解析契约，跨平台）', () => {
  // 桩由 testtools/stub.js 生成：POSIX 用 sh 包装，Windows 用 .cmd + node
  // 之前该用例在 Windows 直接 skip，等于最关键的平台没有真实覆盖
  const stub = makeStub();
  try {
    const out = runProbe({
      DWQ_DWS_BIN: stub.bin,
      STUB_FAVORITES: favoritesPayload(),
    });
    assertNoCrash(out);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
    assert.ok(parsed.body.providers[0].ingest, '应返回 ingest 结果');
    assert.equal(parsed.body.queue.length, 1);
    assert.equal(parsed.body.queue[0].providerId, 'dingtalk');
    assert.equal(parsed.body.queue[0].externalId, 'msgStub==');
    assert.equal(parsed.body.queue[0].containerId, 'cidStub==');
    assert.equal(parsed.body.queue[0].senderName, '成员丙');
    assert.match(parsed.body.queue[0].locator || '', /demo stub marker/, '定位词应在入库时按正文清洗生成');
  } finally { cleanup(stub); }
});

test('stub dws：消息图片下载后按内容哈希落盘并可读取', () => {
  const stub = makeStub();
  const mget = {
    success: true,
    result: {
      complete: true,
      messages: [{
        openMessageId: 'msgStub==', openConversationId: 'cidStub==', senderName: '成员丙',
        msgTime: '2026-12-20T09:00:00+08:00', msgType: 'image', text: null,
        resourceRefs: [{ resourceId: 'media-review-1', type: 'mediaId' }],
      }],
      failures: [], notFoundMessageIds: [],
    },
  };
  let captured = null;
  try {
    const out = runProbe({
      DWQ_DWS_BIN: stub.bin,
      STUB_FAVORITES: favoritesPayload(),
      STUB_MGET: JSON.stringify(mget),
      STUB_MEDIA_ID: 'media-review-1',
      STUB_MEDIA_NAME: 'photo.bin',
      STUB_MEDIA_CONTENT: 'snapshot-media-bytes',
    }, (dataDir) => {
      const files = fs.readdirSync(path.join(dataDir, 'media')).filter((n) => n !== '');
      const key = files[0];
      captured = {
        fileCount: files.length,
        key,
        bytes: key ? fs.readFileSync(path.join(dataDir, 'media', key), 'utf8') : null,
        tempExists: fs.existsSync(path.join(dataDir, '.dws-downloads')),
      };
    });
    assertNoCrash(out);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
    const media = parsed.body.queue[0].media[0];
    assert.equal(media.key, captured.key);
    assert.match(media.sha256, /^[a-f0-9]{64}$/);
    assert.equal(captured.bytes, 'snapshot-media-bytes');
    assert.equal(captured.tempExists, false, '临时下载目录应已清理');
  } finally { cleanup(stub); }
});

test('stub dws：同一图片的多个引用按内容去重，并优先保留正文引用的 mediaId', () => {
  const stub = makeStub();
  const mget = {
    success: true,
    result: {
      complete: true,
      messages: [{
        openMessageId: 'msgStub==', openConversationId: 'cidStub==', senderName: '成员丙',
        msgTime: '2026-12-20T09:00:00+08:00', msgType: 'image',
        text: '请看图 [图片](mediaId=media-body-2)',
        resourceRefs: [
          { resourceId: 'media-extra-1', type: 'mediaId' },
          { resourceId: 'media-body-2', type: 'mediaId' },
        ],
      }],
      failures: [], notFoundMessageIds: [],
    },
  };
  let fileCount = 0;
  try {
    const out = runProbe({
      DWQ_DWS_BIN: stub.bin,
      STUB_FAVORITES: favoritesPayload(),
      STUB_MGET: JSON.stringify(mget),
      STUB_MEDIA_IDS: 'media-extra-1,media-body-2',
      STUB_MEDIA_NAME: 'photo.bin',
      STUB_MEDIA_CONTENT: 'duplicate-media-bytes',
    }, (dataDir) => {
      fileCount = fs.readdirSync(path.join(dataDir, 'media')).filter((n) => n !== '').length;
    });
    assertNoCrash(out);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
    const media = parsed.body.queue[0].media;
    assert.equal(media.length, 1);
    assert.equal(media[0].mediaId, 'media-body-2');
    assert.match(media[0].key, /^[a-f0-9]{64}\.bin$/);
    assert.equal(fileCount, 1, '相同内容只应落盘一份');
  } finally { cleanup(stub); }
});
