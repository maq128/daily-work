'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dwq-provider-'));
process.env.DATA_DIR = tmp;
process.env.USER_TZ = 'UTC';
process.env.DWQ_PROFILE = 'provider-test:user';

const dbm = require('../src/db');
const inbox = require('../src/inbox');
const providers = require('../src/providers/registry');
dbm.migrate();

const apiProvider = {
  id: 'todo-api',
  displayName: '内部待办',
  describe: () => ({
    id: 'todo-api',
    displayName: '内部待办',
    enabled: true,
    capabilities: ['sync', 'detail', 'acknowledge', 'handoff', 'identity'],
    labels: { acknowledge: '标记完成' },
    status: { configured: true, healthy: true, message: 'API 可用' },
  }),
  identityFingerprint: () => 'a'.repeat(64),
  syncInbox: async () => ({ ok: true, bundle: { items: [], containers: [], paging: {}, full: true } }),
  acknowledge: async () => ({ ok: true }),
  handoff: async (item) => ({ ok: true, url: `https://intranet.example/todo/${item.externalId}` }),
};
providers.register(apiProvider);

test('多个 Provider 可同时注册、入库、展示并独立确认', async () => {
  assert.deepEqual(providers.list().map((provider) => provider.id).sort(), ['dingtalk', 'todo-api']);
  inbox.ingestBundle({
    providerId: 'dingtalk',
    items: [{ externalId: 'dt-1', containerId: 'chat-1', text: '钉钉事项' }],
    paging: { complete: true, failures: [] },
    full: true,
  });
  inbox.ingestBundle({
    providerId: 'todo-api',
    items: [{ externalId: 'todo-1', containerId: 'project-1', text: '内部待办事项' }],
    paging: { complete: true, failures: [] },
    full: true,
  });

  const queue = inbox.queue();
  assert.deepEqual(queue.map((item) => item.providerId).sort(), ['dingtalk', 'todo-api']);
  assert.equal(queue.find((item) => item.providerId === 'todo-api').externalId, 'todo-1');

  const converted = inbox.convert({ providerId: 'todo-api', externalId: 'todo-1' });
  assert.equal(converted.task.source_provider_id, 'todo-api');
  const result = await providers.get('todo-api').acknowledge({ externalId: 'todo-1' });
  assert.equal(result.ok, true);
  inbox.markAcknowledged('todo-api', 'todo-1');
  assert.equal(inbox.queue().some((item) => item.providerId === 'todo-api'), false);
  assert.equal(inbox.queue().some((item) => item.providerId === 'dingtalk'), true);
  const handoff = await providers.get('todo-api').handoff({ externalId: 'todo-1' });
  assert.equal(handoff.url, 'https://intranet.example/todo/todo-1');
});

test('teardown', () => {
  dbm.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
