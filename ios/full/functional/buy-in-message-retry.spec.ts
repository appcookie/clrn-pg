/** 用原生按键和手势验证带入通知在两类列表中的重试，并核对实际 HTTP 结果。 */
import { writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { setTimeout as delay } from 'node:timers/promises';
import { encryptBuyInEvidence } from '../buy-in-evidence.mjs';
import { BuyInEvidenceTrace, type Phase } from './buy-in-evidence-trace';
import { captureXCTestRecording } from '../xctest-video';
import { nativeTest } from './shared/register';
import type { NativeCase, Selector } from './shared/case';
import type { CapturedResponse, ObservedSession } from '../network-observer';

/** 仅记录固定阶段名称，不写入账号、请求详情或错误正文。 */
function markPhase(phase: Phase, evidence?: BuyInEvidenceTrace): void {
  if (evidence) evidence.phase = phase;
  const target = process.env.IOS_BUY_IN_PHASE_FILE;
  if (target) writeFileSync(target, phase, { mode: 0o600 });
}

const retryButton = 'buy-in-load-retry-button';
const fullError = 'buy-in-load-error-full';
const compactError = 'buy-in-load-error-compact';
const emptyText = 'empty-page-text';
const rowId = 'game-buy-in-application-item';
const listId = 'game-buy-in-application-list';
const nextPage = 'buy-in-retry-ios-next';
const duplicateTapObservationMs = 600;
const messageTab = 'message-tab';
const buyInEntry = 'message-notification-item-buy-in';
const buyInListScreen = 'game-buy-in-application-list-screen';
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

/** 用真实接口结构生成首页和下一页夹具，每条申请有独立的可见昵称和键。 */
function pageFixture(start: number, size: number, cursor: string | null) {
  const applications = Array.from({ length: size }, (_, offset) => {
    const number = start + offset;
    return {
      ...processedPage.result.applications[0],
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

/** 规则按已登录用户的精确列表路径限定。令牌刷新后代理仍能观测该路径。 */
function applicationPath(session: ObservedSession, tab: 'pending' | 'processed'): string {
  return `/v10/buy_in/auditor/${session.userId}/applications/${tab}`;
}

/** 缺失会话可由令牌刷新造成，已知属于另一会话的响应仍应拒绝。 */
function assertSession(session: ObservedSession, observed: string | null): void {
  if (observed !== null && observed !== session.key) throw new Error('带入消息响应属于另一观测会话。');
}

/** 对已登录用户的列表设一次代理响应，触发真实操作后核对 HTTP 和页面。 */
async function mockRequest(
  ui: NativeCase,
  session: ObservedSession,
  tab: 'pending' | 'processed',
  status: number,
  body: unknown,
  action: () => Promise<void>,
  evidence?: BuyInEvidenceTrace,
  diagnoseOpen = false,
): Promise<void> {
  const path = applicationPath(session, tab);
  if (diagnoseOpen) markPhase('pending-open-rule', evidence);
  await ui.network.respond({ method: 'GET', path, status, body });
  let actionAt = 0;
  const response = await ui.network.waitForResponse({ method: 'GET', path }, async () => {
    if (diagnoseOpen) markPhase('pending-open-tap', evidence);
    actionAt = performance.now();
    await action();
    if (diagnoseOpen) markPhase('pending-open-response', evidence);
  });
  if (diagnoseOpen) markPhase('pending-open-assert', evidence);
  assertSession(session, response.session);
  expect(response).toMatchObject({ status, mocked: true });
  expect(new URL(response.url).searchParams.has('next_page')).toBe(false);
  evidence?.response(tab, actionAt, response, session.key);
}

function assertMocked(session: ObservedSession, response: CapturedResponse, status: number, cursor: string | null): void {
  assertSession(session, response.session);
  expect(response).toMatchObject({ status, mocked: true });
  expect(new URL(response.url).searchParams.get('next_page')).toBe(cursor);
}

/** 保持首个真实重试请求在途，再次操作按钮并确认没有第二个请求。 */
async function retryPendingWhileHeld(ui: NativeCase, session: ObservedSession, evidence?: BuyInEvidenceTrace): Promise<void> {
  const request = { method: 'GET', path: applicationPath(session, 'pending') };
  const after = await ui.network.mark();
  await ui.network.respond({ ...request, status: retryableStatus, body: mockFailure, hold: true });
  let actionAt = 0;
  const response = await ui.network.waitForResponse({ ...request, after }, async () => {
    markPhase('pending-retry-held', evidence);
    actionAt = performance.now();
    await ui.tap(retryButton);
    await ui.enabled(retryButton, false);
    const initial = await ui.network.heldResponse();
    if (!initial) throw new Error('首次带入消息重试没有保持在途。');
    expect(initial.requestCount).toBe(1);

    markPhase('pending-retry-duplicate-tap', evidence);
    const { x, y, width, height } = (await ui.node(retryButton)).bounds;
    await ui.device.input.tap({ x: x + width / 2, y: y + height / 2 });
    // 首个请求仍在途时，给重复点击可能产生的异步派发留出观察时间。
    await delay(duplicateTapObservationMs);
    const repeated = await ui.network.heldResponse();
    expect(repeated).toEqual(initial);
    evidence?.heldRetry(initial.sequence, initial.requestCount, repeated?.requestCount ?? 0);

    markPhase('pending-retry-release', evidence);
    await ui.network.releaseHeldResponse(initial.sequence);
  });
  assertMocked(session, response, retryableStatus, null);
  expect(await ui.network.captured({ ...request, after })).toHaveLength(1);
  evidence?.response('pending', actionAt, response, session.key);
}

/** 从消息入口触发首次失败和再次失败，恢复真实请求后检查列表退出错误状态。 */
async function verifyPendingRetry(ui: NativeCase, evidence?: BuyInEvidenceTrace): Promise<ObservedSession> {
  // 消息页后台同步即使失败也不拦截入口；只在实际进入申请列表时设置规则。
  markPhase('inbox-tap', evidence);
  await ui.tap(messageTab);
  markPhase('inbox-entry-visible', evidence);
  await ui.visible(buyInEntry);
  markPhase('pending-open-session', evidence);
  const verified = ui.requiredSession();
  const session = (await ui.network.sessions()).find(candidate =>
    candidate.userId === verified.userId && candidate.authorization === verified.authorization);
  if (!session) throw new Error('代理未观测到本轮已验证的登录会话。');
  await mockRequest(ui, session, 'pending', retryableStatus, mockFailure, async () => {
    await ui.tap(buyInEntry);
    markPhase('pending-open-list-visible', evidence);
    await ui.visible(buyInListScreen);
  }, evidence, true);
  markPhase('pending-error', evidence);
  await ui.visible(fullError);
  await ui.absent(emptyText);

  markPhase('pending-retry-failure', evidence);
  await retryPendingWhileHeld(ui, session, evidence);
  await ui.visible(fullError);
  await ui.enabled(retryButton, true);

  markPhase('pending-recovery', evidence);
  let actionAt = 0;
  const recovered = await ui.network.waitForResponse({
    method: 'GET', path: applicationPath(session, 'pending'),
  }, () => {
    actionAt = performance.now();
    return ui.tap(retryButton);
  });
  assertSession(session, recovered.session);
  expect(recovered).toMatchObject({ status: 200, mocked: false, body: { ok: true } });
  expect(new URL(recovered.url).searchParams.has('next_page')).toBe(false);
  expect(recovered.body.result.applications).toEqual(expect.any(Array));
  evidence?.response('pending', actionAt, recovered, session.key);
  const result = recovered.body.result.applications.length ? 'game-buy-in-application-item' : emptyText;
  await ui.absent(fullError);
  await ui.visible(result);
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

/** 已处理列表先恢复成有数据状态，再验证刷新失败保留原记录并可重试。 */
async function verifyProcessedRefresh(ui: NativeCase, session: ObservedSession, evidence?: BuyInEvidenceTrace): Promise<void> {
  const applicant = { res: 'applicant-nickname-text', text: processedApplicant };
  markPhase('processed-open', evidence);
  await mockRequest(ui, session, 'processed', retryableStatus, mockFailure, () => ui.tap('buy-in-processed-tab'), evidence);
  await ui.visible(fullError);
  markPhase('processed-recovery', evidence);
  await mockRequest(ui, session, 'processed', 200, processedPage, () => ui.tap(retryButton), evidence);
  await ui.absent(fullError);
  await ui.visible(applicant);

  markPhase('processed-refresh', evidence);
  await mockRequest(ui, session, 'processed', retryableStatus, mockFailure, () => pullDownFromRow(ui), evidence);
  await ui.visible(compactError);
  await ui.visible(applicant);
  markPhase('processed-refresh-recovery', evidence);
  await mockRequest(ui, session, 'processed', 200, processedPage, () => ui.tap(retryButton), evidence);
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

async function verifyPaginationRetry(ui: NativeCase, session: ObservedSession, evidence?: BuyInEvidenceTrace): Promise<void> {
  const request = { method: 'GET', path: applicationPath(session, 'processed') };
  const after = await ui.network.mark();
  const firstPage = pageFixture(1, 12, nextPage);
  await ui.network.respond({ ...request, status: 200, body: firstPage });
  await ui.network.respond({ ...request, status: retryableStatus, body: mockFailure });

  markPhase('processed-page-first', evidence);
  let actionAt = performance.now();
  const first = await ui.network.waitForResponse({ ...request, after }, () => {
    actionAt = performance.now();
    return pullDownFromRow(ui);
  });
  assertMocked(session, first, 200, null);
  evidence?.response('processed', actionAt, first, session.key, nextPage);
  await ui.visible(pageRow(1));

  markPhase('processed-page-scroll', evidence);
  const failed = await ui.network.waitForResponse({ ...request, after: first.sequence }, () => {
    actionAt = performance.now();
    return scrollTo(ui, compactError, 'down');
  });
  assertMocked(session, failed, retryableStatus, nextPage);
  evidence?.response('processed', actionAt, failed, session.key, nextPage);
  await scrollTo(ui, pageRow(12), 'down');
  await ui.count(pageRow(12), 1);
  await ui.absent(emptyText);

  markPhase('processed-page-retry', evidence);
  const finalPage = pageFixture(13, 3, null);
  await ui.network.respond({ ...request, status: 200, body: finalPage });
  const recovered = await ui.network.waitForResponse({ ...request, after: failed.sequence }, () => {
    actionAt = performance.now();
    return ui.tap(retryButton);
  });
  assertMocked(session, recovered, 200, nextPage);
  evidence?.response('processed', actionAt, recovered, session.key, nextPage);

  markPhase('processed-page-appended', evidence);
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

/** 完整验证业务行为，并确保失败时也及时释放代理规则。 */
async function verifyBuyInRetry(ui: NativeCase, evidence?: BuyInEvidenceTrace): Promise<void> {
  try {
    const session = await verifyPendingRetry(ui, evidence);
    await verifyProcessedRefresh(ui, session, evidence);
    await verifyPaginationRetry(ui, session, evidence);
    markPhase('cleanup', evidence);
  } finally {
    await ui.network.clearRules();
  }
  markPhase('complete', evidence);
}

/** nativeTest 已完成真实登录才进入本函数；凭据输入阶段没有录屏。 */
async function verifyBuyInWithOptionalRecording(ui: NativeCase): Promise<void> {
  if (!process.env.IOS_BUY_IN_ENCRYPTED_RECORDING) return verifyBuyInRetry(ui);
  const evidence = new BuyInEvidenceTrace(ui.device);
  let businessPassed = false;
  await captureXCTestRecording(ui.device, async () => {
    await evidence.observeTouches(() => verifyBuyInRetry(ui, evidence));
    businessPassed = true;
  }, 5000, async ({ bytes, start, end, triggerAt, stoppedAt }) => {
    if (businessPassed) {
      const metadata = evidence.metadata({ startedAt: start.startedAt, fps: end.fps, triggerAt, stoppedAt });
      encryptBuyInEvidence(bytes, metadata, process.env);
    }
  }, 30);
}

// 定向使用已含应用改动的构建，不将当前部署的旧构建纳入新增断言。
if (process.env.IOS_FILTER?.includes('MESSAGE-7604')) {
  nativeTest('functional', 'MESSAGE-7604 带入通知网络失败与重试', 'signed-in',
    verifyBuyInWithOptionalRecording, 'https://github.com/kevinanew/laiwan_react_native/issues/7604', markPhase);
}
