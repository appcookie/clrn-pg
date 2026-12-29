import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { assertGroupsPassed } from './ios-ci-groups.mjs';

export function verifyBusinessResult(plan, report, run, attempt) {
  if (!run || !attempt || report.run !== run || report.attempt !== attempt || !isDeepStrictEqual(report.plan, plan)) {
    throw new Error('业务结果来源或计划不一致');
  }
  assertGroupsPassed(plan.groups, report.results);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const plan = JSON.parse(process.env.IOS_BUSINESS_PLAN);
  const report = JSON.parse(readFileSync(resolve('ios/artifacts/business', plan.business, 'results.json'), 'utf8'));
  verifyBusinessResult(plan, report, process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT);
}
