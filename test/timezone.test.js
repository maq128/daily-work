'use strict';
// 防的是真机风险：dws 给的裸墙面时间若原样入库，读取方按各自进程时区解释 → 归属日期漂移一天
// 这里直接构造"服务跑在 TZ=UTC 的机器上"这一场景，断言它与 TZ=Asia/Shanghai 得到同一瞬间
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('path');
const { spawnSync } = require('child_process');
const { wallToIso, utcOffsetMinutes, localDateStr, cfg } = require('../src/config');
const { toTime } = require('../src/providers/dingtalk/collector');

const NAIVE = '2026-12-21 17:26:51';

test('utcOffsetMinutes 对已知时区取已知值（含 DST 与 :45 偏移）', () => {
  assert.equal(utcOffsetMinutes(new Date('2026-01-10T00:00:00Z'), 'Asia/Shanghai'), 480);
  assert.equal(utcOffsetMinutes(new Date('2026-01-10T00:00:00Z'), 'America/New_York'), -300);
  assert.equal(utcOffsetMinutes(new Date('2026-07-10T00:00:00Z'), 'America/New_York'), -240);
  assert.equal(utcOffsetMinutes(new Date('2026-06-01T00:00:00Z'), 'Asia/Kathmandu'), 345);
});

test('wallToIso 左侧是墙上时间、右侧是该时区偏移（不再把偏移减两遍）', () => {
  assert.equal(wallToIso(NAIVE, 'Asia/Shanghai'), '2026-12-21T17:26:51+08:00');
  assert.equal(wallToIso('2026-07-04T12:00:00', 'America/New_York'), '2026-07-04T12:00:00-04:00');
  assert.equal(wallToIso(NAIVE, 'UTC'), '2026-12-21T17:26:51+00:00');
});

test('toTime：已带标记的值原样保留，数字转 UTC，裸串补偏移', () => {
  assert.equal(toTime('2026-12-21T09:26:51Z'), '2026-12-21T09:26:51Z');
  assert.equal(toTime('2026-12-21T09:26:51+08:00'), '2026-12-21T09:26:51+08:00');
  assert.equal(toTime(1766304411000), new Date(1766304411000).toISOString());
  assert.match(toTime(NAIVE), /2026-12-21T17:26:51[+-]\d{2}:\d{2}$/);
});

test('关键：进程时区不同，解析出的瞬间必须相同', () => {
  const script = path.join(__dirname, '..', 'scripts', 'tz-probe.js');
  const instants = ['UTC', 'Asia/Shanghai', 'America/New_York'].map((tz) => {
    const r = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, TZ: tz, USER_TZ: 'Asia/Shanghai', DATA_DIR: path.join(require('os').tmpdir(), 'dwq-tz-' + tz) },
      timeout: 40000,
    });
    assert.equal(r.status, 0, `子进程(tz=${tz})失败: ${r.stderr}`);
    return Number(String(r.stdout).trim());
  });
  assert.equal(instants[0], instants[1], `UTC 与 Shanghai 结果不一致: ${instants}`);
  assert.equal(instants[0], instants[2], `UTC 与 New_York 结果不一致: ${instants}`);
  // 归属日期必须是墙上的 12-21，而不是被进程时区推成 12-22
  assert.equal(localDateStr(new Date(instants[0])), '2026-12-21');
});

test('用户环境默认 USER_TZ 生效（本机 Asia/Shanghai 时偏移 +480）', () => {
  if (cfg.userTz !== 'Asia/Shanghai') return;           // 沙箱/CI 不强制
  assert.equal(utcOffsetMinutes(new Date(), cfg.userTz), 480);
});
