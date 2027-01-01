/** 验证原生日志白名单，以及同一选线轮内的事件关联。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNativeProbeFailure, assertNativeSelection, diagnosticPrefix, parseConnectionEvent } from './connection-diagnostic-log.ts';

const platform = 'android';
const build = '1.0.300046801+300046801';
const source = { sessionId: 'session-1798776000000-h7b42', selectionId: 'selection-7', timestamp: 1798776000000,
  platform, build, phase: 'api' };

/** 从模拟的设备日志行生成事件，测试采集器而不是制造应用验收证据。
 * @param event - 应用诊断事件名。
 * @param sequence - 应用日志顺序。
 * @param fields - 本条事件的额外测试字段。
 */
function line(event, sequence, fields = {}) {
  return `12:00:00.000 ReactNativeJS ${diagnosticPrefix}${JSON.stringify({ ...source, event, sequence, ...fields })}`;
}

test('日志附件不保留真实地址、任意字符串、身份和正文', () => {
  const event = parseConnectionEvent(line('probe.failed', 1, {
    node: 'node-3', candidates: ['node-3', 'https://internal.example/secret'], httpStatus: 503,
    reason: 'password=secret', errorCategory: 'http', body: { username: 'private' },
  }), platform, build);
  assert.deepEqual(event, { ...source, event: 'probe.failed', sequence: 1, node: 'node-3',
    candidates: ['node-3'], httpStatus: 503, errorCategory: 'http' });
});

for (const untrusted of [
  line('probe.start', 1, { build: '1.0.1+1' }),
  line('probe.start', 1, { platform: 'ios' }),
  line('https://internal.example/event', 1),
  line('probe.start', 1).slice(0, -1),
]) {
  test('拒绝非目标构建、非目标平台、未知事件或不完整日志', () => {
    assert.equal(parseConnectionEvent(untrusted, platform, build), undefined);
  });
}

test('同轮探测返回的逻辑节点应与最终选择一致', () => {
  const start = parseConnectionEvent(line('selection.start', 1), platform, build);
  const probe = parseConnectionEvent(line('probe.result', 2, { node: 'node-3' }), platform, build);
  const completion = parseConnectionEvent(line('selection.complete', 3, { selected: ['node-3'] }), platform, build);
  assert.doesNotThrow(() => assertNativeSelection([start, probe, completion]));
  assert.throws(() => assertNativeSelection([start, { ...probe, selectionId: 'selection-6' }, completion]), /同轮关联/);
  assert.throws(() => assertNativeSelection([start, { ...probe, node: 'node-2' }, completion]), /同轮关联/);
  assert.throws(() => assertNativeSelection([start, { ...probe, sequence: 4 }, completion]), /同轮关联/);
});

test('应用日志区分 HTTP 503 和无响应超时，且恢复必须在同一次启动随后出现', () => {
  const start = parseConnectionEvent(line('probe.start', 2, { node: 'node-3' }), platform, build);
  const timedOut = parseConnectionEvent(line('probe.failed', 3, {
    node: 'node-3', errorCategory: 'timeout', response: 'unavailable',
  }), platform, build);
  const httpFailure = { ...timedOut, errorCategory: 'http', httpStatus: 503, response: 'received' };
  assert.equal(assertNativeProbeFailure([start, timedOut], 'timeout'), timedOut);
  assert.equal(assertNativeProbeFailure([start, httpFailure], 'http'), httpFailure);
  assert.throws(() => assertNativeProbeFailure([start, { ...timedOut, httpStatus: 0 }], 'timeout'), /关联记录/);
  assert.throws(() => assertNativeProbeFailure([start, { ...httpFailure, node: 'node-2' }], 'http'), /关联记录/);
  const selection = { ...start, event: 'selection.start', sequence: 4 };
  const result = { ...start, event: 'probe.result', sequence: 5 };
  const completed = { ...start, event: 'selection.complete', sequence: 6, selected: ['node-3'] };
  assert.doesNotThrow(() => assertNativeSelection([selection, result, completed], timedOut));
  assert.throws(() => assertNativeSelection([selection, result, completed], { ...timedOut, sequence: 7 }), /同轮关联/);
});
