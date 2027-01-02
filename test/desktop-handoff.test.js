'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  buildDingTalkConversationDeepLink,
  buildDingTalkJoinDeepLink,
  isDingTalkProtocolAvailable,
  openDingTalkHandoff,
} = require('../desktop/handoff.cjs');

function responseWith(status, location = '') {
  return {
    status,
    headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) },
  };
}

test('将原会话标识编码为钉钉客户端直连深链', () => {
  assert.equal(
    buildDingTalkConversationDeepLink('cid+A/B==&tag=1'),
    'dingtalk://dingtalkclient/page/conversation?openConversationId=cid%2BA%2FB%3D%3D%26tag%3D1',
  );
});

test('拒绝缺少会话标识或超长的直连参数', () => {
  assert.equal(buildDingTalkConversationDeepLink(''), null);
  assert.equal(buildDingTalkConversationDeepLink('   '), null);
  assert.equal(buildDingTalkConversationDeepLink(null), null);
  assert.equal(buildDingTalkConversationDeepLink(undefined), null);
  assert.equal(buildDingTalkConversationDeepLink('x'.repeat(513)), null);
});

test('将钉钉入群邀请链接转换为客户端加入群聊深链', () => {
  assert.equal(
    buildDingTalkJoinDeepLink('https://qr.dingtalk.com/action/joingroup?code=abc%2B123'),
    'dingtalk://dingtalkclient/action/joingroup?code=abc%2B123&channel_from=h5_index',
  );
});

test('拒绝非钉钉入群链接、缺少邀请码或超长邀请码', () => {
  assert.equal(buildDingTalkJoinDeepLink('http://qr.dingtalk.com/action/joingroup?code=abc'), null);
  assert.equal(buildDingTalkJoinDeepLink('https://example.com/action/joingroup?code=abc'), null);
  assert.equal(buildDingTalkJoinDeepLink('https://qr.dingtalk.com/other?code=abc'), null);
  assert.equal(buildDingTalkJoinDeepLink('https://qr.dingtalk.com/action/joingroup?code='), null);
  assert.equal(buildDingTalkJoinDeepLink(`https://qr.dingtalk.com/action/joingroup?code=${'x'.repeat(513)}`), null);
  assert.equal(buildDingTalkJoinDeepLink('not-a-url'), null);
});

test('安全探测钉钉协议处理器并兼容同步名称与异步信息查询', async () => {
  assert.equal(await isDingTalkProtocolAvailable({ getApplicationNameForProtocol: () => '钉钉' }), true);
  assert.equal(await isDingTalkProtocolAvailable({
    getApplicationNameForProtocol: () => '',
    getApplicationInfoForProtocol: async () => ({ path: 'C:\\DingDing\\DingtalkScheme.exe', name: '' }),
  }), true);
  assert.equal(await isDingTalkProtocolAvailable({
    getApplicationNameForProtocol: () => { throw new Error('unavailable'); },
    getApplicationInfoForProtocol: async () => ({ path: '', name: '钉钉' }),
  }), true);
  assert.equal(await isDingTalkProtocolAvailable({
    getApplicationNameForProtocol: () => '',
    getApplicationInfoForProtocol: async () => { throw new Error('not found'); },
  }), false);
  assert.equal(await isDingTalkProtocolAvailable(null), false);
});

test('未检测到钉钉时直接返回未安装且不请求邀请链接或外部打开', async () => {
  let fetched = false;
  let opened = false;
  const result = await openDingTalkHandoff({
    openMessageId: 'msg-1==',
    openConversationId: 'cid-1==',
    backendPort: 12345,
    electronApp: {
      getApplicationNameForProtocol: () => '',
      getApplicationInfoForProtocol: async () => { throw new Error('not found'); },
    },
    shell: { openExternal: async () => { opened = true; } },
    fetchImpl: async () => { fetched = true; return responseWith(302); },
  });
  assert.deepEqual(result, { ok: false, reason: 'DINGTALK_NOT_INSTALLED' });
  assert.equal(fetched, false);
  assert.equal(opened, false);
});

