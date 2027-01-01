'use strict';
// 命令解析回归（0.2.6）
// 示例场景：DWQ_DWS_BIN=C:\tools\nodejs\dws.cmd 在 0.2.4/0.2.5 仍被判成 DWS_BAD_OUTPUT。
// 两次修复都失败的原因是想从 cmd.exe 的报错文案反推"命令不存在"——中文 Windows 输出是 OEM 码页，
// utf8 解码后是乱码，正则匹配不上。0.2.6 改为 spawn 之前先自行解析命令，把不确定性挡在前面。
//
// 这些用例通过注入 exists/platform 让 Windows 分支在任意平台都能跑（真机踩的坑大多无法复现，
// 能注入就必须注入，别指望 skip）。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { resolveBin, resolveSpawnPlan, buildShellCommand, argsShellSafe } = require('../src/binres');

const existsMap = (files) => (p) => files.some((f) => f.toLowerCase() === String(p).toLowerCase().replace(/\\/g, '/'));

test('win32：绝对路径无扩展名，但同名 .cmd 存在 → 解析为批处理（真实故障场景）', () => {
  const r = resolveBin({
    platform: 'win32',
    bin: 'C:\\tools\\nodejs\\dws',
    env: {},
    exists: existsMap(['c:/tools/nodejs/dws.cmd']),
  });
  assert.equal(r.found, true);
  assert.equal(r.kind, 'batch');
  assert.match(r.path.replace(/\\/g, '/'), /dws\.cmd$/);
});

test('win32：PATH 上只有 dws.cmd → 找到批处理而非判定不存在', () => {
  const r = resolveBin({
    platform: 'win32',
    bin: 'dws',
    env: { PATH: 'C:\\tools\\nodejs;C:\\Windows' },
    exists: existsMap(['c:/tools/nodejs/dws.cmd', 'c:/windows/system32/cmd.exe']),
  });
  assert.equal(r.kind, 'batch');
});

test('解析不到 → found=false（run 必须直接返回 DWS_NOT_FOUND，不再 spawn 猜文案）', () => {
  const r = resolveBin({ platform: 'win32', bin: 'definitely-not-real', env: { PATH: 'C:\\Windows' }, exists: () => false });
  assert.equal(r.found, false);
  assert.deepEqual(resolveSpawnPlan({ platform: 'win32', resolved: r, argv: ['auth'] }), []);
});

test('win32 显式给了不存在的 .exe 路径 → 不做 PATHEXT 猜测，直接判定缺失', () => {
  const r = resolveBin({ platform: 'win32', bin: 'D:\\nope\\dws.exe', env: {}, exists: () => false });
  assert.equal(r.found, false);
});

test('计划分流：批处理走 shell、exe/原生走 direct、危险参数拒绝执行', () => {
  const batch = { found: true, path: 'C:\\x\\dws.cmd', kind: 'batch' };
  const exe = { found: true, path: 'C:\\x\\dws.exe', kind: 'exe' };
  const native = { found: true, path: '/usr/local/bin/dws', kind: 'native' };
  assert.deepEqual(resolveSpawnPlan({ platform: 'win32', resolved: batch, argv: ['auth', 'status'] }), ['shell']);
  assert.deepEqual(resolveSpawnPlan({ platform: 'win32', resolved: batch, argv: ['x', 'a b&c'] }), ['guard:unsafe']);
  assert.deepEqual(resolveSpawnPlan({ platform: 'win32', resolved: exe, argv: ['auth'] }), ['direct']);
  assert.deepEqual(resolveSpawnPlan({ platform: 'linux', resolved: native, argv: ['auth'] }), ['direct']);
});

test('批处理用例不再 direct→shell 双试（Node 禁止无 shell spawn .cmd，白跑一次只会拖慢）', () => {
  const plan = resolveSpawnPlan({ platform: 'win32', resolved: { found: true, path: 'a.cmd', kind: 'batch' }, argv: ['v'] });
  assert.equal(plan.includes('direct'), false);
});

test('shell 命令行拼装：可执行文件带空格要加引号，参数必须全部白名单', () => {
  const cmd = buildShellCommand('C:\\Program Files\\dws.cmd', ['auth', 'status', '--profile', 'a:b']);
  assert.equal(cmd.startsWith('"C:\\Program Files\\dws.cmd"'), true);
  assert.equal(argsShellSafe(['--profile', 'demoOrg:123', '+flag-list']), true);
  for (const bad of ['a b', 'a&b', 'a|b', 'a>b', '"x"', "'y'", '$(z)', 'a^b', '%PATH%']) {
    assert.equal(argsShellSafe([bad]), false, `${bad} 必须判为不安全`);
  }
});

test('Linux 上按原生方式解析（不引入 PATHEXT 逻辑）', () => {
  const r = resolveBin({
    platform: 'linux', bin: 'dws', env: { PATH: '/opt/bin:/usr/bin' },
    exists: existsMap(['/opt/bin/dws']),
  });
  assert.equal(r.found, true);
  assert.equal(r.kind, 'native');
});

// 真实执行验证：Windows 上用真 .cmd；非 Windows 用真 sh 脚本，两侧都不是 mock
test('实测：解析后的命令真的能被调起（当前平台）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-real-'));
  const isWin = process.platform === 'win32';
  const bin = path.join(dir, isWin ? 'dwqreal.cmd' : 'dwqreal');
  if (isWin) fs.writeFileSync(bin, '@echo off\r\necho {"success":true,"result":{"via":"cmd"}}\r\n');
  else fs.writeFileSync(bin, '#!/bin/sh\nprintf \'%s\\n\' \'{"success":true,"result":{"via":"sh"}}\'\n', { mode: 0o755 });
  try {
    const r = resolveBin({ bin });
    assert.equal(r.found, true, `${bin} 应被解析到`);
    const { spawnSync } = require('child_process');
    const plan = resolveSpawnPlan({ resolved: r, argv: [] });
    assert.ok(plan.length, '应有可执行计划');
    const res = plan[0] === 'shell'
      ? spawnSync(buildShellCommand(r.path, []), { encoding: 'utf8', shell: true })
      : spawnSync(r.path, [], { encoding: 'utf8' });
    assert.equal(res.status, 0, `退出码 ${res.status}：${res.stderr}`);
    assert.match(res.stdout, /"via"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
