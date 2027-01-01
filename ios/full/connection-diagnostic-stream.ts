/** 从专用 iOS 模拟器实时读取应用诊断，不复制其他统一日志。 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, type TestInfo } from '@playwright/test';
import { readVerifiedBuild } from '../release.mjs';
import { assertNativeProbeFailure, assertNativeSelection, diagnosticPrefix, parseConnectionEvent, type NativeConnectionEvent } from './connection-diagnostic-log';

/** 在冷启动前订阅应用专用桥的默认级别统一日志，并实时保留安全事件。
 * @param udid - 当前测试专用的 Simulator UUID。
 */
export async function startConnectionDiagnosticStream(udid: string) {
  const { version, applicationBuildNumber } = readVerifiedBuild();
  const build = `${version}+${applicationBuildNumber}`;
  // 统一日志在管道中会缓冲启动消息，PTY 让就绪提示和各行立即到达；/dev/null 不另存原始日志。
  const child = spawn('/usr/bin/script', ['-q', '/dev/null', 'xcrun', 'simctl', 'spawn', udid, 'log', 'stream', '--level', 'default', '--style', 'compact',
    '--predicate', `process == "laiwanreactnative" AND subsystem == "com.laiwan.connection-diagnostics" AND eventMessage CONTAINS "${diagnosticPrefix}"`],
  { stdio: ['ignore', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout });
  const events: NativeConnectionEvent[] = [];
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const ready = new Promise<void>(resolve => {
    lines.on('line', line => {
      if (line.startsWith('Filtering the log data using')) resolve();
      const event = parseConnectionEvent(line, 'ios', build);
      if (event) events.push(event);
      if (events.length > 256) events.shift();
    });
  });
  const unavailable = () => Promise.reject(new Error('未能订阅 iOS 模拟器的应用统一日志'));
  const failed = new Promise<void>((_, reject) => child.once('error', () => reject(new Error('无法启动 iOS 日志订阅'))));
  const stop = async () => {
    lines.close();
    child.kill('SIGTERM');
    await Promise.race([closed, delay(2000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  };
  try {
    await Promise.race([ready, failed, closed.then(unavailable), delay(10_000, undefined, { ref: false }).then(unavailable)]);
    return { events, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * 为既有启动恢复用例采集同轮日志。启动流程在一个语言任务中验证即可。
 * @param locale - 当前原生测试分片的语言。
 * @param info - 本轮启动流程的 Playwright 报告。
 */
export function launchConnectionDiagnosticCapture(locale: string, info: TestInfo) {
  let capture: Awaited<ReturnType<typeof startConnectionDiagnosticStream>> | undefined;
  return {
    async start(udid: string) {
      if (locale === 'en') capture = await startConnectionDiagnosticStream(udid);
    },
    async verify() {
      if (!capture) return;
      const { events } = capture;
      await expect(() => {
        const timeout = assertNativeProbeFailure(events, 'timeout');
        assertNativeSelection(events, timeout);
      }).toPass({ timeout: 10_000 });
    },
    async close() {
      if (!capture) return;
      await capture.stop();
      await info.attach('ios-application-connection-diagnostics', {
        body: JSON.stringify(capture.events), contentType: 'application/json',
      });
    },
  };
}
