import assert from 'node:assert/strict';
import test from 'node:test';
import { launchAnimationTarget, verifyLaunchAnimationTrace } from './launch-animation-trace.mjs';

const sample = (phase, timestampMs, value) => ({ phase, timestampMs, value });
const start = sample('start', 10, 0);
const middle = sample('progress', 30, 0.4);
const finish = sample('finish', 50, 1);
const trace = (overrides = {}) => ({ version: 1, runs: [{ animationId: 'launch-branding-fade',
  targetId: launchAnimationTarget, property: 'opacity', instanceId: 1, samples: [start, middle, finish], ...overrides }] });

test('接受同一次启动中实际出现过的半透明状态，并只投影诊断字段', () => {
  const result = verifyLaunchAnimationTrace(trace({ unrelated: 'irrelevant', samples: [start, { ...middle, unrelated: 'irrelevant' }, finish] }));
  assert.deepEqual(result, trace().runs[0]);
});

test('拒绝未启用、版本不同、重复启动和错误目标', () => {
  assert.throws(() => verifyLaunchAnimationTrace(null), /格式无效/);
  assert.throws(() => verifyLaunchAnimationTrace({ ...trace(), version: 2 }), /格式无效/);
  assert.throws(() => verifyLaunchAnimationTrace({ version: 1, runs: [] }), /只有一次/);
  assert.throws(() => verifyLaunchAnimationTrace({ version: 1, runs: [...trace().runs, ...trace().runs] }), /只有一次/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ targetId: 'launch-brand-name' })), /目标/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ property: 'width' })), /目标/);
});

test('拒绝无运动、反向运动、倒退时间和未实际完成', () => {
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, sample('progress', 30, 1), finish] })), /半透明/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, middle, sample('progress', 40, 0.1), finish] })), /倒退/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, sample('progress', 8, 0.4), finish] })), /倒退/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, sample('progress', 30, 1.5), finish] })), /透明度无效/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, middle, sample('finish', 50, 0.9)] })), /实际完成/);
  assert.throws(() => verifyLaunchAnimationTrace(trace({ samples: [start, middle, sample('cancel', 50, 1)] })), /实际完成/);
});
