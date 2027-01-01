'use strict';
// 跨平台命令桩：POSIX 用 sh 包装，Windows 用 .cmd 包装 + node 执行分发脚本。
// 为什么绕这一圈：早先用 `#!/bin/sh` 造桩，Windows 完全跑不起来，只能在 Linux 侧自证；
// Windows 上的真实执行路径（.cmd + shell:true）反而没被覆盖过。
const fs = require('fs');
const os = require('os');
const path = require('path');

const DISPATCH = `
const args = process.argv.slice(2);
const key = args.slice(0, 2).join(' ');
const first = args[0] || '';
const fs = require('fs');
const path = require('path');
const out = (s) => process.stdout.write(s + '\\n');
if (Number(process.env.STUB_DELAY_MS || 0) > 0) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.STUB_DELAY_MS));
}
if (first === '--version') {
  if (process.env.STUB_FAIL_VERSION === '1') { process.stderr.write('boom\\n'); process.exit(3); }
  out('dws version v1.0.73 (e87c2d42a2ba, 2026-12-16T09:04:10Z)');
  process.exit(0);
}
if (first === 'doctor') {
  out('检查登录状态... OK');
  out('DingTalk Doctor - 5 pass - 0 warn - 0 fail');
  process.exit(0);
}
if (key === 'chat +flag-list') {
  out(process.env.STUB_FAVORITES || JSON.stringify({ success: false }));
  process.exit(0);
}
if (key === 'chat +messages-mget') {
  let payload = process.env.STUB_MGET
    ? JSON.parse(process.env.STUB_MGET)
    : { success: true, result: { complete: true, messages: [] } };
if (args.includes('--download-resources') && (process.env.STUB_MEDIA_ID || process.env.STUB_MEDIA_IDS)) {
  const ids = (process.env.STUB_MEDIA_IDS || process.env.STUB_MEDIA_ID)
    .split(',').map((s) => s.trim()).filter(Boolean);
    const dirArg = args[args.indexOf('--output-dir') + 1] || 'downloads';
    const dir = path.resolve(process.cwd(), dirArg);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, process.env.STUB_MEDIA_NAME || 'sample.bin');
    fs.writeFileSync(file, process.env.STUB_MEDIA_CONTENT || 'sample-media');
    payload.result = payload.result || {};
    payload.result.resourceDownloads = {
      ok: true, failedCount: 0, partial: false,
    downloads: ids.map((id) => ({
      resourceId: id,
      localPath: path.relative(process.cwd(), file).replace(/\\\\/g, '/'),
      sizeBytes: fs.statSync(file).size,
    })),
    };
  }
  out(JSON.stringify(payload));
  process.exit(0);
}
if (key === 'chat +flag-cancel') {
  const target = args[args.indexOf('--message-id') + 1] || '';
  out(JSON.stringify({
    ok: true, contractVersion: 'im.batch-write.v1', succeededCount: 1,
    succeeded: [{ target }], failedCount: 0, failures: [],
  }));
  process.exit(0);
}
if (key === 'chat +chat-invite-url') {
  out(JSON.stringify({ success: true, result: { inviteUrl: 'https://qr.dingtalk.com/action/joingroup?code=stub' } }));
  process.exit(0);
}
out(JSON.stringify({ success: true, result: {} }));
`;

function makeStub() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-stub-'));
  fs.writeFileSync(path.join(dir, 'stub.js'), '// 由 testtools/stub.js 生成的分发脚本\n' + DISPATCH);
  const isWin = process.platform === 'win32';
  let bin;
  if (isWin) {
    bin = path.join(dir, 'dws.cmd');
    fs.writeFileSync(bin, '@echo off\r\nnode "%~dp0stub.js" %*\r\n');
  } else {
    bin = path.join(dir, 'dws');
    fs.writeFileSync(bin, '#!/bin/sh\nexec node "$(dirname "$0")/stub.js" "$@"\n');
    fs.chmodSync(bin, 0o755);
  }
  return { dir, bin, isWin };
}

function cleanup({ dir }) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }

// 一条标准收藏样本（对齐真机字段形状：openConversationId/openMessageId/tagCode/message{}）
function favoritesPayload() {
  return JSON.stringify({
    success: true,
    result: {
      count: 1, complete: true, hasMore: false, stopReason: 'source_complete', failures: [],
      items: [{
        openConversationId: 'cidStub==', openMessageId: 'msgStub==', tagCode: 'assetCateTagUntagged',
        message: {
          conversationId: 'cidStub==', messageId: 'msgStub==', createTime: '2026-12-20 09:00:00',
          sender: '成员丙', senderId: 'u1', conversationTitle: 'demo-tool', text: 'stub demo-stub-marker 待办内容',
        },
      }],
    },
  });
}

module.exports = { makeStub, cleanup, favoritesPayload };
