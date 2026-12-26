#!/usr/bin/env node
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveUserRoot } = require('../desktop/paths.cjs');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function parseEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function copyContents(source, target, skipHidden = false) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (skipHidden && entry.name.startsWith('.')) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyContents(from, to, skipHidden);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

try {
  const sourceRoot = path.resolve(argValue('--from', process.cwd()));
  const targetRoot = resolveUserRoot(process.env, os.homedir());
  const force = process.argv.includes('--force');
  const sourceData = path.join(sourceRoot, 'data');
  const sourceDb = path.join(sourceData, 'worklog.db');
  if (!fs.existsSync(sourceDb)) throw new Error(`未找到旧数据库：${sourceDb}`);
  const targetDb = path.join(targetRoot, 'data', 'worklog.db');
  if (fs.existsSync(targetDb) && !force) {
    throw new Error(`目标已有数据：${targetRoot}\\data；确认覆盖时加 --force`);
  }
  copyContents(sourceData, path.join(targetRoot, 'data'), true);
  const sourceBackups = path.join(sourceRoot, 'backups');
  if (fs.existsSync(sourceBackups)) {
    copyContents(sourceBackups, path.join(targetRoot, 'backups'), true);
  }
  const oldEnv = parseEnv(path.join(sourceRoot, '.env'));
  const keep = ['DWQ_PROFILE', 'DWQ_DWS_BIN', 'DWQ_TIMEOUT', 'DWQ_DRIVER', 'USER_TZ'];
  const lines = [
    '# 由旧目录迁移的桌面版配置',
    ...keep.filter((key) => oldEnv[key]).map((key) => `${key}=${oldEnv[key]}`),
    '',
  ];
  const configFile = path.join(targetRoot, 'config.env');
  if (!fs.existsSync(configFile) || force) fs.writeFileSync(configFile, lines.join('\r\n'), 'utf8');
  process.stdout.write(`已迁移到 ${targetRoot}\n旧目录保持不变。\n`);
} catch (error) {
  console.error(`迁移失败：${error.message || error}`);
  process.exit(1);
}
