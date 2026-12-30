/** 用真实原生手势验证带入通知失败、重试及分页，并核对对应 HTTP 请求。 */
import { expect } from '@playwright/test';
import { setTimeout as delay } from 'node:timers/promises';
import type { CapturedResponse, ObservedSession } from '../network-observer';
import { markBuyInPhase } from '../buy-in-phase.mjs';
import { nativeTest } from './shared/register';
import type { NativeCase, Selector } from './shared/case';

type Tab = 'pending' | 'processed';
const retryButton = 'buy-in-load-retry-button';
const fullError = 'buy-in-load-error-full';
const compactError = 'buy-in-load-error-compact';
const emptyText = 'empty-page-text';
const rowId = 'game-buy-in-application-item';
const listId = 'game-buy-in-application-list';
const applicant = { res: 'applicant-nickname-text', text: '带入验收玩家' };
const nextPage = 'buy-in-retry-ios-next';
const duplicateTapObservationMs = 600;
// 429 避免 BaseApi 重发 5xx，将观测到的重试限定为用户操作。
const retryableStatus = 429;
const mockFailure = { ok: false, error: 'buy_in_unavailable' };
const processedItem = {
  application_id: 'buy-in-retry-ios-1',
  status: 'approve',
  amount: 100,
  user_id: 'buy-in-retry-ios-player',
  nickname: applicant.text,
  created_at: '2026-09-01T00:00:00Z',
  auditor_id: 'buy-in-retry-ios-auditor',
  building_name: '带入验收俱乐部',
  room_name: '带入验收牌局',
};
const processedPage = { ok: true, result: { next_page: null, applications: [processedItem] } };

/** 用真实接口结构生成首页和下一页夹具，每条申请有独立的可见昵称和键。 */
function pageFixture(start: number, size: number, cursor: string | null) {
  const applications = Array.from({ length: size }, (_, offset) => {
    const number = start + offset;
    return {
      ...processedItem,
      application_id: `buy-in-retry-ios-page-${number}`,
      user_id: `buy-in-retry-ios-player-${number}`,
      nickname: pageRow(number).text,
    };
  });
  return { ok: true, result: { next_page: cursor, applications } };
}

function pageRow(number: number) {
  return { res: 'applicant-nickname-text', text: `带入分页玩家 ${number}` };
}

function listRequest(session: ObservedSession, tab: Tab) {
  return { method: 'GET', path: `/v10/buy_in/auditor/${session.userId}/applications/${tab}` };
}

/** 只允许本轮已验证的账户路径；令牌刷新后未知的会话仍可匹配该路径。 */
function expectSession(session: ObservedSession, response: CapturedResponse): void {
  if (response.session !== null && response.session !== session.key) {
    throw new Error('带入消息响应属于另一观测会话。');
  }
}

function assertMocked(session: ObservedSession, response: CapturedResponse, status: number, cursor: string | null): void {
  expectSession(session, response);
  expect(response).toMatchObject({ status, mocked: true });
  expect(new URL(response.url).searchParams.get('next_page')).toBe(cursor);
}

/** 注册单次响应，点击真实首屏入口或重试按钮，并核对首页请求。 */
async function mockFirstPage(
  ui: NativeCase,
  session: ObservedSession,
  tab: Tab,
  status: number,
  body: unknown,
  action: () => Promise<void>,
): Promise<void> {
  const request = listRequest(session, tab);
  await ui.network.respond({ ...request, status, body });
  const response = await ui.network.waitForResponse(request, action);
  if (tab === 'pending') markBuyInPhase('pending-open-assert');
  assertMocked(session, response, status, null);
}

