import type { NativeDevice } from '../native-device';
import type { CapturedResponse } from '../network-observer';

export type Phase = 'guest' | 'sign-in' | 'inbox-tap' | 'inbox-entry-visible'
  | 'pending-open-session' | 'pending-open-rule' | 'pending-open-tap' | 'pending-open-list-visible'
  | 'pending-open-response' | 'pending-open-assert' | 'pending-error'
  | 'pending-retry-failure' | 'pending-recovery' | 'processed-open' | 'processed-recovery'
  | 'processed-refresh' | 'processed-refresh-recovery' | 'cleanup' | 'complete';

type TouchDetails =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'swipe'; x1: number; y1: number; x2: number; y2: number; duration: number };
type MovieTiming = { startedAt: number; fps: number; triggerAt: number; stoppedAt: number };

/** 仅用固定阶段及从原生驱动和代理观察到的精选字段生成加密旁证。 */
export class BuyInEvidenceTrace {
  phase: Phase = 'inbox-tap';
  private touches: (TouchDetails & { at: number; outcomeAt: number; phase: Phase })[] = [];
  private responses: {
    phase: Phase; actionAt: number; observedAt: number; sequence: number; method: 'GET';
    origin: string; path: string; status: number; mocked: boolean;
    ok: boolean; applicationCount: number | null; hasNextPage: boolean; matchesSignInSession: boolean;
  }[] = [];

  constructor(private readonly device: NativeDevice) {}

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

  response(tab: 'pending' | 'processed', actionAt: number, response: CapturedResponse, sessionKey: string): void {
    const applications = response.body?.result?.applications;
    this.responses.push({
      phase: this.phase, actionAt, observedAt: performance.now(), sequence: response.sequence, method: 'GET',
      origin: new URL(response.url).origin, path: `/v10/buy_in/auditor/{userId}/applications/${tab}`,
      status: response.status, mocked: response.mocked, ok: response.body?.ok === true,
      matchesSignInSession: response.session === sessionKey,
      applicationCount: Array.isArray(applications) ? applications.length : null,
      hasNextPage: Boolean(response.body?.result?.next_page),
    });
  }

  metadata(video: MovieTiming): Buffer {
    return Buffer.from(JSON.stringify({
      screen: this.device.screenSize, clockOrigin: performance.timeOrigin,
      video, touches: this.touches, responses: this.responses,
    }, null, 2));
  }
}