test('检测到钉钉后优先通过直连协议打开原会话且不请求邀请链接', async () => {
  const opened = [];
  let fetched = false;
  const result = await openDingTalkHandoff({
    openMessageId: 'msg-1==',
    openConversationId: 'cid+A/B==',
    backendPort: 12345,
    electronApp: { getApplicationNameForProtocol: () => '钉钉' },
    shell: { openExternal: async (url) => { opened.push(url); } },
    fetchImpl: async () => { fetched = true; return responseWith(302); },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(fetched, false);
  assert.deepEqual(opened, [
    'dingtalk://dingtalkclient/page/conversation?openConversationId=cid%2BA%2FB%3D%3D',
  ]);
});

test('直连唤起失败后回退到短时效邀请链接', async () => {
  const opened = [];
  const requests = [];
  const result = await openDingTalkHandoff({
    openMessageId: 'msg-1==',
    openConversationId: 'cid-1==',
    backendPort: 12345,
    electronApp: { getApplicationNameForProtocol: () => '钉钉' },
    shell: {
      openExternal: async (url) => {
        if (url.startsWith('dingtalk://dingtalkclient/page/conversation')) throw new Error('direct failed');
        opened.push(url);
      },
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return responseWith(302, 'https://qr.dingtalk.com/action/joingroup?code=invite%2Fcode');
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(requests, [{
    url: 'http://127.0.0.1:12345/handoff/dingtalk/msg-1%3D%3D',
    options: { redirect: 'manual' },
  }]);
  assert.deepEqual(opened, [
    'dingtalk://dingtalkclient/action/joingroup?code=invite%2Fcode&channel_from=h5_index',
  ]);
});

test('缺少原会话标识时沿用短时效邀请链接流程', async () => {
  const opened = [];
  const requests = [];
  const result = await openDingTalkHandoff({
    openMessageId: 'msg-1==',
    backendPort: 12345,
    electronApp: { getApplicationNameForProtocol: () => '钉钉' },
    shell: { openExternal: async (url) => { opened.push(url); } },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return responseWith(302, 'https://qr.dingtalk.com/action/joingroup?code=invite%2Fcode');
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(requests, [{
    url: 'http://127.0.0.1:12345/handoff/dingtalk/msg-1%3D%3D',
    options: { redirect: 'manual' },
  }]);
  assert.deepEqual(opened, [
    'dingtalk://dingtalkclient/action/joingroup?code=invite%2Fcode&channel_from=h5_index',
  ]);
});

test('邀请换取失败、非法跳转地址或协议打开失败时返回通用失败且不回退浏览器', async () => {
  const appStub = { getApplicationNameForProtocol: () => '钉钉' };
  let openCalls = 0;
  const shellStub = { openExternal: async () => { openCalls += 1; } };

  const inviteFailure = await openDingTalkHandoff({
    openMessageId: 'msg-1==', backendPort: 12345, electronApp: appStub, shell: shellStub,
    fetchImpl: async () => responseWith(502),
  });
  assert.deepEqual(inviteFailure, { ok: false, reason: 'HANDOFF_FAILED' });

  const badRedirect = await openDingTalkHandoff({
    openMessageId: 'msg-1==', backendPort: 12345, electronApp: appStub, shell: shellStub,
    fetchImpl: async () => responseWith(302, 'https://example.com/download'),
  });
  assert.deepEqual(badRedirect, { ok: false, reason: 'HANDOFF_FAILED' });

  const openFailure = await openDingTalkHandoff({
    openMessageId: 'msg-1==', backendPort: 12345, electronApp: appStub,
    shell: { openExternal: async () => { throw new Error('failed'); } },
    fetchImpl: async () => responseWith(302, 'https://qr.dingtalk.com/action/joingroup?code=valid'),
  });
  assert.deepEqual(openFailure, { ok: false, reason: 'HANDOFF_FAILED' });
  assert.equal(openCalls, 0);
});
