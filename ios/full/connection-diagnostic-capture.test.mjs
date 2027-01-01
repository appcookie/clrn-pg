/** 验证持久系统日志回读时只选择当前启动及已验证 iOS 发布包。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCapturedConnectionDiagnostics } from './connection-diagnostic-capture.ts';

test('忽略启动边界前的记录、非目标版本和非诊断的系统说明', () => {
  const build = '2.0.2701011338+2701011338';
  const startedAt = 1798783000000;
  const detail = { event: 'probe.start', sessionId: 'session-1798783000000-abcdef', sequence: 1,
    timestamp: startedAt, platform: 'ios', build, node: 'node-2', selectionId: 'selection-3' };
  const event = fields => JSON.stringify({ eventMessage: `LAIWAN_CONNECTION_DIAGNOSTIC ${JSON.stringify(fields)}` });
  const report = parseCapturedConnectionDiagnostics([
    '查询开始', JSON.stringify({ eventMessage: '其他系统说明' }),
    event({ ...detail, timestamp: startedAt - 1 }), event({ ...detail, build: '1.0.1+1' }), event(detail),
  ].join('\n'), build, startedAt);
  assert.deepEqual(report, { markerCount: 3, events: [detail] });
});
