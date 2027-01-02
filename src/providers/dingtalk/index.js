'use strict';
const crypto = require('crypto');
const { db } = require('../../db');
const { cfg } = require('../../config');
const keyword = require('../../keyword');
const collector = require('./collector');

const IDENTITY_DOMAIN = 'daily-work:provider-identity:dingtalk:v1\0';

function identityFingerprint() {
  const profile = String(cfg.profile || '').trim();
  if (!profile) {
    throw Object.assign(new Error('未配置钉钉身份 DWQ_PROFILE'), {
      code: 'PROVIDER_NOT_CONFIGURED',
      http: 409,
    });
  }
  return crypto.createHash('sha256').update(IDENTITY_DOMAIN + profile).digest('hex');
}

function normalizeBundle(fetched) {
  const messages = new Map((fetched.messages || []).map((message) => [message.openMessageId, message]));
  const containers = (fetched.conversations || []).map((conversation) => ({
    externalId: conversation.openConversationId,
    title: conversation.title || null,
    metadata: { chatId: conversation.chatId || null, corpId: conversation.corpId || null },
  }));
  const items = (fetched.favorites || []).map((favorite) => {
    const rich = messages.get(favorite.openMessageId) || {};
    const text = rich.text || favorite.text || null;
    const extracted = text ? keyword.extract(text) : null;
    return {
      externalId: favorite.openMessageId,
      containerId: favorite.openConversationId || rich.openConversationId || null,
      containerName: rich.groupTitle || favorite.groupTitle || null,
      senderName: rich.senderName || favorite.senderName || null,
      senderId: rich.senderId || null,
      itemTime: rich.msgTime || favorite.createTime || null,
      itemType: rich.msgType || favorite.msgtype || 'text',
      text,
      media: rich.media || favorite.media || [],
      locator: rich.keyword || (extracted && extracted.keyword) || null,
      degraded: rich.degraded || (extracted ? extracted.degraded || null : 'no-text'),
      sourceValid: true,
    };
  });
  return {
    items,
    containers,
    invalidExternalIds: fetched.invalidMessageIds || [],
    paging: fetched.paging || {},
    full: fetched.full === true,
  };
}

async function syncInbox() {
  const fetched = await collector.fetchInbox();
  if (!fetched.ok) {
    return { ok: false, code: fetched.code || 'PROVIDER_UNAVAILABLE', hint: fetched.hint || null };
  }
  return { ok: true, bundle: normalizeBundle(fetched), hint: fetched.hint || null };
}

async function acknowledge(item) {
  const result = await collector.cancelFavorite({
    openMessageId: item.externalId,
    openConversationId: item.containerId,
  });
  if (result.ok) return { ok: true };
  return { ok: false, code: 'ACKNOWLEDGE_FAILED', providerCode: result.code || null };
}

function audit(externalId, outcome) {
  db().prepare(
    `INSERT INTO provider_audit (id, at, provider_id, external_id, actor, outcome)
     VALUES (?, ?, 'dingtalk', ?, 'local', ?)`
  ).run(crypto.randomUUID(), new Date().toISOString(), externalId, String(outcome).slice(0, 60));
}

async function handoff(item) {
  const result = await collector.runAsync([
    'chat', '+chat-invite-url', '--group', item.containerId, '--expires-seconds', '120',
  ]);
  if (!result.ok) {
    audit(item.externalId, result.code || 'DWS_FAILED');
    return {
      ok: false,
      code: 'HANDOFF_UNAVAILABLE',
      providerCode: result.code || null,
      message: `无法生成进群链接（${result.code || 'DWS_FAILED'}）。请改用：钉钉收藏面板点开，或复制定位词后在群内搜索。`,
    };
  }
  const url = (result.data.result && result.data.result.inviteUrl)
    || (result.data.data && result.data.data.inviteUrl)
    || '';
  if (!/^https:\/\/qr\.dingtalk\.com\/action\/joingroup\?/.test(url)) {
    audit(item.externalId, 'DWS_BAD_OUTPUT');
    return { ok: false, code: 'PROVIDER_BAD_RESPONSE', providerCode: 'DWS_BAD_OUTPUT' };
  }
  audit(item.externalId, 'redirect');
  return { ok: true, url };
}

function status() {
  const runtime = collector.spawnInfo();
  return {
    configured: Boolean(runtime.found),
    healthy: Boolean(runtime.found),
    message: runtime.found ? 'dws 可用' : '未找到 dws',
  };
}

function describe() {
  return {
    id: 'dingtalk',
    displayName: '钉钉',
    enabled: true,
    capabilities: ['sync', 'detail', 'acknowledge', 'handoff', 'identity', 'runtime'],
    labels: {
      sync: '同步钉钉收藏',
      acknowledge: '移除钉钉收藏',
      acknowledgeShort: '钉钉收藏',
    },
    status: status(),
  };
}

module.exports = {
  id: 'dingtalk',
  displayName: '钉钉',
  describe,
  syncInbox,
  acknowledge,
  handoff,
  identityFingerprint,
  getIdentity: () => ({ accountId: String(cfg.profile || '').trim() || null }),
  getStatus: status,
  collector,
};
