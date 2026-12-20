// 从三端共享场景选取 iPhone 流程；明确记录平台无入口的 Web 下载帮助。
import { buildScenarios } from '../../visual/scenarios';
import type { NativeSelector } from './native-device';
export function nativeSelector(selector: string): NativeSelector {
  const match = /^\[data-testid(\^=|\$=|=)"([^"]+)"\](?: input)?$/.exec(selector);
  if (!match) throw new Error(`需要显式适配的选择器：${selector}`);
  const [, operator, value] = match;
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { res: operator === '=' ? value : new RegExp(operator === '^=' ? `^${escaped}` : `${escaped}$`) };
}
// iOS settings has Share/OfficialSite; download-help is Web and self-host Android only.
// Keep the Web source inventory intact; SETTINGS-004 verifies the native entry is absent.
export const iosUnavailableVisualFlows = new Set([
  'signed_in_download_help', 'signed_in_download_help_apple', 'signed_in_download_help_android',
  'signed_in_download_help_h5', 'signed_in_download_help_official',
]);
export function iosScenarios(locale: string, group = 'all') {
  const known = ['all', 'guest', 'account', 'social', 'rooms', 'wallet-help', 'records', 'texas', 'zhajinhua',
    'animation', 'functional', 'functional-creation', 'interaction', 'network'];
  if (!known.includes(group)) throw new Error(`未知 iOS 业务组：${group}`);
  return buildScenarios({ VISUAL_LOCALES: locale, VISUAL_SCOPE: 'full', VISUAL_SUITE: 'app' })
    .filter(scenario => scenario.viewport.label === 'mobile' && scenario.group !== 'game-record'
      && !iosUnavailableVisualFlows.has(scenario.pageLabel))
    .filter(scenario => {
      const selected = !scenario.signIn ? 'guest' : scenario.group === 'account' ? 'account'
        : scenario.group === 'private-room' ? 'rooms' : ['wallet', 'help'].includes(scenario.group) ? 'wallet-help' : 'social';
      return group === 'all' || group === selected;
    });
}
export const androidScenarios = iosScenarios;