/** 在代理仍保留首个请求时再次真实点击，且只允许同一路径进入代理一次。 */
async function retryPendingWhileHeld(ui: NativeCase, session: ObservedSession): Promise<void> {
  const request = listRequest(session, 'pending');
  const after = await ui.network.mark();
  await ui.network.respond({ ...request, status: retryableStatus, body: mockFailure, hold: true });
  const response = await ui.network.waitForResponse({ ...request, after }, async () => {
    markBuyInPhase('pending-retry-held');
    await ui.tap(retryButton);
    await ui.enabled(retryButton, false);
    const initial = await ui.network.heldResponse();
    if (!initial) throw new Error('首次带入消息重试没有保持在途。');
    expect(initial.requestCount).toBe(1);
    markBuyInPhase('pending-retry-duplicate-tap');
    const { x, y, width, height } = (await ui.node(retryButton)).bounds;
    await ui.device.input.tap({ x: x + width / 2, y: y + height / 2 });
    // 首个请求仍在途时，给重复点击可能产生的异步派发留出观察时间。
    await delay(duplicateTapObservationMs);
    expect(await ui.network.heldResponse()).toEqual(initial);
    markBuyInPhase('pending-retry-release');
    await ui.network.releaseHeldResponse(initial.sequence);
  });
  assertMocked(session, response, retryableStatus, null);
  expect(await ui.network.captured({ ...request, after })).toHaveLength(1);
}

/** 从消息入口触发首次失败、等待期间防重复、第二次失败及真实恢复。 */
async function verifyPendingRetry(ui: NativeCase): Promise<ObservedSession> {
  // 消息页后台同步不阻断带入入口，只有打开真实列表时才注入错误。
  markBuyInPhase('inbox-tap');
  await ui.tap('message-tab');
  markBuyInPhase('inbox-entry-visible');
  await ui.visible('message-notification-item-buy-in');
  markBuyInPhase('pending-open-session');
  const verified = ui.requiredSession();
  const session = (await ui.network.sessions()).find(candidate =>
    candidate.userId === verified.userId && candidate.authorization === verified.authorization);
  if (!session) throw new Error('代理未观测到本轮已验证的登录会话。');
  markBuyInPhase('pending-open-rule');
  await mockFirstPage(ui, session, 'pending', retryableStatus, mockFailure, async () => {
    markBuyInPhase('pending-open-tap');
    await ui.tap('message-notification-item-buy-in');
    markBuyInPhase('pending-open-list-visible');
    await ui.visible('game-buy-in-application-list-screen');
    markBuyInPhase('pending-open-response');
  });
  markBuyInPhase('pending-error');
  await ui.visible(fullError);
  await ui.absent(emptyText);

  await retryPendingWhileHeld(ui, session);
  await ui.visible(fullError);
  await ui.enabled(retryButton, true);

  markBuyInPhase('pending-recovery');
  const recovered = await ui.network.waitForResponse(listRequest(session, 'pending'), () => ui.tap(retryButton));
  expectSession(session, recovered);
  expect(recovered).toMatchObject({ status: 200, mocked: false, body: { ok: true } });
  expect(new URL(recovered.url).searchParams.has('next_page')).toBe(false);
  expect(recovered.body.result.applications).toEqual(expect.any(Array));
  await ui.absent(fullError);
  await ui.visible(recovered.body.result.applications.length ? rowId : emptyText);
  return session;
}

/** 从实际首条申请开始下拉，避免内容不足一屏时手势落在数据区之外。 */
async function pullDownFromRow(ui: NativeCase): Promise<void> {
  const { bounds: list } = await ui.node(listId);
  const { bounds: row } = await ui.node(rowId);
  const x = row.x + row.width / 2;
  await ui.device.input.swipe({
    x1: x, y1: row.y + row.height / 4, x2: x, y2: list.y + list.height * 0.85, duration: 600,
  });
}

