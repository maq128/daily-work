'use strict';
const fs = require('fs');
const path = require('path');

const KEYS = ['DWQ_PROFILE', 'DWQ_DWS_BIN', 'DWQ_TIMEOUT'];

function parseEnv(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

function readConfig(file) {
  const env = parseEnv(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const parsedTimeout = Number(env.DWQ_TIMEOUT || 45);
  return {
    profile: env.DWQ_PROFILE || '',
    dwsBin: env.DWQ_DWS_BIN || 'dws',
    timeoutSec: Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 45,
    configFile: file,
  };
}

function validateConfig(input) {
  const profile = String(input && input.profile || '').trim();
  const dwsBin = String(input && input.dwsBin || 'dws').trim() || 'dws';
  const timeoutSec = Number(input && input.timeoutSec);
  if (/[\r\n]/.test(profile) || /[\r\n]/.test(dwsBin)) throw new Error('配置项不能包含换行');
  if (profile && !/^\S+:\S+$/.test(profile)) {
    throw new Error('钉钉身份格式应为 corpId:userId，可从 dws profile list 获取');
  }
  if (/\s{2,}/.test(dwsBin)) throw new Error('dws 可执行文件路径格式不正确');
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 600) {
    throw new Error('超时时间必须是 1 到 600 之间的整数秒');
  }
  return { profile, dwsBin, timeoutSec };
}

function saveConfig(file, input) {
  const value = validateConfig(input);
  const updates = {
    DWQ_PROFILE: value.profile,
    DWQ_DWS_BIN: value.dwsBin,
    DWQ_TIMEOUT: String(value.timeoutSec),
  };
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n') : [];
  const seen = new Set();
  const lines = existing.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eq = trimmed.indexOf('=');
    if (eq < 1) return line;
    const key = trimmed.slice(0, eq).trim();
    if (!KEYS.includes(key)) return line;
    seen.add(key);
    return `${key}=${updates[key]}`;
  });
  for (const key of KEYS) {
    if (!seen.has(key)) lines.push(`${key}=${updates[key]}`);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, lines.join('\r\n') + '\r\n', 'utf8');
  fs.renameSync(temp, file);
  return readConfig(file);
}

module.exports = { readConfig, saveConfig, validateConfig };
