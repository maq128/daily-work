'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { trayMenuTemplate } = require('../desktop/tray-menu.cjs');

test('托盘菜单提供导出、导入和配置入口', () => {
  const called = [];
  const template = trayMenuTemplate({
    show: () => called.push('show'),
    hide: () => called.push('hide'),
    export: () => called.push('export'),
    import: () => called.push('import'),
    config: () => called.push('config'),
    quit: () => called.push('quit'),
  });
  assert.deepEqual(
    template.filter((item) => item.label).map((item) => item.label),
    ['显示主窗口', '隐藏到托盘', '导出数据…', '导入数据…', '配置…', '退出']
  );
  for (const label of ['导出数据…', '导入数据…', '配置…']) {
    template.find((item) => item.label === label).click();
  }
  assert.deepEqual(called, ['export', 'import', 'config']);
});