/** 已处理列表恢复后，下拉刷新失败应继续显示原数据与紧凑重试入口。 */
async function verifyProcessedRefresh(ui: NativeCase, session: ObservedSession): Promise<void> {
  markBuyInPhase('processed-open');
  await mockFirstPage(ui, session, 'processed', retryableStatus, mockFailure, () => ui.tap('buy-in-processed-tab'));
  await ui.visible(fullError);
  markBuyInPhase('processed-recovery');
  await mockFirstPage(ui, session, 'processed', 200, processedPage, () => ui.tap(retryButton));
  await ui.absent(fullError);
  await ui.visible(applicant);

  markBuyInPhase('processed-refresh');
  await mockFirstPage(ui, session, 'processed', retryableStatus, mockFailure, () => pullDownFromRow(ui));
  await ui.visible(compactError);
  await ui.visible(applicant);
  markBuyInPhase('processed-refresh-recovery');
  await mockFirstPage(ui, session, 'processed', 200, processedPage, () => ui.tap(retryButton));
  await ui.absent(compactError);
  await ui.visible(applicant);
}

/** 原生虚拟列表只保留视口附近数据，按真实手势滚动并验证目标重新可见。 */
async function scrollTo(ui: NativeCase, selector: string | Selector, direction: 'up' | 'down'): Promise<void> {
  for (let attempt = 0; attempt < 15 && !(await ui.nodes(selector)).length; attempt++) {
    await ui.scroll(direction);
  }
  await ui.visible(selector);
}

/** 先装载 12 条，下一页失败后保持原数据，重试原游标并追加 3 条。 */
async function verifyPaginationRetry(ui: NativeCase, session: ObservedSession): Promise<void> {
  markBuyInPhase('processed-page-first');
  const request = listRequest(session, 'processed');
  const after = await ui.network.mark();
  const firstPage = pageFixture(1, 12, nextPage);
  await ui.network.respond({ ...request, status: 200, body: firstPage });
  await ui.network.respond({ ...request, status: retryableStatus, body: mockFailure });

  const first = await ui.network.waitForResponse({ ...request, after }, () => pullDownFromRow(ui));
  assertMocked(session, first, 200, null);
  await ui.visible(pageRow(1));

  markBuyInPhase('processed-page-scroll');
  const failed = await ui.network.waitForResponse({ ...request, after: first.sequence },
    () => scrollTo(ui, compactError, 'down'));
  assertMocked(session, failed, retryableStatus, nextPage);
  await scrollTo(ui, pageRow(12), 'down');
  await ui.count(pageRow(12), 1);
  await ui.absent(emptyText);

  markBuyInPhase('processed-page-retry');
  const finalPage = pageFixture(13, 3, null);
  await ui.network.respond({ ...request, status: 200, body: finalPage });
  const recovered = await ui.network.waitForResponse({ ...request, after: failed.sequence }, () => ui.tap(retryButton));
  assertMocked(session, recovered, 200, nextPage);
  markBuyInPhase('processed-page-appended');
  await ui.absent(compactError);
  for (const number of [13, 14, 15]) {
    await scrollTo(ui, pageRow(number), 'down');
    await ui.count(pageRow(number), 1);
  }
  await scrollTo(ui, pageRow(12), 'up');
  await ui.count(pageRow(12), 1);
  await scrollTo(ui, pageRow(1), 'up');
  await ui.count(pageRow(1), 1);
  expect((await ui.network.captured({ ...request, after })).map(event =>
    [event.status, new URL(event.url).searchParams.get('next_page')])).toEqual([
    [200, null], [retryableStatus, nextPage], [200, nextPage],
  ]);
}

// 定向使用包含应用改动的构建，默认视觉矩阵继续使用自己的构建。
if (process.env.IOS_FILTER?.includes('MESSAGE-7604')) {
  nativeTest('functional', 'MESSAGE-7604 带入通知网络失败与重试', 'signed-in', async ui => {
    try {
      const session = await verifyPendingRetry(ui);
      await verifyProcessedRefresh(ui, session);
      await verifyPaginationRetry(ui, session);
      markBuyInPhase('cleanup');
    } finally {
      await ui.network.clearRules();
    }
    markBuyInPhase('complete');
  }, 'https://github.com/kevinanew/laiwan_react_native/issues/7604', markBuyInPhase);
}
