'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const RELEASE_API = 'https://api.github.com/repos/DingTalk-Real-AI/dingtalk-workspace-cli/releases/latest';
const ASSET_BY_ARCH = {
  x64: 'dws-windows-amd64.zip',
  arm64: 'dws-windows-arm64.zip',
};
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_DELAY_MS = 900;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryableStatus(status) {
  return status === 429 || status >= 500;
}

function describeFetchError(error) {
  const code = error && error.cause && (error.cause.code || error.cause.message);
  return `${error && error.message ? error.message : String(error)}${code ? `（${code}）` : ''}`;
}

async function fetchWithRetry(fetchImpl, url, options, { retryDelayMs, label }) {
  let lastError = null;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchImpl(url, options);
      if (response.ok) return response;
      lastError = new Error(`${label}失败（HTTP ${response.status}）`);
      if (!retryableStatus(response.status)) throw lastError;
    } catch (error) {
      if (error && /HTTP \d+/.test(error.message || '') && !/HTTP (?:429|5\d\d)/.test(error.message)) {
        throw error;
      }
      lastError = error;
    }
    if (attempt < DOWNLOAD_ATTEMPTS) await sleep(retryDelayMs * attempt);
  }
  throw lastError || new Error(`${label}失败`);
}

function managedDwsPath(userRoot) {
  return path.join(userRoot, 'tools', 'dws', process.platform === 'win32' ? 'dws.exe' : 'dws');
}

function findSystemDws({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const dirs = String(env.PATH || env.Path || env.path || '')
    .split(platform === 'win32' ? ';' : ':')
    .map((dir) => dir.trim())
    .filter(Boolean);
  const names = platform === 'win32' ? ['dws.exe', 'dws.cmd', 'dws.bat', 'dws.com'] : ['dws'];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function detectDws({ userRoot, env = process.env, platform = process.platform, exists = fs.existsSync }) {
  const system = findSystemDws({ env, platform, exists });
  if (system) return { found: true, source: 'system', location: system, bin: system };
  const managed = managedDwsPath(userRoot);
  return { found: exists(managed), source: 'managed', location: managed, bin: managed };
}

function extractZipEntry(bytes, wantedName) {
  const archive = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let eocd = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 65557); i -= 1) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('dws 压缩包格式无效');
  const count = archive.readUInt16LE(eocd + 10);
  let offset = archive.readUInt32LE(eocd + 16);
  const wanted = wantedName.toLowerCase();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('dws 压缩包目录损坏');
    }
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
    if (name.toLowerCase() === wanted) {
      if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) {
        throw new Error('dws 压缩包条目损坏');
      }
      const localNameLength = archive.readUInt16LE(localOffset + 26);
      const localExtraLength = archive.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = archive.subarray(start, start + compressedSize);
      let output;
      if (method === 0) output = Buffer.from(compressed);
      else if (method === 8) output = zlib.inflateRawSync(compressed);
      else throw new Error(`dws 压缩包使用了不支持的压缩方式：${method}`);
      if (output.length !== uncompressedSize) throw new Error('dws 可执行文件解压大小不正确');
      return output;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

function parseDigest(text) {
  const match = String(text || '').trim().match(/^(?:sha256:)?([0-9a-f]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

async function resolveExpectedDigest(release, asset, fetchImpl) {
  const direct = parseDigest(asset && asset.digest);
  if (direct) return direct;
  const checksums = (release.assets || []).find((item) => item && item.name === 'checksums.txt');
  if (!checksums || !checksums.browser_download_url) return null;
  let response;
  try {
    response = await fetchWithRetry(fetchImpl, checksums.browser_download_url, {
      headers: { 'User-Agent': 'daily-work' },
      redirect: 'follow',
    }, { retryDelayMs: 0, label: '获取 dws 校验文件' });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const line = String(await response.text()).split(/\r?\n/)
    .find((item) => item.trim().endsWith(` ${asset.name}`) || item.trim().endsWith(` *${asset.name}`));
  return line ? parseDigest(line.trim().split(/\s+/)[0]) : null;
}

async function installManagedDws({
  userRoot,
  targetFile,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  retryDelayMs = RETRY_DELAY_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前运行环境不支持下载 dws');
  const target = targetFile || managedDwsPath(userRoot);
  const assetName = ASSET_BY_ARCH[arch];
  if (!assetName) throw new Error(`不支持的 Windows 架构：${arch}`);

  const releaseResponse = await fetchWithRetry(fetchImpl, RELEASE_API, {
    headers: { 'User-Agent': 'daily-work', Accept: 'application/vnd.github+json' },
    redirect: 'follow',
  }, { retryDelayMs, label: '获取 dws 发布信息' });
  const release = await releaseResponse.json();
  const asset = (release.assets || []).find((item) => item && item.name === assetName);
  if (!asset || !asset.browser_download_url) throw new Error(`未找到当前架构的 dws 安装包：${assetName}`);
  const expected = await resolveExpectedDigest(release, asset, fetchImpl);
  if (!expected) throw new Error('无法校验 dws 安装包完整性');

  let archive = null;
  let lastDownloadError = null;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const download = await fetchWithRetry(fetchImpl, asset.browser_download_url, {
        headers: { 'User-Agent': 'daily-work' },
        redirect: 'follow',
      }, { retryDelayMs, label: '下载 dws' });
      const candidate = Buffer.from(await download.arrayBuffer());
      const actual = crypto.createHash('sha256').update(candidate).digest('hex');
      if (actual !== expected) throw new Error('dws 安装包校验失败，已取消安装');
      archive = candidate;
      break;
    } catch (error) {
      lastDownloadError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) await sleep(retryDelayMs * attempt);
    }
  }
  if (!archive) {
    if (/^下载 dws 失败/.test(lastDownloadError.message || '')) throw lastDownloadError;
    throw new Error(`下载 dws 失败：${describeFetchError(lastDownloadError)}`);
  }
  const executable = extractZipEntry(archive, path.basename(target));
  if (!executable || executable.length < 2 || executable[0] !== 0x4d || executable[1] !== 0x5a) {
    throw new Error('dws 安装包中未找到有效的 Windows 可执行文件');
  }

  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  const temp = path.join(directory, `.dws-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(temp, executable);
    fs.renameSync(temp, target);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* 临时文件清理失败不覆盖安装错误 */ }
    throw error;
  }
  return {
    location: target,
    version: String(release.tag_name || '').replace(/^v/, ''),
    source: 'managed',
  };
}

module.exports = {
  ASSET_BY_ARCH,
  RELEASE_API,
  detectDws,
  extractZipEntry,
  findSystemDws,
  installManagedDws,
  managedDwsPath,
};
