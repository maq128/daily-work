'use strict';
const path = require('path');

function resolveUserRoot(env = process.env, osHome = '') {
  if (env.DWQ_USER_DIR) return path.resolve(env.DWQ_USER_DIR);
  const profile = env.USERPROFILE || env.HOME || osHome;
  const localAppData = env.LOCALAPPDATA
    || (profile ? path.join(profile, 'AppData', 'Local') : '');
  if (!localAppData) throw new Error('无法确定用户数据目录：请设置 LOCALAPPDATA 或 DWQ_USER_DIR');
  return path.join(path.resolve(localAppData), 'daily-work');
}

module.exports = { resolveUserRoot };
