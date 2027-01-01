'use strict';
const fs = require('fs');
const path = require('path');

const THEMES = ['light', 'dark', 'system'];
const KEYS = ['DWQ_PROFILE', 'DWQ_TIMEOUT', 'DWQ_THEME'];

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : 'system';
}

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
    timeoutSec: Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 45,
    theme: normalizeTheme(env.DWQ_THEME),
    configFile: file,
  };
}

function validateConfig(input) {
  const profile = String(input && input.profile || '').trim();
  const timeoutSec = Number(input && input.timeoutSec);
  const theme = input && input.theme === undefined ? 'system' : String(input.theme);
  if (/[\r\n]/.test(profile)) throw new Error('配置项不能包含换行');
  if (profile && !/^\S+:\S+$/.test(profile)) {
    throw new Error('钉钉身份格式应为 corpId:userId，可从 dws profile list 获取');
  }
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 600) {
    throw new Error('超时时间必须是 1 到 600 之间的整数秒');
  }
  if (!THEMES.includes(theme)) throw new Error('界面主题必须是 light、dark 或 system');
  return { profile, timeoutSec, theme };
}

function saveConfig(file, input) {
  const current = readConfig(file);
  const value = validateConfig({
    ...input,
    theme: input && input.theme !== undefined ? input.theme : current.theme,
  });
  const updates = {
    DWQ_PROFILE: value.profile,
    DWQ_TIMEOUT: String(value.timeoutSec),
    DWQ_THEME: value.theme,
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
