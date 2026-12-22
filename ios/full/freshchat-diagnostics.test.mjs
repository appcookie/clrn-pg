import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeSnapshot } from './functional/shared/freshchat-diagnostics.ts';

const counterNames = ['initEntered', 'initReturned', 'initException', 'userEntered', 'userInvoked',
  'userReturned', 'userRejected', 'userException', 'propertiesEntered', 'propertiesReturned',
  'propertiesRejected', 'propertiesException', 'showEntered', 'showReturned', 'showException'];
const sample = { windowPresent: true, windowKey: true, scenePresent: true, sceneActive: true,
  presenterPresent: true, presenterAttached: true, presenterTransitioning: false,
  presentedCount: 1, freshchatControllerCount: 1 };
const snapshot = { schemaVersion: 1, status: 'ready', counters: Object.fromEntries(counterNames.map(name => [name, 0])),
  presentation: { before: sample, immediate: null, after1s: null, after3s: null, after10s: null } };

test('only the fixed diagnostic schema survives unexpected AX fields', () => {
  const value = structuredClone(snapshot);
  value.unknown = 'arbitrary data';
  value.counters.unknown = 'arbitrary data';
  value.presentation.before.unknown = 'arbitrary data';
  assert.deepEqual(safeSnapshot(JSON.stringify(value)), snapshot);
});

test('unexpected values and versions are rejected; disabled status retains no extra data', () => {
  assert.throws(() => safeSnapshot('unstructured AX text'));
  assert.throws(() => safeSnapshot(JSON.stringify({ ...snapshot, schemaVersion: 3 })));
  assert.throws(() => safeSnapshot(JSON.stringify({ ...snapshot, counters: { ...snapshot.counters, showEntered: 'arbitrary data' } })));
  assert.deepEqual(safeSnapshot(JSON.stringify({ schemaVersion: 1, status: 'unavailable', arbitrary: 'data' })),
    { schemaVersion: 1, status: 'unavailable' });
});

const readiness = { keychain: { addStatus: 0, addCategory: 'errSecSuccess', readStatus: -25300,
  readCategory: 'errSecItemNotFound', contentMatches: false, deleteStatus: null, deleteCategory: 'not-executed',
  cleanupStatus: -34018, cleanupCategory: 'errSecMissingEntitlement' }, domainCategory: 'mobile-us2',
  tokenStatus: 'TOKEN_NOT_SET', userObjectPresent: null, screenEvents: 0, channelEvents: 1, conversationEvents: 0, tokenEvents: 2 };

test('schema2 retains only fixed readiness observations and rejects misleading statuses', () => {
  const value = { ...snapshot, schemaVersion: 2, readiness };
  const supplied = structuredClone(value);
  supplied.readiness.unknown = 'arbitrary data';
  supplied.readiness.keychain.unknown = 'arbitrary data';
  assert.deepEqual(safeSnapshot(JSON.stringify(supplied)), value);
  assert.throws(() => safeSnapshot(JSON.stringify({ ...value, readiness: { ...readiness, tokenStatus: 'arbitrary data' } })));
  assert.throws(() => safeSnapshot(JSON.stringify({ ...value, readiness: { ...readiness, keychain: { ...readiness.keychain, addCategory: 'other' } } })));
  assert.deepEqual(safeSnapshot(JSON.stringify({ ...value, readiness: null })), { ...value, readiness: null });
});
