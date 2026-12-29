/** 用原生按键和手势验证带入通知在两类列表中的重试，并核对实际 HTTP 结果。 */
import { writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { nativeTest } from './shared/register';
import type { NativeCase } from './shared/case';

type Phase = 'guest' | 'sign-in' | 'inbox-prefetch' | 'pending-open' | 'pending-error'
  | 'pending-retry-failure' | 'pending-recovery' | 'processed-open' | 'processed-recovery'
  | 'processed-refresh' | 'processed-refresh-recovery' | 'cleanup' | 'complete';

/** 仅记录固定阶段名称，不写入账号、请求详情或错误正文。 */
function markPhase(phase: Phase): void {
  const target = process.env.IOS_BUY_IN_PHASE_FILE;
  if (target) writeFileSync(target, phase, { mode: 0o600 });
}

const retryButton = 'buy-in-load-retry-button';
const fullError = 'buy-in-load-error-full';
const compactError = 'buy-in-load-error-compact';
const emptyText = 'empty-page-text';
const processedApplicant = '带入验收玩家';
// 429 是临时请求失败；BaseApi 会自动重发 5xx，无法单独验证用户手动点击。
const retryableStatus = 429;
const mockFailure = { ok: false, error: 'buy_in_unavailable' };

const processedPage = {
  ok: true,
  result: {
    next_page: null,
    applications: [{
      application_id: 'buy-in-retry-ios-1',
      status: 'approve',
      amount: 100,
      user_id: 'buy-in-retry-ios-player',
      nickname: processedApplicant,
      created_at: '2026-09-01T00:00:00Z',
      auditor_id: 'buy-in-retry-ios-auditor',
      building_name: '带入验收俱乐部',
      room_name: '带入验收牌局',
    }],
  },
};

/** 对本次登录账号和指定列表设一次代理响应，触发真实界面操作后检查请求是否命中。 */
async function mockRequest(
  ui: NativeCase,
  tab: 'pending' | 'processed',
  status: number,
  body: unknown,
  action: () => Promise<void>,
): Promise<void> {
  const session = (await ui.network.sessions()).find(candidate => candidate.userId === ui.requiredSession().userId);
  if (!session) throw new Error('代理未观测到本轮账号的登录会话。');
  await ui.network.respond({
    method: 'GET',
    path: `/v10/buy_in/auditor/${session.userId}/applications/${tab}`,
    status,
    body,
    session: session.key,
  });
  const response = await ui.network.waitForResponse({
    method: 'GET',
    path: new RegExp(`^/v10/buy_in/auditor/[^/]+/applications/${tab}$`),
    session: session.key,
  }, action);
  expect(response).toMatchObject({ status, mocked: true });
  expect(new URL(response.url).searchParams.has('next_page')).toBe(false);
}

/** 从消息入口触发首次失败和再次失败，恢复真实请求后检查列表退出错误状态。 */
async function verifyPendingRetry(ui: NativeCase): Promise<void> {
  // 消息页另有未处理列表预读取，先以合约一致的空列表完成该请求。
  markPhase('inbox-prefetch');
  await mockRequest(ui, 'pending', 200, { ok: true, result: { applications: [], next_page: null } },
    () => ui.tap('message-tab'));
  markPhase('pending-open');
  await mockRequest(ui, 'pending', retryableStatus, mockFailure, () => ui.tap('message-notification-item-buy-in'));
  markPhase('pending-error');
  await ui.visible('game-buy-in-application-list-screen');
  await ui.visible(fullError);
  await ui.absent(emptyText);

  markPhase('pending-retry-failure');
  await mockRequest(ui, 'pending', retryableStatus, mockFailure, () => ui.tap(retryButton));
  await ui.visible(fullError);
  await ui.enabled(retryButton, true);

  markPhase('pending-recovery');
  const recovered = await ui.network.waitForResponse({
    method: 'GET', path: /^\/v10\/buy_in\/auditor\/[^/]+\/applications\/pending$/,
  }, () => ui.tap(retryButton));
  expect(recovered).toMatchObject({ status: 200, mocked: false, body: { ok: true } });
  expect(recovered.body.result.applications).toEqual(expect.any(Array));
  const result = recovered.body.result.applications.length ? 'game-buy-in-application-item' : emptyText;
  await ui.absent(fullError);
  await ui.visible(result);
}

/** 已处理列表先恢复成有数据状态，再验证刷新失败保留原记录并可重试。 */
async function verifyProcessedRefresh(ui: NativeCase): Promise<void> {
  const applicant = { res: 'applicant-nickname-text', text: processedApplicant };
  markPhase('processed-open');
  await mockRequest(ui, 'processed', retryableStatus, mockFailure, () => ui.tap('buy-in-processed-tab'));
  await ui.visible(fullError);
  markPhase('processed-recovery');
  await mockRequest(ui, 'processed', 200, processedPage, () => ui.tap(retryButton));
  await ui.absent(fullError);
  await ui.visible(applicant);

  markPhase('processed-refresh');
  await mockRequest(ui, 'processed', retryableStatus, mockFailure, () => ui.scroll('up'));
  await ui.visible(compactError);
  await ui.visible(applicant);
  markPhase('processed-refresh-recovery');
  await mockRequest(ui, 'processed', 200, processedPage, () => ui.tap(retryButton));
  await ui.absent(compactError);
  await ui.visible(applicant);
}

// 定向使用已含应用改动的构建，不将当前部署的旧构建纳入新增断言。
if (process.env.IOS_FILTER?.includes('MESSAGE-7604')) {
  nativeTest('functional', 'MESSAGE-7604 带入通知网络失败与重试', 'signed-in', async ui => {
    try {
      await verifyPendingRetry(ui);
      await verifyProcessedRefresh(ui);
      markPhase('cleanup');
    } finally {
      await ui.network.clearRules();
    }
    markPhase('complete');
  }, 'https://github.com/kevinanew/laiwan_react_native/issues/7604', markPhase);
}
