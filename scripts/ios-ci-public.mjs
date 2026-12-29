// Public artifacts contain only plan identity, gate outcomes and fixed phase names.
import { groupKey } from './ios-ci-plan.mjs';

const groupFields = ['group', 'locale', 'shard', 'filter', 'mode', 'animation',
  'animationPart', 'recordOnly', 'playwrightShard', 'label'];
const elapsedFields = ['prepareMs', 'testMs', 'validateMs', 'cleanupMs', 'archiveMs'];
const phases = new Set(['prepare', 'test', 'validate', 'cleanup', 'archive']);
const buyInPhases = new Set(['guest', 'sign-in', 'inbox-tap', 'inbox-entry-visible',
  'pending-open-session', 'pending-open-rule', 'pending-open-tap', 'pending-open-list-visible',
  'pending-open-response', 'pending-open-assert', 'pending-error',
  'pending-retry-failure', 'pending-recovery', 'processed-open', 'processed-recovery',
  'processed-refresh', 'processed-refresh-recovery',
  'pending-retry-held', 'pending-retry-duplicate-tap', 'pending-retry-release',
  'processed-page-first', 'processed-page-scroll', 'processed-page-retry', 'processed-page-appended',
  'cleanup', 'complete']);

function publicGroup(group) {
  return Object.fromEntries(groupFields.filter(key => Object.hasOwn(group, key))
    .map(key => [key, group[key]]));
}

export function publicBusinessPlan({ business, label, timeout, groups }) {
  return { business, label, timeout, groups: groups.map(publicGroup) };
}

export function publicBusinessResult({ plan, results, applicationCommit, run, attempt, buyInPhase }) {
  return {
    plan: publicBusinessPlan(plan), applicationCommit, run, attempt,
    results: results.map(result => ({
      group: publicGroup(result.group), status: result.status,
      errors: result.errors.filter(error => phases.has(error.phase)).map(({ phase }) => ({ phase })),
      ...(result.group.shard === 'buy-in-message-retry' && buyInPhases.has(buyInPhase) ? { buyInPhase } : {}),
      ...Object.fromEntries(elapsedFields.filter(key => Number.isFinite(result[key]))
        .map(key => [key, result[key]])),
    })),
  };
}

export function publicFailureSummary(results) {
  return results.filter(result => result.status === 'failed').map(result =>
    `- **${groupKey(result.group)}**：${result.errors.map(error => error.phase).join(', ')}`
    + (result.buyInPhase ? ` / MESSAGE-7604 阶段：${result.buyInPhase}` : '')).join('\n');
}
