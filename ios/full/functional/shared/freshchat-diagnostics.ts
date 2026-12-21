/** Staging-only diagnostic branch. Only the fixed native category schema is retained in CI artifacts. */
import type { TestInfo } from '@playwright/test';
import type { NativeCase } from './case';

const counters = ['initEntered', 'initReturned', 'initException', 'userEntered', 'userInvoked',
  'userReturned', 'userRejected', 'userException', 'propertiesEntered', 'propertiesReturned',
  'propertiesRejected', 'propertiesException', 'showEntered', 'showReturned', 'showException'] as const;
const sampleNames = ['before', 'immediate', 'after1s', 'after3s', 'after10s'] as const;
const flags = ['windowPresent', 'windowKey', 'scenePresent', 'sceneActive', 'presenterPresent',
  'presenterAttached', 'presenterTransitioning'] as const;
const counts = ['presentedCount', 'freshchatControllerCount'] as const;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid object');
  return value as Record<string, unknown>;
}
function counter(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid counter');
  return value;
}
function sample(value: unknown) {
  if (value === null) return null;
  const source = record(value);
  const result: Record<string, boolean | number> = {};
  for (const key of flags) {
    if (typeof source[key] !== 'boolean') throw new Error('invalid sample flag');
    result[key] = source[key];
  }
  for (const key of counts) result[key] = counter(source[key]);
  return result;
}
export function safeSnapshot(text: string) {
  const source = record(JSON.parse(text));
  if (source.schemaVersion !== 1 || !['ready', 'unavailable', 'pending'].includes(String(source.status))) {
    throw new Error('invalid diagnostic version or status');
  }
  const status = source.status as 'ready' | 'unavailable' | 'pending';
  if (status !== 'ready') return { schemaVersion: 1, status };
  const countSource = record(source.counters);
  const sampleSource = record(source.presentation);
  return { schemaVersion: 1, status,
    counters: Object.fromEntries(counters.map(key => [key, counter(countSource[key])])),
    presentation: Object.fromEntries(sampleNames.map(key => [key, sample(sampleSource[key])])) };
}

export const freshchatDiagnosticsEnabled = () => process.env.IOS_FILTER?.includes('FRESHCHAT-DIRECT$') === true;

export type FreshchatSnapshot = ReturnType<typeof safeSnapshot>;

export async function captureFreshchat(ui: NativeCase, info: Pick<TestInfo, 'attach'>, stage: string) {
  let snapshot: FreshchatSnapshot;
  try {
    snapshot = safeSnapshot(await ui.text('freshchat-diagnostics-text'));
  } catch {
    // Never attach unexpected AX text or an exception with arbitrary native data.
    snapshot = { schemaVersion: 1, status: 'unavailable' };
  }
  await info.attach(`freshchat-${stage}`, { body: JSON.stringify(snapshot), contentType: 'application/json' });
  return snapshot;
}
