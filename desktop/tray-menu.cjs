'use strict';

function trayMenuTemplate(actions) {
  const run = (name) => () => actions[name]();
  return [
    { label: '显示主窗口', click: run('show') },
    { label: '隐藏到托盘', click: run('hide') },
    { type: 'separator' },
    { label: '导出数据…', click: run('export') },
    { label: '导入数据…', click: run('import') },
    { label: '配置…', click: run('config') },
    { type: 'separator' },
    { label: '退出', click: run('quit') },
  ];
}

module.exports = { trayMenuTemplate };
