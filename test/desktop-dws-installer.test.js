'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const installer = require('../desktop/dws-installer.cjs');

function makeZip(name, content, method = 8) {
  const nameBytes = Buffer.from(name, 'utf8');
  const payload = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const compressed = method === 8 ? zlib.deflateRawSync(payload) : payload;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralOffset = local.length + nameBytes.length + compressed.length;
  const centralSize = central.length + nameBytes.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBytes, compressed, central, nameBytes, end]);
}

function response(body, status = 200) {
  return new Response(body, { status });
}

test('dws 检测优先系统安装，其次使用数据目录中的托管安装', () => {
  const userRoot = path.join('C:', 'Users', 'demo', 'AppData', 'Local', 'daily-work');
  const systemCmd = path.join('C:', 'tools', 'dws.cmd');
  const managed = installer.managedDwsPath(userRoot);
  const system = installer.detectDws({
    userRoot,
    platform: 'win32',
    env: { PATH: 'C:\\tools' },
    exists: (file) => file === systemCmd,
  });
  assert.deepEqual(system, { found: true, source: 'system', location: systemCmd, bin: systemCmd });

  const managedResult = installer.detectDws({
    userRoot,
    platform: 'win32',
    env: { PATH: 'C:\\empty' },
    exists: (file) => file === managed,
  });
  assert.deepEqual(managedResult, { found: true, source: 'managed', location: managed, bin: managed });

  const missing = installer.detectDws({
    userRoot,
    platform: 'win32',
    env: { PATH: 'C:\\empty' },
    exists: () => false,
  });
  assert.deepEqual(missing, { found: false, source: 'managed', location: managed, bin: managed });
});

test('Windows 系统检测跳过 npm 的扩展名脚本并选择 dws.cmd', () => {
  const binDir = 'C:\\npm';
  const cmd = path.join(binDir, 'dws.cmd');
  assert.equal(
    installer.findSystemDws({
      platform: 'win32',
      env: { PATH: binDir },
      exists: (file) => file === path.join(binDir, 'dws') || file === cmd,
    }),
    cmd
  );
});

test('自动下载校验 dws 安装包并解压到数据目录', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-dws-install-'));
  const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('fake-dws-binary')]);
  const archive = makeZip('dws.exe', payload);
  const digest = crypto.createHash('sha256').update(archive).digest('hex');
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url) === installer.RELEASE_API) {
      return response(JSON.stringify({
        tag_name: 'v1.2.3',
        assets: [{
          name: 'dws-windows-amd64.zip',
          digest: `sha256:${digest}`,
          browser_download_url: 'https://example.test/dws.zip',
        }],
      }));
    }
    if (String(url) === 'https://example.test/dws.zip') return response(archive);
    return response('not found', 404);
  };
  try {
    const result = await installer.installManagedDws({ userRoot: dir, arch: 'x64', fetchImpl });
    assert.equal(result.location, path.join(dir, 'tools', 'dws', 'dws.exe'));
    assert.equal(result.version, '1.2.3');
    assert.equal(result.source, 'managed');
    assert.deepEqual(fs.readFileSync(result.location), payload);
    assert.deepEqual(calls, [installer.RELEASE_API, 'https://example.test/dws.zip']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('自动安装校验失败时拒绝写入 dws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-dws-bad-'));
  const archive = makeZip('dws.exe', Buffer.from('MZbad'));
  const fetchImpl = async (url) => {
    if (String(url) === installer.RELEASE_API) {
      return response(JSON.stringify({
        tag_name: 'v1.2.3',
        assets: [{
          name: 'dws-windows-amd64.zip',
          digest: `sha256:${'0'.repeat(64)}`,
          browser_download_url: 'https://example.test/dws.zip',
        }],
      }));
    }
    return response(archive);
  };
  try {
    await assert.rejects(
      installer.installManagedDws({ userRoot: dir, arch: 'x64', fetchImpl, retryDelayMs: 0 }),
      /校验失败/
    );
    assert.equal(fs.existsSync(installer.managedDwsPath(dir)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('下载连接中断后自动重试安装 dws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-dws-retry-'));
  const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('retry-payload')]);
  const archive = makeZip('dws.exe', payload);
  const digest = crypto.createHash('sha256').update(archive).digest('hex');
  let downloadCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url) === installer.RELEASE_API) {
      return response(JSON.stringify({
        tag_name: 'v1.2.3',
        assets: [{
          name: 'dws-windows-amd64.zip',
          digest: `sha256:${digest}`,
          browser_download_url: 'https://example.test/dws.zip',
        }],
      }));
    }
    downloadCalls += 1;
    if (downloadCalls === 1) throw new TypeError('fetch failed');
    return response(archive);
  };
  try {
    const result = await installer.installManagedDws({
      userRoot: dir, arch: 'x64', fetchImpl, retryDelayMs: 0,
    });
    assert.equal(downloadCalls, 2);
    assert.deepEqual(fs.readFileSync(result.location), payload);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
