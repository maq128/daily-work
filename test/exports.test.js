'use strict';
// 模块导出契约测试。
// 动机（真实发生过 4 次）：整段替换/删死代码时把 module.exports 或 let 声明一起截掉，
// 症状是"某些函数突然 not a function / not defined"，靠肉眼看 diff 抓不住。
const assert = require('node:assert/strict');
const { test } = require('node:test');

const EXPECT = {
  '../src/db': ['db', 'open', 'migrate', 'tx', 'integrityCheck', 'close'],
  '../src/config': ['cfg', 'localDateStr', 'todayLocal', 'nowIso', 'utcOffsetMinutes', 'wallToIso'],
  '../src/state-machine': ['createTask', 'setTitle', 'setStatus', 'enterWorkday', 'complete', 'hold',
    'deleteWorkLog', 'deleteTask', 'openWorkday', 'enrollOpenTasks', 'board', 'detail', 'openSession', 'byId', 'cardMessage'],
  '../src/inbox': ['ingestBundle', 'queue', 'convert', 'markAcknowledged', 'ignore', 'upsertExternalItem'],
  '../src/tags': ['listTags', 'tagsForTask', 'tagsByTaskIds', 'saveForTask'],
  '../src/dw-archive': ['createDw', 'readDw'],
  '../src/sync': ['exportPackage', 'inspectPackage', 'applyImportPackage'],
  '../src/keyword': ['extract', 'candidates', 'normalize'],
  '../src/providers/dingtalk/collector': ['fetchInbox', 'cancelFavorite', 'probe', 'run', 'runText', 'resolveBin', 'resetSpawnMode'],
  '../src/driver': ['open', 'describe'],
  '../src/binres': ['resolveBin', 'resolveSpawnPlan', 'buildShellCommand', 'argsShellSafe'],
};

// 期望类型：函数是默认；配置类对象显式声明，否则我把 cfg 断言成函数、测试自己先错
for (const [mod, names] of Object.entries(EXPECT)) {
  test(`${mod} 导出契约（含被引用但未定义的符号）`, () => {
    const m = require(mod);
    for (const n of names) {
      const want = n === 'cfg' ? 'object' : 'function';
      assert.equal(typeof m[n], want, `${mod} 缺少导出 ${n}（应为 ${want}）`);
    }
  });
}

test('inbox 内部引用的辅助函数必须真实存在（曾因整段替换丢失定义导致模块加载即 ReferenceError）', () => {
  const src = require('fs').readFileSync(require.resolve('../src/inbox.js'), 'utf8');
  const body = src.replace(/module\.exports[\s\S]*$/, '');
  const defined = new Set([...body.matchAll(/^(?:function|const|let)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]));
  const exported = [...src.matchAll(/module\.exports\s*=\s*\{([\s\S]*?)\};/g)]
    .flatMap((m) => m[1].split(',')).map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  for (const name of exported) {
    assert.ok(defined.has(name) || /^(default|module)$/.test(name), `inbox 导出了未定义的符号：${name}`);
  }
  for (const helper of ['rowDegraded', 'alternativesFor', 'corpusFor', 'suggestTitle']) {
    if (body.includes(helper + '(')) {
      assert.ok(defined.has(helper), `inbox 调用了 ${helper}() 但没有定义它`);
    }
  }
});

test('node:sqlite 与 better-sqlite3 至少有一个可用（否则服务起不来）', () => {
  const { describe: d } = require('../src/driver');
  const info = d();
  assert.ok(info.nodeSqlite || info.betterSqlite3, JSON.stringify(info));
});
