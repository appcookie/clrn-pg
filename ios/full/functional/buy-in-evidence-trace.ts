import type { NativeDevice } from '../native-device';
import type { CapturedResponse } from '../network-observer';

export type Phase = 'guest' | 'sign-in' | 'inbox-tap' | 'inbox-entry-visible'
  | 'pending-open-session' | 'pending-open-rule' | 'pending-open-tap' | 'pending-open-list-visible'
  | 'pending-open-response' | 'pending-open-assert' | 'pending-error'
  | 'pending-retry-failure' | 'pending-recovery' | 'processed-open' | 'processed-recovery'
  | 'processed-refresh' | 'processed-refresh-recovery' | 'pending-retry-held'
  | 'pending-retry-duplicate-tap' | 'pending-retry-release' | 'processed-page-first'
  | 'processed-page-scroll' | 'processed-page-retry' | 'processed-page-appended' | 'cleanup' | 'complete';

type TouchDetails =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'swipe'; x1: number; y1: number; x2: number; y2: number; duration: number };
type MovieTiming = { startedAt: number; fps: number; triggerAt: number; stoppedAt: number };

function publishedFixtureCursor(value: unknown, fixtureCursor?: string): string | null {
  return typeof fixtureCursor === 'string' && value === fixtureCursor ? fixtureCursor : null;
}

/** 仅用固定阶段及从原生驱动和代理观察到的精选字段生成加密旁证。 */
export class BuyInEvidenceTrace {
  phase: Phase = 'inbox-tap';
  private touches: (TouchDetails & { at: number; outcomeAt: number; phase: Phase })[] = [];
  private responses: {
    phase: Phase; actionAt: number; observedAt: number; sequence: number; method: 'GET';
    origin: string; path: string; status: number; mocked: boolean;
    ok: boolean; applicationCount: number | null; hasNextPage: boolean; matchesSignInSession: boolean;
    requestFixtureCursor: string | null; responseFixtureCursor: string | null;
  }[] = [];

  private heldRetryChecks: { at: number; sequence: number; before: number; after: number }[] = [];

  constructor(private readonly device: NativeDevice) {}

  heldRetry(sequence: number, before: number, after: number): void {
    this.heldRetryChecks.push({ at: performance.now(), sequence, before, after });
  }

  async observeTouches(run: () => Promise<void>): Promise<void> {
    const { input } = this.device;
    const originalTap = input.tap;
    const originalSwipe = input.swipe;
    input.tap = ({ x, y }) => this.touch({ kind: 'tap', x, y }, () => originalTap({ x, y }));
    input.swipe = ({ x1, y1, x2, y2, duration = 600 }) =>
      this.touch({ kind: 'swipe', x1, y1, x2, y2, duration }, () => originalSwipe({ x1, y1, x2, y2, duration }));
    try { await run(); }
    finally {
      input.tap = originalTap;
      input.swipe = originalSwipe;
    }
  }

  private async touch(details: TouchDetails, action: () => Promise<void>): Promise<void> {
    const { phase } = this;
    const at = performance.now();
    await action();
    this.touches.push({ ...details, phase, at, outcomeAt: performance.now() });
  }

  response(tab: 'pending' | 'processed', actionAt: number, response: CapturedResponse, sessionKey: string,
    fixtureCursor?: string): void {
    const applications = response.body?.result?.applications;
    const url = new URL(response.url);
    const responseCursor = response.body?.result?.next_page;
    this.responses.push({
      phase: this.phase, actionAt, observedAt: performance.now(), sequence: response.sequence, method: 'GET',
      origin: url.origin, path: `/v10/buy_in/auditor/{userId}/applications/${tab}`,
      status: response.status, mocked: response.mocked, ok: response.body?.ok === true,
      matchesSignInSession: response.session === sessionKey,
      applicationCount: Array.isArray(applications) ? applications.length : null,
      hasNextPage: Boolean(responseCursor),
      requestFixtureCursor: publishedFixtureCursor(url.searchParams.get('next_page'), fixtureCursor),
      responseFixtureCursor: publishedFixtureCursor(responseCursor, fixtureCursor),
    });
  }

  metadata(video: MovieTiming): Buffer {
    return Buffer.from(JSON.stringify({
      screen: this.device.screenSize, clockOrigin: performance.timeOrigin,
      video, touches: this.touches, responses: this.responses, heldRetryChecks: this.heldRetryChecks,
    }, null, 2));
  }
}
