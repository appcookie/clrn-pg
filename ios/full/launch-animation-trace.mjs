// 校验启动品牌实际动画信号，并且只返回公开报告所需的固定字段。
export const launchAnimationTarget = 'launch-branding-motion';
const animationId = 'launch-branding-fade';

export function verifyLaunchAnimationTrace(trace) {
  if (trace?.version !== 1 || !Array.isArray(trace.runs)) throw new Error('启动动画诊断格式无效。');
  const runs = trace.runs.filter(run => run?.animationId === animationId);
  if (runs.length !== 1) throw new Error('本轮必须只有一次实际启动品牌动画。');
  const { targetId, property, instanceId, samples } = runs[0];
  if (targetId !== launchAnimationTarget || property !== 'opacity' || !Number.isSafeInteger(instanceId)
    || instanceId < 1 || !Array.isArray(samples)) {
    throw new Error('启动动画目标、实例或实际进度缺失。');
  }
  const cleanSamples = samples.map(verifySample);
  verifyFadeSequence(cleanSamples);
  return { animationId, targetId, property, instanceId, samples: cleanSamples };
}

function verifySample(sample) {
  const { phase, timestampMs, value } = sample ?? {};
  if (!Number.isFinite(timestampMs) || timestampMs < 0 || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error('启动动画时间或透明度无效。');
  }
  return { phase, timestampMs, value };
}

function verifyFadeSequence(samples) {
  if (samples.length < 3) throw new Error('淡入缺少真实半透明状态。');
  const first = samples[0];
  const last = samples.at(-1);
  if (first.phase !== 'start' || first.value !== 0 || last.phase !== 'finish' || last.value !== 1
    || last.timestampMs <= first.timestampMs) throw new Error('淡入须从透明开始并实际完成于不透明。');
  const progress = samples.slice(1, -1);
  if (!progress.every(sample => sample.phase === 'progress')) throw new Error('淡入中途不得中断或重新开始。');
  if (!progress.some(sample => sample.value > 0 && sample.value < 1)) throw new Error('淡入缺少真实半透明状态。');
  if (samples.slice(1).some((sample, index) => sample.timestampMs < samples[index].timestampMs
    || sample.value < samples[index].value)) throw new Error('淡入时间或透明度发生倒退。');
}
