import assert from 'node:assert/strict';
import test from 'node:test';
import { collectPlaywright } from './playwright-collection.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ciAccounts, executionAccounts, allocateCiAccount, iosAccountMatrix, ciAccountCredentials, availableCiAccounts } from './ci-accounts.mjs';

test('iOS预留池与Web/Android公开账号分区不重叠且轮转稳定', () => {
  assert.equal(ciAccounts.length, 70);
  assert.ok(ciAccounts.every(name => /^clrnciios\d{3}$/.test(name)));
  assert.equal(new Set(Array.from({ length: 70 }, (_, index) => allocateCiAccount(String(index)))).size, 70);
  assert.equal(allocateCiAccount('90071992547409931'), executionAccounts[Number(90071992547409931n % 70n)]);
  for (const value of ['', '-1', 'a', undefined]) assert.throws(() => allocateCiAccount(value));
});
test('完整iOS池矩阵分配不同账号，guest不需要账号，功能组固定en', () => {
  const { include } = iosAccountMatrix('123', 'all', 'all', ciAccounts);
  assert.ok(include.length >= 24);
  const signedIn = include.filter(item => item.group !== 'guest');
  assert.equal(new Set(signedIn.map(item => item.account)).size, signedIn.length);
  assert.ok(include.filter(item => item.group === 'guest').every(item => item.account === ''));
  for (const group of ['functional', 'functional-creation', 'interaction', 'network']) {
    const entries = include.filter(item => item.group === group);
    assert.equal(entries.length, group === 'functional' ? 5 : 1);
    assert.ok(entries.every(entry => entry.locale === 'en'));
  }
  assert.equal(iosAccountMatrix('1', 'guest', 'en').include.length, 2);
  assert.throws(() => iosAccountMatrix('1', 'unknown'));
  assert.throws(() => iosAccountMatrix('1', 'all', 'unknown'));
});

