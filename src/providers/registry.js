'use strict';
const dingtalk = require('./dingtalk');

const providers = new Map([[dingtalk.id, dingtalk]]);

function register(provider) {
  if (!provider || !provider.id) throw new Error('Provider 必须声明 id');
  providers.set(provider.id, provider);
}

function get(providerId) {
  const provider = providers.get(String(providerId || ''));
  if (!provider) {
    throw Object.assign(new Error(`未知外部来源：${providerId}`), {
      code: 'PROVIDER_NOT_FOUND',
      http: 404,
    });
  }
  return provider;
}

function list() {
  return Array.from(providers.values()).map((provider) => provider.describe());
}

function enabled() {
  return Array.from(providers.values()).filter((provider) => provider.describe().enabled !== false);
}

module.exports = { register, get, list, enabled, providers };
