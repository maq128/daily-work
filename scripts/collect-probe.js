'use strict';
// 供 test/collect-child.test.js 在独立进程与独立 env 下探测采集路径（路径 1）
// 用法：DWQ_DWS_BIN=... node scripts/collect-probe.js
process.env.USER_TZ = process.env.USER_TZ || 'UTC';
process.env.PORT = '0';
const { start } = require('../src/server');
const dbm = require('../src/db');

(async () => {
  // start() 会往 stdout 打启动日志，会污染本脚本对外的 JSON 结果 → 静音后再输出
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = () => true;
  const srv = start();
  await new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const res = await fetch(`${B}/api/queue/refresh`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dwq-request': '1' }, body: '{}',
  });
  const body = await res.json().catch(() => null);
  process.stdout.write = realWrite;
  realWrite(JSON.stringify({ status: res.status, body }));
  srv.close(); dbm.close();
  process.exit(0);
})().catch((e) => { process.stderr.write(String(e && e.message)); process.exit(1); });