test('functional五片账号槽位独立稳定，少量账号只复用已配置池，其余功能组保持原槽位', () => {
  const all = iosAccountMatrix('123', 'all', 'all', ciAccounts).include;
  const functional = iosAccountMatrix('123', 'functional', 'en', ciAccounts).include;
  assert.deepEqual(functional, all.filter(entry => entry.group === 'functional'));
  assert.deepEqual(functional.map(entry => entry.playwrightShard), ['1/5', '2/5', '3/5', '4/5', '5/5']);
  assert.deepEqual(functional.map(entry => entry.account), [35, 39, 40, 41, 42].map(offset => allocateCiAccount('123', offset)));
  assert.ok(functional.every(entry => entry.filter === ''));
  assert.ok(all.filter(entry => entry.group !== 'functional').every(entry => entry.playwrightShard === ''));
  for (const [index, group] of ['functional-creation', 'interaction', 'network'].entries()) {
    assert.equal(all.find(entry => entry.group === group).account, allocateCiAccount('123', 36 + index));
  }
  for (const available of [[ciAccounts[0]], [ciAccounts[2], ciAccounts[5]]]) {
    const entries = iosAccountMatrix('123', 'functional', 'en', available).include;
    assert.equal(entries.length, 5);
    assert.ok(entries.every(entry => available.includes(entry.account)));
    assert.deepEqual(entries, iosAccountMatrix('123', 'all', 'all', available).include.filter(entry => entry.group === 'functional'));
  }
  const workflow = readFileSync(new URL('../.github/workflows/ios-full.yml', import.meta.url), 'utf8');
  assert.match(workflow, /group: ios-account-\$\{\{ matrix\.account \|\|/);
  assert.match(workflow, /queue: max/);
  assert.match(readFileSync(new URL('./ios-ci-native.mjs', import.meta.url), 'utf8'), /group\.playwrightShard/);
  assert.match(readFileSync(new URL('./ios-ci-native.mjs', import.meta.url), 'utf8'), /'--fully-parallel', '--workers', '1'/);
});

test('手动定向功能验证只调度一个用例，PR 事件不能缩减功能组', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const directory = mkdtempSync(join(tmpdir(), 'ios-club-search-plan-'));
  try {
    const output = join(directory, 'matrix');
    const environment = { ...process.env, GITHUB_OUTPUT: output, GITHUB_RUN_ID: '123',
      GITHUB_EVENT_NAME: 'workflow_dispatch', CI_IOS_GROUP: 'functional', CI_IOS_LOCALE: 'en',
      CI_FUNCTIONAL_CASE: 'club-search-results', CI_ANIMATION_CASE: '',
      CLRN_IOS_CI_TEST_ACCOUNTS: JSON.stringify({ accounts: [
        { username: ciAccounts[0], password: 'fake-password', status: 'ready' },
      ] }) };
    const run = overrides => spawnSync(process.execPath, ['scripts/plan-ci-accounts.mjs', 'ios'],
      { cwd: process.cwd(), env: { ...environment, ...overrides }, encoding: 'utf8' });
    assert.equal(run({}).status, 0);
    const matrix = JSON.parse(readFileSync(output, 'utf8').split('\n').find(line => line.startsWith('matrix=')).slice(7));
    assert.equal(matrix.include.length, 1);
    assert.equal(matrix.include[0].group, 'functional');
    assert.equal(matrix.include[0].locale, 'en');
    assert.equal(matrix.include[0].playwrightShard, '');
    assert.match(matrix.include[0].filter, /CLUB-007\/1/);
    assert.notEqual(run({ GITHUB_EVENT_NAME: 'pull_request' }).status, 0);
    assert.equal(run({ CI_FUNCTIONAL_CASE: 'settings-help' }).status, 0);
    const chosen = JSON.parse(readFileSync(output, 'utf8').split('\n').filter(line => line.startsWith('matrix=')).at(-1).slice(7));
    assert.equal(chosen.include.length, 1);
    assert.equal(chosen.include[0].filter, 'SETTINGS-004/1 SETTINGS-004：客服、常见问题与各平台下载帮助浏览$');
    assert.equal(chosen.include[0].playwrightShard, '');
    assert.notEqual(run({ CI_FUNCTIONAL_CASE: 'settings-help', GITHUB_EVENT_NAME: 'pull_request' }).status, 0);
    assert.equal(run({ CI_FUNCTIONAL_CASE: 'buy-in-message-retry' }).status, 0);
    const buyIn = JSON.parse(readFileSync(output, 'utf8').split('\n').filter(line => line.startsWith('matrix=')).at(-1).slice(7));
    assert.equal(buyIn.include.length, 1);
    assert.match(buyIn.include[0].filter, /^MESSAGE-7604 /);
    assert.equal(buyIn.include[0].playwrightShard, '');
    assert.notEqual(run({ CI_FUNCTIONAL_CASE: 'buy-in-message-retry', GITHUB_EVENT_NAME: 'pull_request' }).status, 0);
    const visual = { CI_FUNCTIONAL_CASE: 'all', CI_IOS_GROUP: 'wallet-help', CI_IOS_LOCALE: 'all', CI_VISUAL_CASE: 'contact-us' };
    assert.equal(run(visual).status, 0);
    const chosenVisual = JSON.parse(readFileSync(output, 'utf8').split('\n').filter(line => line.startsWith('matrix=')).at(-1).slice(7));
    assert.deepEqual(chosenVisual.include.map(entry => entry.locale), ['zh-Hans', 'zh-Hant', 'en']);
    assert.ok(chosenVisual.include.every(entry => entry.filter === 'signed_in_contact_us$'));
    assert.notEqual(run({ ...visual, GITHUB_EVENT_NAME: 'pull_request' }).status, 0);
    const auth = { CI_FUNCTIONAL_CASE: 'all', CI_IOS_GROUP: 'guest', CI_IOS_LOCALE: 'all', CI_VISUAL_CASE: 'auth-refresh' };
    assert.equal(run(auth).status, 0);
    const authMatrix = JSON.parse(readFileSync(output, 'utf8').split('\n').filter(line => line.startsWith('matrix=')).at(-1).slice(7));
    assert.equal(authMatrix.include.length, 4);
    assert.ok(authMatrix.include.every(entry => entry.account === '' && entry.shard.startsWith('auth-refresh-')));
    assert.ok(authMatrix.include.every(entry => entry.shard === 'auth-refresh-startup' ? entry.locale === 'en' : entry.filter.includes('login_pick_country_code')));
    assert.notEqual(run({ ...auth, GITHUB_EVENT_NAME: 'pull_request' }).status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('拼三张英文首中尾和牌局两片覆盖真实收集的全部用例，新增中组账号不碰旧槽位', () => {
  const entries = iosAccountMatrix('123', 'zhajinhua', 'en', ciAccounts).include;
  const report = JSON.parse(collectPlaywright(['--config', 'ios/full/playwright.config.ts', '--list', '--reporter=json'],
    { cwd: process.cwd(), env: { ...process.env, IOS_GROUP: 'zhajinhua', IOS_LOCALE: 'en' } }));
  const titles = [];
  const visit = suite => {
    for (const spec of suite.specs || []) {
      assert.equal(spec.tests[0].expectedStatus, 'passed');
      titles.push(spec.title);
    }
    for (const child of suite.suites || []) visit(child);
  };
  report.suites.forEach(visit);
  assert.equal(titles.length, 5);
  for (const title of titles) assert.equal(entries.filter(entry => new RegExp(entry.filter).test(title)).length, 1, title);
  assert.equal(entries.find(entry => entry.shard === 'pregame-middle').account, allocateCiAccount('123', 43));
  assert.deepEqual(entries.filter(entry => entry.shard !== 'pregame-middle').map(entry => entry.account),
    [23, 32, 33, 34].map(offset => allocateCiAccount('123', offset)));
});

test('真实 Playwright 收集的 54 例恰好落入五个均衡分片且无跳过或重复', { timeout: 120_000 }, () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  function collect(shard) {
    const args = ['--config', 'ios/full/playwright.config.ts',
      '--list', '--reporter=json', '--grep', '', '--fully-parallel', '--workers', '1'];
    if (shard) args.push('--shard', shard);
    const report = JSON.parse(collectPlaywright(args, {
      cwd: root, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, IOS_GROUP: 'functional', IOS_LOCALE: 'en' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const titles = [];
    function visit(suite) {
      for (const spec of suite.specs || []) {
        assert.equal(spec.tests.length, 1);
        assert.equal(spec.tests[0].expectedStatus, 'passed', spec.title);
        titles.push(`${spec.file}:${spec.title}`);
      }
      for (const child of suite.suites || []) visit(child);
    }
    for (const suite of report.suites) visit(suite);
    return titles;
  }
  const complete = collect();
  const parts = iosAccountMatrix('123', 'functional', 'en', ciAccounts).include.map(entry => collect(entry.playwrightShard));
  assert.equal(complete.length, 54);
  assert.deepEqual(parts.map(part => part.length).sort((a, b) => a - b), [10, 11, 11, 11, 11]);
  assert.equal(new Set(parts.flat()).size, 54);
  assert.deepEqual(parts.flat().sort(), complete.sort());
});

test('guest每语言18页独立于动画录屏，实际21/20/20项跨两片恰好覆盖一次', { timeout: 180_000 }, async () => {
  const { guestScreenshotTests, screenshotTestKey } = await import('../ios/full/guest-screenshot-contract.mjs');
  const root = fileURLToPath(new URL('../', import.meta.url));
  function collect(locale, filter = '') {
    const report = JSON.parse(collectPlaywright(['--config', 'ios/full/playwright.config.ts',
      '--list', '--reporter=json', '--grep', filter], {
      cwd: root, env: { IOS_GROUP: 'guest', IOS_LOCALE: locale },
    }));
    const specs = [];
    function visit(suite) {
      for (const spec of suite.specs || []) {
        assert.equal(spec.tests.length, 1);
        assert.equal(spec.tests[0].expectedStatus, 'passed', spec.title);
        specs.push(spec);
      }
      for (const child of suite.suites || []) visit(child);
    }
    for (const suite of report.suites) visit(suite);
    return specs;
  }
  for (const [locale, count] of [['en', 25], ['zh-Hans', 20], ['zh-Hant', 20]]) {
    const entries = iosAccountMatrix('123', 'guest', locale).include;
    assert.deepEqual(entries.map(entry => entry.shard).sort(), ['pages', 'startup']);
    assert.ok(entries.every(entry => entry.account === '' && entry.playwrightShard === ''));
    const complete = collect(locale);
    const pages = collect(locale, entries.find(entry => entry.shard === 'pages').filter);
    const startup = collect(locale, entries.find(entry => entry.shard === 'startup').filter);
    for (const [shard, specs] of [['pages', pages], ['startup', startup]]) {
      assert.deepEqual(specs.map(screenshotTestKey).sort(),
        guestScreenshotTests(locale, shard).map(screenshotTestKey).sort(), `${locale}/${shard} 截图验收清单`);
    }
    assert.equal(complete.length, count);
    assert.equal(pages.length, 18);
    assert.ok(pages.every(spec => spec.file === 'tests/parity.spec.ts'));
    assert.equal(startup.length, locale === 'en' ? 3 : 2);
    assert.ok(startup.every(spec => spec.file !== 'tests/parity.spec.ts'));
    const keys = specs => specs.map(spec => `${spec.file}:${spec.title}`);
    const combined = keys([...pages, ...startup]);
    assert.equal(new Set(combined).size, combined.length);
    assert.ok(combined.every(key => keys(complete).includes(key)));
    if (locale === 'en') assert.equal(complete.length - combined.length, 4,
      '四项独立动画或素材检查已移出游客截图门禁');
  }
  const first = iosAccountMatrix('123', 'guest', 'all').include[0];
  assert.equal(first.locale, 'en');
  assert.equal(first.shard, 'startup');
  const workflow = readFileSync(new URL('../.github/workflows/ios-full.yml', import.meta.url), 'utf8');
  assert.match(workflow, /max-parallel: 3/);
  assert.match(workflow, /github\.run_id, matrix\.business, github\.run_attempt/);
});
test('凭据接受任意非空ready独立iOS子池，拒绝原仓库账号或损坏Secret且不泄露正文', () => {
  const accounts = ciAccounts.map(username => ({ username, password: 'fake-password', status: 'ready' }));
  assert.deepEqual(ciAccountCredentials(JSON.stringify({ accounts }), ciAccounts[0]), { username: ciAccounts[0], password: 'fake-password' });
  assert.deepEqual(availableCiAccounts(JSON.stringify({ accounts: [accounts[3], accounts[0]] })), [ciAccounts[0], ciAccounts[3]]);
  assert.deepEqual(ciAccountCredentials(JSON.stringify({ accounts: [accounts[0]] }), ciAccounts[0]), { username: ciAccounts[0], password: 'fake-password' });
  assert.throws(() => ciAccountCredentials(JSON.stringify({ accounts: [accounts[0]] }), ciAccounts[1]));
  for (const pool of [{ accounts: [] }, { accounts: [accounts[0], accounts[0]] }, { accounts: accounts.map((a, i) => i ? a : { ...a, username: 'clrnci261015001' }) },
    { accounts: accounts.map((a, i) => i ? a : { ...a, status: 'reserved' }) }]) {
    assert.throws(() => ciAccountCredentials(JSON.stringify(pool), ciAccounts[0]), error => !error.message.includes('fake-password'));
  }
});

test('凭据注入只允许iOS仓库且必须声明本账号独占锁', async () => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const directory = mkdtempSync(join(tmpdir(), 'ios-ci-account-test-'));
  const output = join(directory, 'environment');
  const selected = ciAccounts[0];
  const env = { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'appcookie/clrn-pg',
    GITHUB_ENV: output, CLRN_CI_ACCOUNT: selected, CLRN_IOS_ACCOUNT_LOCK: selected,
    CLRN_IOS_CI_TEST_ACCOUNTS: JSON.stringify({ accounts: ciAccounts.map(username => ({ username,
      password: 'fake-test-password', status: 'ready' })) }), TESTING_API_TOKEN: 'offline-test-token' };
  const run = override => spawnSync(process.execPath, ['--import', './scripts/account-network-fixture.mjs',
    'scripts/configure-ci-account.mjs'], { env: { ...env, ...override }, encoding: 'utf8' });
  try {
    for (const override of [{ GITHUB_REPOSITORY: 'albitsj/clrn-az' }, { GITHUB_REPOSITORY: 'other/repo' },
      { CLRN_IOS_ACCOUNT_LOCK: '' }, { CLRN_IOS_ACCOUNT_LOCK: ciAccounts[1] }]) {
      writeFileSync(output, '');
      const result = run(override);
      assert.notEqual(result.status, 0);
      assert.equal(readFileSync(output, 'utf8'), '');
      assert.ok(!result.stderr.includes('fake-test-password'));
    }
    writeFileSync(output, '');
    const result = run({});
    assert.equal(result.status, 0, result.stderr);
    assert.ok(readFileSync(output, 'utf8').includes(`VISUAL_USERNAME=${selected}`));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('单账号可覆盖所有非guest矩阵任务，少量账号轮转不引用未配置槽位', () => {
  for (const available of [[ciAccounts[0]], [ciAccounts[2], ciAccounts[5]]]) {
    const { include } = iosAccountMatrix('90071992547409931', 'all', 'all', available);
    assert.ok(include.length >= 39);
    assert.ok(include.every(item => item.group === 'guest' ? item.account === '' : available.includes(item.account)));
  }
  assert.throws(() => iosAccountMatrix('1', 'account', 'en', []), /至少需要一个/);
  assert.equal(iosAccountMatrix('1', 'guest', 'all', []).include.length, 6);
});

test('plan从Secret仅导出公开username，guest无Secret仍可调度', async () => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const directory = mkdtempSync(join(tmpdir(), 'ios-ci-plan-test-'));
  const output = join(directory, 'output');
  const summary = join(directory, 'summary');
  const password = 'fake-plan-password';
  const env = { ...process.env, GITHUB_RUN_ID: '123', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
    CI_IOS_GROUP: 'all', CI_IOS_LOCALE: 'all', CLRN_IOS_CI_TEST_ACCOUNTS: JSON.stringify({ accounts: [
      { username: ciAccounts[0], password, status: 'ready' }] }) };
  const run = override => spawnSync(process.execPath, ['scripts/plan-ci-accounts.mjs', 'ios'],
    { env: { ...env, ...override }, encoding: 'utf8' });
  try {
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const planned = run({});
    assert.equal(planned.status, 0, planned.stderr);
    const content = readFileSync(output, 'utf8');
    assert.ok(![content, planned.stdout, planned.stderr].some(value => value.includes(password)));
    const { include } = JSON.parse(content.slice('matrix='.length));
    assert.ok(include.every(item => !item.account || item.account === ciAccounts[0]));
    writeFileSync(output, '');
    const guest = run({ CI_IOS_GROUP: 'guest', CLRN_IOS_CI_TEST_ACCOUNTS: undefined });
    assert.equal(guest.status, 0, guest.stderr);
    assert.ok(JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include.every(item => item.account === ''));
    writeFileSync(output, '');
    const invalid = run({ CLRN_IOS_CI_TEST_ACCOUNTS: password });
    assert.notEqual(invalid.status, 0);
    assert.equal(readFileSync(output, 'utf8'), '');
    assert.ok(!invalid.stderr.includes(password));
    writeFileSync(output, '');
    const recording = run({ CI_IOS_GROUP: 'pr', CI_ANIMATION_CASE: 'animation-10',
      GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.equal(recording.status, 0, recording.stderr);
    const selected = JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include;
    assert.equal(selected.length, 1);
    assert.equal(selected[0].animation, 'animation-10');
    assert.equal(selected[0].recordOnly, true);
    assert.match(readFileSync(summary, 'utf8'), /animation-9.*animation-12.*animation-14.*animation-20.*animation-21/s);
    writeFileSync(output, '');
    const split = run({ CI_IOS_GROUP: 'quarantined', CI_ANIMATION_CASE: 'animation-20',
      GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.equal(split.status, 0, split.stderr);
    const selectedSplit = JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include;
    assert.deepEqual(selectedSplit.map(item => item.animationPart), ['themes', 'voice_records', 'interactions']);
    assert.equal(new Set(selectedSplit.map(item => item.shard)).size, 3);
    writeFileSync(output, '');
    const opening = run({ CI_IOS_GROUP: 'quarantined', CI_ANIMATION_CASE: 'animation-20/themes',
      GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.equal(opening.status, 0, opening.stderr);
    const selectedOpening = JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include;
    assert.equal(selectedOpening.length, 1);
    assert.equal(selectedOpening[0].animationPart, 'themes');
    writeFileSync(output, '');
    const failures = run({ CI_IOS_GROUP: 'quarantined', CI_ANIMATION_CASE: 'animation-9, animation-12,animation-21',
      GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.equal(failures.status, 0, failures.stderr);
    const selectedFailures = JSON.parse(readFileSync(output, 'utf8').slice('matrix='.length)).include;
    assert.deepEqual(selectedFailures.map(item => item.animation), ['animation-9', 'animation-12', 'animation-21']);
    assert.ok(selectedFailures.every(item => item.recordOnly));
    for (const invalidCase of ['animation-9,animation-9', 'animation-0', 'animation-26',
      'animation-9/opening', 'animation-20/other', 'animation-20/opening']) {
      writeFileSync(output, '');
      const bad = run({ CI_IOS_GROUP: 'quarantined', CI_ANIMATION_CASE: invalidCase,
        GITHUB_EVENT_NAME: 'workflow_dispatch' });
      assert.notEqual(bad.status, 0);
      assert.equal(readFileSync(output, 'utf8'), '');
    }
    writeFileSync(output, '');
    const excluded = run({ CI_IOS_GROUP: 'pr', CI_ANIMATION_CASE: 'animation-9',
      GITHUB_EVENT_NAME: 'workflow_dispatch' });
    assert.notEqual(excluded.status, 0);
    assert.equal(readFileSync(output, 'utf8'), '');
    writeFileSync(output, '');
    const gate = run({ CI_IOS_GROUP: 'pr', CI_ANIMATION_CASE: 'animation-9',
      GITHUB_EVENT_NAME: 'pull_request' });
    assert.notEqual(gate.status, 0);
    assert.equal(readFileSync(output, 'utf8'), '');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
