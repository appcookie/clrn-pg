/** 读取专用 iOS Simulator 的持久诊断日志，按本轮启动及发布构建过滤。 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, type TestInfo } from '@playwright/test';
import { readVerifiedBuild } from '../release.mjs';
import { assertNativeProbeFailure, assertNativeSelection, diagnosticPrefix, parseConnectionEvent, type NativeConnectionEvent } from './connection-diagnostic-log';

const execute = promisify(execFile);
const predicate = 'subsystem == "com.laiwan.connection-diagnostics" AND eventMessage CONTAINS "LAIWAN_CONNECTION_DIAGNOSTIC"';

/** 只读取 log show 的 eventMessage，忽略记录头、摘要和格式不完整的行。
 * @param line - Simulator 输出的单条 NDJSON 记录。
 */
function messageFromLine(line: string): string | undefined {
  try {
    const { eventMessage } = JSON.parse(line);
    if (typeof eventMessage === 'string' && eventMessage.includes(diagnosticPrefix)) return eventMessage;
  } catch { /* 系统日志的查询说明、摘要等不属于本轮应用事件。 */ }
}

/** 统计系统确实写出的前缀，并将本轮匹配构建的应用事件写入报告。
 * @param lines - 只包含应用专用 subsystem 和固定前缀的系统日志。
 * @param build - 本次已验证安装包的实际应用版本和构建号。
 * @param startedAt - 运行本轮冷启动前记录的实际时间。
 */
export function parseCapturedConnectionDiagnostics(lines: string, build: string, startedAt: number) {
  let markerCount = 0;
  const events: NativeConnectionEvent[] = [];
  for (const line of lines.split('\n')) {
    const message = messageFromLine(line);
    if (!message) continue;
    markerCount++;
    const event = parseConnectionEvent(message, 'ios', build);
    if (event && event.timestamp >= startedAt) events.push(event);
  }
  return { markerCount, events: events.slice(-256) };
}

/** 在点击前记录本次启动时间。使用专桥的默认级别持久日志，避免实时流漏送。
 * @param udid - 当前测试专用的 Simulator UUID。
 */
export function startConnectionDiagnosticCapture(udid: string) {
  const { version, applicationBuildNumber } = readVerifiedBuild();
  const build = `${version}+${applicationBuildNumber}`;
  const startedAt = Date.now();
  return {
    async read() {
      // 以相对分钟查询 Simulator，再按事件原始时间去除额外覆盖的启动前记录。
      const minutes = Math.min(30, Math.ceil((Date.now() - startedAt) / 60_000) + 1);
      const { stdout } = await execute('xcrun', ['simctl', 'spawn', udid, 'log', 'show', '--style', 'ndjson',
        '--last', `${minutes}m`, '--predicate', predicate],
      { encoding: 'utf8', timeout: 8_000, maxBuffer: 1024 * 1024 }).catch(() => {
        throw new Error('未能读取专用 iOS 模拟器的应用统一日志');
      });
      return parseCapturedConnectionDiagnostics(stdout, build, startedAt);
    },
  };
}

/** 在既有英文启动恢复用例核对实际应用日志，并附上本轮脱敏记录。
 * @param locale - 当前原生测试分片的语言。
 * @param info - 本轮启动流程的 Playwright 报告。
 */
export function launchConnectionDiagnosticCapture(locale: string, info: TestInfo) {
  let capture: ReturnType<typeof startConnectionDiagnosticCapture> | undefined;
  let observed = { markerCount: 0, events: [] as NativeConnectionEvent[] };
  return {
    async start(udid: string) {
      if (locale === 'en') capture = startConnectionDiagnosticCapture(udid);
    },
    async verify() {
      if (!capture) return;
      const { read } = capture;
      await expect(async () => {
        observed = await read();
        const timeout = assertNativeProbeFailure(observed.events, 'timeout');
        assertNativeSelection(observed.events, timeout);
      }).toPass({ timeout: 15_000 });
    },
    async close() {
      if (!capture) return;
      observed = await capture.read().catch(() => observed);
      await info.attach('ios-application-connection-diagnostics', {
        body: JSON.stringify(observed), contentType: 'application/json',
      });
    },
  };
}
