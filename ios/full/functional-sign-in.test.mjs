import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeCase } from './functional/shared/case.ts';

test('从我的登录后切回大厅，验证大厅登录态才读取真实会话，缺会话仍失败', async () => {
  const actions = [];
  const device = {
    hideKeyboard: async () => {},
    terminate: async () => { actions.push('terminate'); },
  };
  const ui = new NativeCase(device, {});
  ui.loginForm = async () => {};
  ui.fill = async () => {};
  ui.visible = async id => { actions.push(`visible:${id}`); };
  ui.tap = async id => { actions.push(`tap:${id}`); };
  ui.network.waitForResponse = async (match, action) => {
    assert.deepEqual(match, { method: 'POST', path: '/public/v10/user/login/username/password' });
    await action();
    return { method: 'POST', url: 'https://api.shafayouxi.org/public/v10/user/login/username/password', status: 200,
      body: { ok: true }, session: 'unit-only' };
  };
  ui.network.sessions = async () => { actions.push('sessions'); return []; };
  await assert.rejects(ui.signIn({ username: 'unit-only', password: 'unit-only' }), /读取原生会话/);
  assert.deepEqual(actions, ['tap:sign-in-button', 'visible:hall-tab', 'tap:hall-tab',
    'visible:hall-auth-state-signed-in', 'sessions', 'terminate']);
  assert.equal(ui.session, undefined);
});

test('客服入口打开真实编辑器，必要时进入对话但不发送消息', async () => {
  const actions = [];
  const ui = new NativeCase({ wait: async (selector, options) => { actions.push(['wait', selector, options]); } }, {});
  ui.visible = async selector => { actions.push(['visible', selector]); };
  ui.tap = async selector => { actions.push(['tap', selector]); };
  ui.nodes = async selector => selector.text ? [{ text: 'New conversation' }] : [];
  ui.count = async (selector, count) => { actions.push(['count', selector, count]); };
  await ui.openOnlineSupport();
  assert.deepEqual(actions, [['wait', { res: 'faq-screen' }, { state: 'gone' }],
    ['visible', 'online-service-button'], ['tap', 'online-service-button'],
    ['tap', { text: 'New conversation' }], ['visible', { clazz: 'XCUIElementTypeTextView' }],
    ['count', { clazz: 'XCUIElementTypeTextView' }, 1]]);
});
