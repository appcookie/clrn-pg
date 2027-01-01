/** 仅保留应用诊断协议中的白名单字段，供公开的原生用例报告使用。 */
export const diagnosticPrefix = 'LAIWAN_CONNECTION_DIAGNOSTIC ';

const eventName = /^(?:probe\.(?:cache|cancel-others|failed|result|start)|nodes\.(?:cache|received)|selection\.(?:cache|complete|failed|filter|start)|http\.(?:start|succeeded|failed|switch|switch-skipped|switch-failed|retry|completed|selecting)|connection\.(?:all-disconnected|connected|disconnected|excluded|failed|prepare|prepare-failed|start|switch-skipped|switched|ready|retry|subscription-start|subscription-ready|subscription-failed|subscription-ended|rpc-start|rpc-succeeded|rpc-failed))$/;
const nodeLabel = /^node-(?:\d+|unknown)$/;
const textFields: Record<string, RegExp> = {
  phase: /^(?:api|table|initial|recover|replacement|subscribe|resubscribe|active|standby|startup|configured)$/,
  outcome: /^(?:success|failure|failed|healthy|unhealthy|cached|cancelled|accepted|rejected|miss)$/,
  errorCategory: /^(?:http|business|rpc|cancelled|network|timeout|parse|no-response|application|unavailable)$/,
  response: /^(?:received|unavailable)$/,
  path: /^\/(?:node\/v1\/status|:unknown)$/,
  operation: /^(?:public-http|table-http|game-rpc|texas-holdem|pin-san-zhang)$/,
  operationId: /^operation-\d+$/,
  selectionId: /^selection-\d+$/,
  connectionId: /^connection-\d+$/,
  subscriptionId: /^subscription-\d+$/,
  node: nodeLabel,
  previousNode: nodeLabel,
};
const numberFields = new Set(['httpStatus', 'businessCode', 'rpcCode', 'code', 'elapsedMs', 'timeoutMs',
  'attempt', 'limit', 'remaining', 'cacheAgeMs']);
const listFields = new Set(['candidates', 'selected', 'excluded']);

type Field = string | number | string[];
type Platform = 'android' | 'ios';
export type NativeConnectionEvent = Record<string, Field> & {
  event: string;
  sessionId: string;
  timestamp: number;
  sequence: number;
  platform: Platform;
  build: string;
};

/** 只接受目标应用版本的结构化基础字段。
 * @param value - 从设备日志解析出的未验证对象。
 * @param platform - 当前设备平台。
 * @param build - 当前设备安装的固定构建。
 */
function isDiagnostic(value: unknown, platform: Platform, build: string): value is NativeConnectionEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as NativeConnectionEvent;
  return typeof event.event === 'string' && eventName.test(event.event)
    && typeof event.sessionId === 'string' && /^session-\d{13}-[a-z0-9]{1,10}$/.test(event.sessionId)
    && Number.isSafeInteger(event.timestamp) && Number.isSafeInteger(event.sequence)
    && event.platform === platform && event.build === build;
}

/** 仅保留稳定枚举、编号、数值和逻辑节点列表。
 * @param name - 应用事件中的字段。
 * @param value - 来自设备日志的原始值。
 */
function safeField(name: string, value: unknown): Field | undefined {
  if (typeof value === 'number' && numberFields.has(name) && Number.isFinite(value)) return value;
  if (!Object.hasOwn(textFields, name)) return;
  if (typeof value === 'string' && textFields[name].test(value)) return value;
  return undefined;
}

/** 将候选、选中和排除列表缩至最多 32 个已脱敏逻辑节点。
 * @param value - 来自设备日志的原始值。
 */
function safeNodes(value: unknown): string[] {
  return Array.isArray(value) ? value.slice(0, 32).filter(node => typeof node === 'string' && nodeLabel.test(node)) : [];
}

/** 解析单行应用日志，丢弃截断、旧构建、其他平台以及不在协议中的事件。
 * @param line - logcat 或 Simulator 的单行日志。
 * @param platform - 当前设备平台。
 * @param build - 由实际安装的固定 Release 校验得出的版本及构建号。
 */
