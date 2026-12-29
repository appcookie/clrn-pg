// 将原生分片的 Playwright 失败浓缩到 Actions 运行摘要。
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const clean = value => String(value || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
const markdown = value => clean(value).replace(/[\\`*_{}\[\]()#+.!|<>]/g, '\\$&');

export function failuresFromReport(report) {
  const failures = [];
  function visit(suites, path = []) {
    for (const suite of suites || []) {
      const location = [...path, suite.title].filter(Boolean);
      for (const spec of suite.specs || []) {
        for (const test of spec.tests || []) {
          if (test.status !== 'unexpected' && !test.results?.some(result => ['failed', 'timedOut', 'interrupted'].includes(result.status))) continue;
          const result = test.results?.find(entry => entry.error || entry.errors?.length);
          const message = clean(String(result?.error?.message || result?.errors?.[0]?.message || test.status).split(/\r?\n/)[0]);
          failures.push({ title: [...location, spec.title].join(' › '), message });
        }
      }
      visit(suite.suites, location);
    }
  }
  visit(report.suites);
  for (const error of report.errors || []) failures.push({ title: 'Playwright 启动或配置', message: clean(String(error.message).split(/\r?\n/)[0]) });
  return failures;
}

export function renderJobFailure({ label, report, runUrl, testStep }) {
  const failures = report ? failuresFromReport(report) : [];
  const lines = [`### 失败分片：${markdown(label)}`, ''];
  if (failures.length) {
    for (const failure of failures.slice(0, 5)) lines.push(`- **${markdown(failure.title)}**：${markdown(failure.message).slice(0, 350)}`);
    if (failures.length > 5) lines.push(`- 另有 ${failures.length - 5} 项失败，详见分组测试日志。`);
  } else {
    lines.push(testStep === 'success' ? '- 原生测试已通过，后续步骤失败；请查看本分片的失败步骤。'
      : '- 没有可用的 Playwright 失败记录；请查看本分片的失败步骤和日志。');
  }
  lines.push('', `[打开本次运行](${runUrl})`, '');
  return lines.join('\n');
}

export function renderGateFailure({ plan, preflight, proxy, native, runUrl }) {
  const lines = ['## iOS 完整回归失败原因', ''];
  for (const [name, status] of [['计划', plan], ['视觉基准预检', preflight], ['代理检查', proxy], ['原生分片', native]]) {
    if (status !== 'success') lines.push(`- ${name}：**${markdown(status || '未执行')}**`);
  }
  if (native !== 'success') {
    lines.push('', '请从运行页打开失败的业务 job，查看分组摘要和测试日志。');
  }
  lines.push('', `[打开本次运行](${runUrl})`, '');
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== 'gate') throw new Error('用法：node ios/full/ci-failure-summary.mjs gate');
  const runUrl = `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const summary = renderGateFailure({ plan: process.env.CI_PLAN, preflight: process.env.CI_PREFLIGHT,
    proxy: process.env.CI_PROXY, native: process.env.CI_NATIVE, runUrl });
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log('::error title=iOS 完整回归失败::打开运行页查看失败步骤和分组摘要');
  console.log(summary);
}
