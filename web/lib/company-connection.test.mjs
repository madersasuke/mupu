import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyConnectionBridge, companyConnectionLabel } from './company-connection.ts';

const state = (yue, updates, status = 'partial') => ({
  status, checking: false, checkedAt: '2026-10-21T01:00:00.000Z', nextCheckAt: null,
  yue: { status: yue, message: '' }, updates: { status: updates, message: '' }, message: '',
});

test('company connection indicator separates real connectivity from configuration and failures', () => {
  assert.equal(companyConnectionLabel(state('connected', 'connected', 'connected')), '模型服务已连接');
  assert.equal(companyConnectionLabel(state('not-configured', 'not-configured', 'not-configured')), '服务尚未配置');
  assert.equal(companyConnectionLabel(state('connected', 'unreachable')), '待恢复连接');
  assert.equal(companyConnectionLabel(state('auth-failed', 'connected')), '服务需处理');
  assert.equal(companyConnectionLabel(state('model-not-ready', 'connected')), '服务需处理');
  assert.equal(companyConnectionLabel({ ...state('checking', 'checking', 'checking'), checking: true, checkedAt: null }), '正在检查服务');
});

test('old desktop and browser previews do not invent a company connection bridge', () => {
  const original = globalThis.window;
  try {
    delete globalThis.window;
    assert.equal(companyConnectionBridge(), undefined);
    globalThis.window = { mupuDesktop: { getUpdateState: async () => ({ configured: true }) } };
    assert.equal(companyConnectionBridge(), undefined);
    const bridge = { getCompanyConnectionState() {}, checkCompanyConnection() {}, onCompanyConnectionState() {} };
    globalThis.window = { mupuDesktop: bridge };
    assert.equal(companyConnectionBridge(), bridge);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
});
