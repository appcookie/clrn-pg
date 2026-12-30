// Public artifacts contain only plan identity, gate outcomes and fixed phase names.
import { groupKey } from './ios-ci-plan.mjs';
import { publicBuyInPhase } from '../ios/full/buy-in-phase.mjs';

const groupFields = ['group', 'locale', 'shard', 'filter', 'mode', 'animation',
  'animationPart', 'recordOnly', 'playwrightShard', 'label'];
const elapsedFields = ['prepareMs', 'testMs', 'validateMs', 'cleanupMs', 'archiveMs'];
const phases = new Set(['prepare', 'test', 'validate', 'cleanup', 'archive']);

function publicGroup(group) {
  return Object.fromEntries(groupFields.filter(key => Object.hasOwn(group, key))
    .map(key => [key, group[key]]));
}

export function publicBusinessPlan({ business, label, timeout, groups }) {
  return { business, label, timeout, groups: groups.map(publicGroup) };
}

export function publicBusinessResult({ plan, results, applicationCommit, run, attempt, buyInPhase }) {
  const phase = publicBuyInPhase(buyInPhase);
  return {
    plan: publicBusinessPlan(plan), applicationCommit, run, attempt,
    results: results.map(result => ({
      group: publicGroup(result.group), status: result.status,
      errors: result.errors.filter(error => phases.has(error.phase)).map(({ phase }) => ({ phase })),
      ...(result.group.shard === 'buy-in-message-retry' && phase ? { buyInPhase: phase } : {}),
      ...Object.fromEntries(elapsedFields.filter(key => Number.isFinite(result[key]))
        .map(key => [key, result[key]])),
    })),
  };
}

export function publicFailureSummary(results) {
  return results.filter(result => result.status === 'failed').map(result => {
    const phase = publicBuyInPhase(result.buyInPhase);
    return `- **${groupKey(result.group)}**：${result.errors.map(error => error.phase).join(', ')}`
      + (phase ? ` / MESSAGE-7604 阶段：${phase}` : '');
  }).join('\n');
}
