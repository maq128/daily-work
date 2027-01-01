'use strict';
// 路径解析与 spawn 计划（0.2.6）
// 为什么不再靠 stderr 文案判断"命令不存在"：中文 Windows 的 cmd.exe 用 OEM 码页输出
// "不是内部或外部命令"，而 spawnSync 以 utf8 解码得到乱码 → 分类失败（真机复现 2 次）。
// 因此改为：**先自行解析命令是否存在、是什么类型**，把不确定性挡在 spawn 之前。
const fs = require('fs');
const path = require('path');

const BATCH_EXT = ['.cmd', '.bat', '.com'];
const SEARCH_EXT = ['', '.exe', '.cmd', '.bat', '.com'];

function kindOf(file) {
  const ext = (String(file).match(/\.[A-Za-z0-9]+$/) || [''])[0].toLowerCase();
  if (BATCH_EXT.includes(ext)) return 'batch';
  if (ext === '.exe') return 'exe';
  return 'native';
}

// exists 可注入，便于在 Linux 上单测 Windows 分支（真机踩的坑大多无法在开发机复现）
function resolveBin({ platform = process.platform, bin = 'dws', env = process.env, exists = fs.existsSync } = {}) {
  const isWin = platform === 'win32';
  const sep = isWin ? ';' : ':';
  const looksPath = /[\\/]/.test(bin) || /^[A-Za-z]:/.test(bin);

  const probeExts = isWin ? SEARCH_EXT : ['', ''];
  const expand = (base) => {
    if (exists(base)) return base;
    if (!isWin) return null;                       // 非 Windows 不做 PATHEXT 猜测
    if (/\.[A-Za-z0-9]+$/.test(base)) return null; // 已有显式扩展名却不存在 → 认定缺失
    for (const e of probeExts) {
      if (!e) continue;
      const full = base + e;
      if (exists(full)) return full;
    }
    return null;
  };

  if (looksPath) {
    const hit = expand(bin);
    return hit ? { found: true, path: hit, kind: kindOf(hit) } : { found: false, kind: null, path: null };
  }

  const dirs = String(env.PATH || env.Path || '').split(sep).map((d) => d.trim()).filter(Boolean);
  for (const dir of dirs) {
    const base = path.join(dir, bin);
    if (exists(base) && !isWin) return { found: true, path: base, kind: 'native' };
    if (isWin) {
      const hit = expand(base);
      if (hit) return { found: true, path: hit, kind: kindOf(hit) };
    }
  }
  return { found: false, kind: null, path: null };
}

// shell 参数白名单：空格、引号、& | > ^ % 一律拒绝
const SAFE_ARG = /^[A-Za-z0-9+/=_.:@,+-]*$/;
const argsShellSafe = (argv) => argv.every((a) => SAFE_ARG.test(String(a)));

// Windows 上给 cmd.exe 的命令行需自己加引号（参数已过白名单）
function buildShellCommand(resolvedPath, argv) {
  return `"${String(resolvedPath).replace(/"/g, '')}" ${argv.join(' ')}`.trim();
}

// spawn 计划：
//  - 命令解析不到 → 不 spawn，直接 DWS_NOT_FOUND（修掉误判为 DWS_BAD_OUTPUT 的真机 bug）
//  - win32 + batch → 必须 shell（Node 禁无 shell spawn .cmd，CVE-2024-21538）
//  - win32 + exe / 非 win32 → direct，不引入 shell 攻击面
//  - win32 + 无扩展名裸名解析到 native/未知 → direct 优先，shell 兜底
function resolveSpawnPlan({ platform = process.platform, resolved, argv = [], mode = null }) {
  if (mode === 'shell') return ['shell'];
  if (mode === 'direct') return ['direct'];
  if (!resolved || !resolved.found) return [];
  const isWin = platform === 'win32';
  if (!isWin) return ['direct'];
  if (resolved.kind === 'batch') return argsShellSafe(argv) ? ['shell'] : ['guard:unsafe'];
  if (resolved.kind === 'exe' || resolved.kind === 'native') return ['direct'];
  return argsShellSafe(argv) ? ['direct', 'shell'] : ['direct'];
}

module.exports = { resolveBin, resolveSpawnPlan, argsShellSafe, buildShellCommand, kindOf, SAFE_ARG, BATCH_EXT };