export function parseConnectionEvent(line: string, platform: Platform, build: string): NativeConnectionEvent | undefined {
  const marker = line.indexOf(diagnosticPrefix);
  if (marker < 0 || line.length > 4096) return;
  try {
    const value: unknown = JSON.parse(line.slice(marker + diagnosticPrefix.length));
    if (!isDiagnostic(value, platform, build)) return;
    const { event, sessionId, timestamp, sequence, platform: source, build: version, ...fields } = value;
    const result: NativeConnectionEvent = { event, sessionId, timestamp, sequence, platform: source, build: version };
    for (const [name, raw] of Object.entries(fields)) {
      const safe = listFields.has(name) ? safeNodes(raw) : safeField(name, raw);
      if (safe !== undefined) result[name] = safe;
    }
    return result;
  } catch {
    return undefined;
  }
}

/** 关联同一启动进程及同一选线轮内的探测。
 * @param event - 原生探测事件。
 * @param selection - 对应的选线事件。
 */
function inSelection(event: NativeConnectionEvent, selection: NativeConnectionEvent): boolean {
  return Boolean(selection.selectionId) && event.sessionId === selection.sessionId && event.selectionId === selection.selectionId;
}

/** 验证启动真实选择、探测和完成事件，且成功探测的逻辑节点是选中的节点。
 * @param events - 当前原生设备的脱敏事件。
 * @param after - 需要先发生的同一次启动故障。
 */
export function assertNativeSelection(events: NativeConnectionEvent[], after?: NativeConnectionEvent): void {
  for (const completion of events) {
    if (completion.event !== 'selection.complete' || !Array.isArray(completion.selected)) continue;
    if (after && (completion.sessionId !== after.sessionId || completion.sequence <= after.sequence)) continue;
    const earlier = events.filter(event => inSelection(event, completion) && event.sequence < completion.sequence);
    if (hasSelectedProbe(earlier, completion.selected)) return;
  }
  throw new Error('缺少顺序正确且同轮关联的原生选线开始、健康响应和完成日志');
}

/** 证明探测结果出现于同一轮开始之后且其逻辑节点确实被选中。
 * @param earlier - 完成事件前的同轮记录。
 * @param selected - 选中节点列表。
 */
function hasSelectedProbe(earlier: NativeConnectionEvent[], selected: string[]): boolean {
  const start = earlier.find(event => event.event === 'selection.start');
  return Boolean(start) && earlier.some(event => event.event === 'probe.result'
    && event.sequence > start!.sequence && typeof event.node === 'string' && selected.includes(event.node));
}

/**
 * 要求原生应用把本轮已注入的故障与真实探测关联，并区分状态码和无响应。
 * @param events - 当前设备的脱敏事件。
 * @param expected - 此用例实际注入的故障类型。
 */
export function assertNativeProbeFailure(events: NativeConnectionEvent[], expected: 'http' | 'timeout'): NativeConnectionEvent {
  const failures = events.filter(event => event.event === 'probe.failed' && event.errorCategory === expected);
  const matchingResponse = failures.filter(event => expected === 'http'
    ? event.response === 'received' && event.httpStatus === 503
    : event.response === 'unavailable' && event.httpStatus === undefined);
  const correct = matchingResponse.find(failure => events.some(event => sameProbeStart(event, failure)));
  if (correct) return correct;
  throw new Error(`原生应用日志缺少本轮实际探测故障的关联记录：${expected}`);
}

/**
 * 只从相同会话、同一轮次以及同一逻辑节点匹配故障之前开始的探测。
 * @param event - 本轮事件。
 * @param failure - 选定的探测失败事件。
 */
function sameProbeStart(event: NativeConnectionEvent, failure: NativeConnectionEvent): boolean {
  return event.event === 'probe.start' && inSelection(event, failure)
    && Boolean(event.node) && event.node === failure.node && event.sequence < failure.sequence;
}
