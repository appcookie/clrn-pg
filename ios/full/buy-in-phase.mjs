import { writeFileSync } from 'node:fs';

const phases = new Set([
  'playwright-start', 'proxy-start', 'app-launch', 'hall-wait', 'locale-select', 'fixture-ready',
  'guest', 'sign-in', 'inbox-tap', 'inbox-entry-visible', 'pending-open-session', 'pending-open-rule',
  'pending-open-tap', 'pending-open-list-visible', 'pending-open-response', 'pending-open-assert',
  'pending-error', 'pending-retry-held', 'pending-retry-duplicate-tap', 'pending-retry-release',
  'pending-recovery', 'processed-open', 'processed-recovery', 'processed-refresh',
  'processed-refresh-recovery', 'processed-page-first', 'processed-page-scroll',
  'processed-page-retry', 'processed-page-appended', 'cleanup', 'complete',
]);

/** 仅允许公开固定检查点。任何运行器文件中出现的其他内容都会被丢弃。 */
export function publicBuyInPhase(phase) {
  return phases.has(phase) ? phase : undefined;
}

/** 阶段文件只在原生定向任务中设置。记录固定名称，不采集请求、账号或异常。 */
export function markBuyInPhase(phase, path = process.env.IOS_BUY_IN_PHASE_FILE) {
  const safePhase = publicBuyInPhase(phase);
  if (path && safePhase) writeFileSync(path, safePhase, { mode: 0o600 });
}
