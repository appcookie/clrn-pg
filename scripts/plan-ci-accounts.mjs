import { appendFileSync } from 'node:fs';
import { iosAccountMatrix, availableCiAccounts, quarantinedAnimationCases } from './ci-accounts.mjs';
import { guestScreenshotTests } from '../ios/full/guest-screenshot-contract.mjs';
import { launchAnimationCandidate } from '../ios/release.mjs';
import animationInventory from '../ios/full/animation-gate-cases.json' with { type: 'json' };

if (!process.env.GITHUB_OUTPUT) throw new Error('账号调度脚本只能由 GitHub Actions 执行。');
if (process.argv[2] !== 'ios') throw new Error('账号调度模式必须为 ios。');
const group = process.env.CI_IOS_GROUP || 'pr';
if (launchAnimationCandidate() && (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || group !== 'pr'
  || process.env.CI_ANIMATION_CASE !== 'animation-1')) throw new Error('启动动画候选包只用于手动定向 animation-1 录屏。');
// 游客任务不读取账号 Secret，也不执行账号准备。
const accounts = group === 'guest' ? [] : availableCiAccounts(process.env.CLRN_IOS_CI_TEST_ACCOUNTS);
const matrix = iosAccountMatrix(process.env.GITHUB_RUN_ID, group, process.env.CI_IOS_LOCALE || 'all', accounts);
const requestedFunctionalCase = process.env.CI_FUNCTIONAL_CASE || 'all';
if (requestedFunctionalCase !== 'all') {
  const selections = {
    'club-search-results': { filter: 'CLUB-007/1 俱乐部搜索命中固定结果并显示原生卡片$', label: '俱乐部搜索命中结果' },
    'settings-help': { filter: 'SETTINGS-004/1 SETTINGS-004：客服、常见问题与各平台下载帮助浏览$', label: '联系客服与下载帮助' },
    'buy-in-message-retry': { filter: 'MESSAGE-7604 带入通知网络失败与重试$', label: '带入通知网络失败与重试' },
  };
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || group !== 'functional'
    || !Object.hasOwn(selections, requestedFunctionalCase) || matrix.include.length !== 5) {
    throw new Error('定向功能用例仅允许手动运行英文功能组，不能缩减 PR 门禁。');
  }
  const selection = selections[requestedFunctionalCase];
  matrix.include = [{ ...matrix.include[0], shard: requestedFunctionalCase,
    filter: selection.filter, playwrightShard: '', label: `functional / en / ${selection.label}` }];
}
const requestedVisualCase = process.env.CI_VISUAL_CASE || 'all';
if (requestedVisualCase !== 'all') {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('定向视觉页面不能缩减 PR 门禁。');
  if (group === 'wallet-help' && requestedVisualCase === 'contact-us') {
    matrix.include = matrix.include.map(entry => ({ ...entry, shard: 'contact-us',
      filter: 'signed_in_contact_us$', label: `wallet-help / ${entry.locale} / contact-us` }));
  } else if (group === 'guest' && requestedVisualCase === 'auth-refresh') {
    matrix.include = matrix.include.filter(entry => entry.shard === 'pages' || entry.locale === 'en').map(entry => {
      const shard = `auth-refresh-${entry.shard}`;
      const filter = guestScreenshotTests(entry.locale, shard).map(row => row.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      return { ...entry, shard, filter: `(?:${filter})$`, label: `guest / ${entry.locale} / ${shard}` };
    });
  } else throw new Error('定向视觉用例与业务组不匹配。');
}
if (process.env.CI_ANIMATION_CASE) {
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !['pr', 'animations', 'quarantined'].includes(group)) {
    throw new Error('单组录屏仅允许显式手动运行，PR 门禁不能缩减');
  }
  const selected = process.env.CI_ANIMATION_CASE.split(',').map(value => value.trim());
  if (selected.some(value => !/^animation-(?:[1-9]|1\d|2[0-5])$/.test(value)
      && !(group !== 'animations' && /^animation-20\/(?:themes|voice_records|interactions)$/.test(value)))
    || new Set(selected).size !== selected.length) throw new Error('录屏分片清单无效或重复');
  const wanted = new Set(selected);
  const matches = (entry, value) => entry.animation === value
    || (entry.animationPart && `${entry.animation}/${entry.animationPart}` === value);
  if (selected.some(value => !matrix.include.some(entry => matches(entry, value)))) {
    throw new Error('指定动画用例不存在');
  }
  matrix.include = matrix.include.filter(entry => selected.some(value => matches(entry, value)));
}
appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\n`);
if (group === 'pr' && process.env.GITHUB_STEP_SUMMARY) {
  const active = new Set(matrix.include.filter(item => item.animation).map(item => item.animation));
  const guestShards = matrix.include.filter(item => item.group === 'guest' && !item.animation).length;
  const listed = quarantinedAnimationCases.map(item => `- \`${item.id}\`: ${item.reason}`).join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### iOS PR 验证范围\n\n本轮安排 ${active.size} 组录屏和 ${guestShards} 个游客截图分片。`
    + `以下 ${quarantinedAnimationCases.length} 组暂不运行，不能视为通过；清单见 \`ios/full/quarantined/\`。\n\n${listed}\n\n`
    + `原清单共 ${animationInventory.cases.length} 组。动画效果断言由 React Native #7056 后续处理。\n`);
}
