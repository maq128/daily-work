'use strict';
// 子进程探针：在不同 TZ 下打印同一裸墙面时间的解析瞬间
const { toTime } = require('../src/providers/dingtalk/collector');
process.stdout.write(String(new Date(toTime('2026-12-21 17:26:51')).getTime()));
