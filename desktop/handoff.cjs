'use strict';

const DINGTALK_JOIN_SCHEME = 'dingtalk://dingtalkclient/action/joingroup';
const DINGTALK_CONVERSATION_SCHEME = 'dingtalk://dingtalkclient/page/conversation';
const DINGTALK_INVITE_ORIGIN = 'https://qr.dingtalk.com';
const DINGTALK_INVITE_PATH = '/action/joingroup';
const MAX_MESSAGE_ID_LENGTH = 500;
const MAX_CONVERSATION_ID_LENGTH = 512;
const MAX_INVITE_CODE_LENGTH = 512;

function buildDingTalkConversationDeepLink(openConversationId) {
  const cid = typeof openConversationId === 'string' ? openConversationId.trim() : '';
  if (!cid || cid.length > MAX_CONVERSATION_ID_LENGTH) return null;
  const deepLink = new URL(DINGTALK_CONVERSATION_SCHEME);
  deepLink.searchParams.set('openConversationId', cid);
  return deepLink.toString();
}

function buildDingTalkJoinDeepLink(inviteUrl) {
  let invite;
  try {
    invite = new URL(String(inviteUrl || ''));
  } catch {
    return null;
  }
  if (
    invite.protocol !== 'https:'
    || invite.origin !== DINGTALK_INVITE_ORIGIN
    || invite.pathname !== DINGTALK_INVITE_PATH
  ) {
    return null;
  }
  const code = (invite.searchParams.get('code') || '').trim();
  if (!code || code.length > MAX_INVITE_CODE_LENGTH) return null;
  const deepLink = new URL(DINGTALK_JOIN_SCHEME);
  deepLink.searchParams.set('code', code);
  deepLink.searchParams.set('channel_from', 'h5_index');
  return deepLink.toString();
}

async function isDingTalkProtocolAvailable(electronApp) {
  if (!electronApp) return false;
  try {
    const name = electronApp.getApplicationNameForProtocol(DINGTALK_JOIN_SCHEME);
    if (typeof name === 'string' && name.trim()) return true;
  } catch {
    // 继续尝试异步查询处理器信息
  }
  try {
    const info = await electronApp.getApplicationInfoForProtocol(DINGTALK_JOIN_SCHEME);
    return Boolean(info && (
      (typeof info.path === 'string' && info.path.trim())
      || (typeof info.name === 'string' && info.name.trim())
    ));
  } catch {
    return false;
  }
}

async function openDingTalkHandoff({
  openMessageId,
  openConversationId,
  backendPort,
  electronApp,
  shell,
  fetchImpl = fetch,
}) {
  if (
    typeof openMessageId !== 'string'
    || !openMessageId
    || openMessageId.length > MAX_MESSAGE_ID_LENGTH
  ) {
    return { ok: false, reason: 'HANDOFF_FAILED' };
  }
  if (!(await isDingTalkProtocolAvailable(electronApp))) {
    return { ok: false, reason: 'DINGTALK_NOT_INSTALLED' };
  }
  const directDeepLink = buildDingTalkConversationDeepLink(openConversationId);
  if (directDeepLink) {
    try {
      await shell.openExternal(directDeepLink);
      return { ok: true };
    } catch {
      // 直连唤起失败时继续尝试短时效邀请链接
    }
  }
  if (!backendPort) return { ok: false, reason: 'HANDOFF_FAILED' };
  try {
    const response = await fetchImpl(
      `http://127.0.0.1:${backendPort}/handoff/dingtalk/${encodeURIComponent(openMessageId)}`,
      { redirect: 'manual' },
    );
    const inviteUrl = response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('location') || ''
      : '';
    if (response.status !== 302) return { ok: false, reason: 'HANDOFF_FAILED' };
    const deepLink = buildDingTalkJoinDeepLink(inviteUrl);
    if (!deepLink) return { ok: false, reason: 'HANDOFF_FAILED' };
    await shell.openExternal(deepLink);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'HANDOFF_FAILED' };
  }
}

module.exports = {
  buildDingTalkConversationDeepLink,
  buildDingTalkJoinDeepLink,
  isDingTalkProtocolAvailable,
  openDingTalkHandoff,
};
