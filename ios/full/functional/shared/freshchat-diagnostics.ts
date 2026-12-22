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
const domains = ['mobile-default', 'mobile-au', 'mobile-eu', 'mobile-eun', 'mobile-in', 'mobile-me', 'mobile-us2',
  'missing', 'unavailable', 'other'] as const;
const tokens = ['TOKEN_VALID', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_NOT_SET', 'TOKEN_NOT_PROCESSED', 'unavailable', 'other'] as const;
const statusCategories: Readonly<Record<number, string>> = { 0: 'errSecSuccess', [-50]: 'errSecParam',
  [-25293]: 'errSecAuthFailed', [-25299]: 'errSecDuplicateItem', [-25300]: 'errSecItemNotFound',
  [-25308]: 'errSecInteractionNotAllowed', [-34018]: 'errSecMissingEntitlement' };
const keychainPhases = ['add', 'read', 'delete', 'cleanup'] as const;
const readinessEvents = ['screenEvents', 'channelEvents', 'conversationEvents', 'tokenEvents'] as const;

function nullableBoolean(value: unknown): boolean | null {
  if (value === null || typeof value === 'boolean') return value;
  throw new Error('invalid nullable boolean');
}
function statusCode(value: unknown): number | null {
  if (value === null) return value;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw new Error('invalid status');
  return value;
}
function knownCategory(value: unknown, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new Error('invalid category');
  return value;
}
function keychainProbe(value: unknown) {
  const source = record(value);
  const probe: Record<string, string | number | boolean | null> = { contentMatches: nullableBoolean(source.contentMatches) };
  for (const phase of keychainPhases) {
    const status = statusCode(source[`${phase}Status`]);
    const category = status === null ? 'not-executed' : (statusCategories[status] ?? 'other');
    if (source[`${phase}Category`] !== category) throw new Error('inconsistent status category');
    probe[`${phase}Status`] = status;
    probe[`${phase}Category`] = category;
  }
  return probe;
}
function readiness(value: unknown) {
  if (value === null) return null;
  const source = record(value);
  return { keychain: keychainProbe(source.keychain), domainCategory: knownCategory(source.domainCategory, domains),
    tokenStatus: knownCategory(source.tokenStatus, tokens), userObjectPresent: nullableBoolean(source.userObjectPresent),
    ...Object.fromEntries(readinessEvents.map(key => [key, counter(source[key])])) };
}

export function safeSnapshot(text: string) {
  const source = record(JSON.parse(text));
  if (!(source.schemaVersion === 1 || source.schemaVersion === 2) || !['ready', 'unavailable', 'pending'].includes(String(source.status))) {
    throw new Error('invalid diagnostic version or status');
  }
  const status = source.status as 'ready' | 'unavailable' | 'pending';
  const schemaVersion = source.schemaVersion === 2 ? 2 : 1;
  if (status !== 'ready') return { schemaVersion, status };
  const countSource = record(source.counters);
  const sampleSource = record(source.presentation);
  return { schemaVersion, status,
    ...(schemaVersion === 2 ? { readiness: readiness(source.readiness) } : {}),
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
