#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const native = path.join(root, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
const savedNative = fs.existsSync(native) ? fs.readFileSync(native) : null;

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`命令失败：node ${args.join(' ')}`);
}

async function main() {
  let code = 0;
  try {
  run([path.join(root, 'scripts', 'generate-desktop-icons.js')]);
  const webBuild = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'web:build'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (webBuild.status !== 0) throw new Error('web:build 失败');
  const builderCli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
  run([builderCli, '--win', 'dir', '--x64']);
  const builtDir = path.join(root, 'release-desktop', 'win-unpacked');
  const finalDir = path.join(root, 'release-desktop', 'daily-work-win-x64');
  if (!fs.existsSync(builtDir)) throw new Error(`未找到构建目录：${builtDir}`);
  await fs.promises.rm(finalDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  await fs.promises.rename(builtDir, finalDir);
  const debugFile = path.join(root, 'release-desktop', 'builder-debug.yml');
  await fs.promises.rm(debugFile, { force: true, maxRetries: 20, retryDelay: 100 });
  process.stdout.write(`桌面目录构建完成：${finalDir}\n`);
  } catch (error) {
    console.error(error.message || error);
    code = 1;
  } finally {
    if (savedNative) {
      fs.mkdirSync(path.dirname(native), { recursive: true });
      fs.writeFileSync(native, savedNative);
    }
  }
  process.exit(code);
}

main();
