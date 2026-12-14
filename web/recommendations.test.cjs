const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const html = fs.readFileSync(__dirname + '/price-viewer.html', 'utf8');
const start = html.indexOf('    function recommendationData()');
const end = html.indexOf('    function renderRecommendations()', start);
const helperStart = html.indexOf('    function matchesRecommendationIgnoreRule(');
const source = html.slice(helperStart < 0 ? start : helperStart, end);

test('defaults the price table to composite price', () => {
  assert.match(html, /<select id="sort"[^>]*><option value="composite_price">/);
  assert.match(html, /let sortKey='composite_price';/);
});

test('offers an all-provider ignore scope and optional publish note', () => {
  assert.match(html, /<option value="\*">全部供应商<\/option>/);
  assert.match(html, /placeholder="配置发布备注（可选）"/);
  assert.match(html, /id="ignoreRuleDialog"[^>]+aria-labelledby="ignoreRuleDialogTitle"/);
  assert.match(html, /id="ignoreRuleModelInput"/);
  assert.match(html, /id="ignoreRuleGroupInput"/);
});

test('keeps the compact comparison surface and management dialog hooks', () => {
  assert.match(html, /PRICE_VIEW_FIELDS=\{model:\['model','billing_mode','provider','provider_count','composite_price'/);
  assert.match(fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8'), /id = 'cloudProviderDialog'/);
  assert.match(fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8'), /id = 'collectionLogsDialog'/);
  assert.match(fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8'), /id = 'logHubDialog'/);
  assert.match(fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8'), /id = 'modelMappingsDialog'/);
});

test('keeps mobile filters, export, and status details reachable without duplicating the price controls', () => {
  assert.match(html, /id="filterDetails"/);
  assert.match(html, /id="filterCount"/);
  assert.equal((html.match(/id="exportCsv"/g) || []).length, 1);
  assert.match(html, /id="exportCsvDesktop"/);
  assert.match(html, /id="exportCsv"[^>]*>导出当前结果/);
  assert.match(html, /provider-chip-meta/);
  assert.match(html, /formatBeijingTime\(p\.fetched_at/);
  assert.match(html, /function markSettingsDirty\(detail\)\{\$\('syncStatus'\).*draftBar/);
});

test('uses compact price headers and consistent timestamps for all provider status chips', () => {
  assert.match(html, /label:'综合 \/ 1M'/);
  assert.match(html, /label:'输入 \/ 1M'/);
  assert.match(html, /label:'输出 \/ 1M'/);
  assert.match(html, /formatBeijingTime\(p\.fetched_at\|\|''\)/);
  assert.match(fs.readFileSync(__dirname + '/cloud-providers.css', 'utf8'), /max-height: min\(88dvh, 760px\)/);
});

function recommendations(items, rules) {
  const context = vm.createContext({
    all: items, publicSettings: { ignoreRules: rules },
    compositePrice: item => item.price,
    modelMaker: () => 'Other',
  });
  const nameStart = html.indexOf('    function normalizeModelName(');
  const nameEnd = html.indexOf('    function loadPreferences(', nameStart);
  const ruleStart = html.indexOf('    function normalizeRuleText(');
  vm.runInContext(html.slice(ruleStart, nameStart), context);
  vm.runInContext(html.slice(nameStart, nameEnd), context);
  vm.runInContext(source, context);
  return vm.runInContext('recommendationData()', context);
}

function ignoreRuleHelpers() {
  const context = vm.createContext({
    publicSettings: { ignoreRules: [] },
    meta: { providers: { alpha: { items: [] }, beta: { items: [] } } },
    esc: value => String(value ?? ''),
    providerEntries: () => [['alpha', { items: [] }], ['beta', { items: [] }]],
    providerGroups: provider => provider === 'alpha' ? ['VIP', 'SVIP'] : [],
    crypto: { randomUUID: () => 'generated-rule-id' },
    renderRecommendations() {},
    markSettingsDirty() {},
    setActionStatus() {},
    recommendationCatalog: [],
    preferences: { hiddenModels: [], group: 'maker' },
    document: { activeElement: null },
    window: { scrollBy() {} },
    elements: new Map()
  });
  const element = () => ({
    value: '', textContent: '', innerHTML: '', open: false,
    dataset: {}, options: [], focused: false,
    focus() { this.focused = true; },
    querySelectorAll() { return []; },
    addEventListener() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    getBoundingClientRect() { return { top: 0 }; },
    scrollTop: 0,
    get scrollHeight() { return 0; }
  });
  for (const id of [
    'ignoreList', 'ignoreRuleDialog', 'ignoreRuleDialogTitle', 'ignoreRuleProvider',
    'ignoreRuleModelTags', 'ignoreRuleGroupTags', 'ignoreRuleModelInput', 'ignoreRuleGroupInput',
    'ignoreRuleError', 'ignoreRuleOverlap',
    'addIgnore', 'closeIgnoreRule', 'cancelIgnoreRule', 'ignoreRuleForm',
    'recommendationSettings', 'modelOptions'
  ]) context.elements.set(id, element());
  context.$ = id => context.elements.get(id);
  const normalizeStart = html.indexOf('    function normalizeRuleText(');
  const normalizeEnd = html.indexOf('    function recommendationData()', normalizeStart);
  vm.runInContext(html.slice(normalizeStart, normalizeEnd), context);
  const helperStart = html.indexOf('    let editingIgnoreRuleId');
  const helperEnd = html.indexOf('    function setActionStatus(', helperStart);
  vm.runInContext(html.slice(helperStart, helperEnd), context);
  const bindingStart = html.indexOf("    function setActionStatus(", helperEnd);
  const bindingEnd = html.indexOf("    function errorDetail(", bindingStart);
  vm.runInContext(html.slice(bindingStart, bindingEnd), context);
  const interactionStart = html.indexOf("    $('addIgnore').onclick", bindingEnd);
  const interactionEnd = html.indexOf("    function setActionStatus(", interactionStart);
  vm.runInContext(html.slice(interactionStart, interactionEnd), context);
  return {
    context,
    element: id => context.elements.get(id),
    run: source => vm.runInContext(source, context)
  };
}

test('matches any value in a series rule without filtering non-matching values', () => {
  const items = [
    { provider: 'alpha', model: 'gpt-5.1', price: 1 },
    { provider: 'alpha', model: 'gpt-5.2', price: 2 },
    { provider: 'alpha', model: 'claude-opus-4.6', price: 3 }
  ];
  const rule = {
    id: 'rule-1', provider: 'alpha', kind: 'series',
    values: ['gpt-5.1', 'claude-opus-4.6']
  };
  const result = recommendations(items, [rule]);
  assert.deepEqual(Array.from(result, item => item.x.model), ['gpt-5.2']);
});

test('keeps values outside a multi-value rule and outside its provider', () => {
  const items = [
    { provider: 'alpha', model: 'gpt-5.1', price: 1 },
    { provider: 'alpha', model: 'gpt-5.3', price: 2 },
    { provider: 'beta', model: 'gpt-5.2', price: 3 }
  ];
  const result = recommendations(
    items,
    [{ id: 'rule-1', provider: 'alpha', kind: 'series', values: ['gpt-5.1', 'gpt-5.2'] }]
  );
  assert.deepEqual(Array.from(result, item => `${item.x.provider}:${item.x.model}`).sort(), [
    'alpha:gpt-5.3', 'beta:gpt-5.2'
  ]);
});

test('parses all supported delimiters and preserves an unfinished trailing value', () => {
  const helpers = ignoreRuleHelpers();
  const input = helpers.element('ignoreRuleModelInput');
  helpers.run('openIgnoreRuleDialog()');
  input.value = ' alpha, beta，gamma;delta；epsilon\r\nzeta, unfinished';
  input.oninput({ target: input });
  assert.deepEqual(
    Array.from(helpers.run('ignoreRuleModels')),
    ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']
  );
  assert.equal(input.value, ' unfinished');
  assert.deepEqual(Array.from(helpers.run('ignoreRuleModels')), [
    'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'
  ]);
  helpers.run("saveIgnoreRule({preventDefault(){}})");
  assert.equal(helpers.element('ignoreRuleError').textContent, '');
  assert.equal(helpers.element('ignoreRuleProvider').value, '*');
  const rule = helpers.run('publicSettings.ignoreRules[0]');
  assert.equal(rule.id, 'generated-rule-id');
  assert.deepEqual(Array.from(rule.models), [
    'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'unfinished'
  ]);
});

test('deduplicates values case-insensitively after trim and preserves the first spelling', () => {
  const helpers = ignoreRuleHelpers();
  assert.deepEqual(
    Array.from(helpers.run("uniqueIgnoreValues([' Alpha ', 'alpha', 'Beta', 'BETA', ' GPT 5.1 ', 'gpt-5.1', 'gpt-51', '  ', 'Gamma'])" )),
    ['Alpha', 'Beta', 'GPT 5.1', 'gpt-51', 'Gamma']
  );
});

test('edit preserves the rule id and cancel leaves stored data unchanged', () => {
  const helpers = ignoreRuleHelpers();
  const original = {
    id: 'stable-id', provider: 'alpha', kind: 'series', values: ['gpt-5.1', 'gpt-5.2']
  };
  helpers.run(`publicSettings.ignoreRules=[${JSON.stringify(original)}]`);
  helpers.run('openIgnoreRuleDialog("stable-id")');
  assert.equal(helpers.element('ignoreRuleDialog').open, true);
  assert.equal(helpers.element('ignoreRuleProvider').focused, true);
   helpers.element('ignoreRuleModelInput').value = 'unfinished';
  helpers.element('cancelIgnoreRule').onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.run('publicSettings.ignoreRules[0]'))), original);

  helpers.run('openIgnoreRuleDialog("stable-id")');
  helpers.run("ignoreRuleModels=['GPT-5.1','Claude']; saveIgnoreRule({preventDefault(){}})");
  const edited = helpers.run('publicSettings.ignoreRules[0]');
  assert.equal(edited.id, 'stable-id');
  assert.deepEqual(Array.from(edited.models), ['GPT-5.1', 'Claude']);
});

test('editing a rule locks its kind and leaves rules of the other kind unchanged', () => {
  const helpers = ignoreRuleHelpers();
  const modelRule = {
    id: 'model-rule', provider: 'alpha', kind: 'series', values: ['gpt-5.1']
  };
  const groupRule = {
    id: 'group-rule', provider: 'alpha', kind: 'group', values: ['VIP']
  };
  helpers.run(`publicSettings.ignoreRules=${JSON.stringify([modelRule, groupRule])}`);
  helpers.run('openIgnoreRuleDialog("model-rule")');
  helpers.run("ignoreRuleModels=['gpt-5.2']; ignoreRuleGroups=['VIP']; saveIgnoreRule({preventDefault(){}})");

  assert.deepEqual(Array.from(helpers.run('publicSettings.ignoreRules[0].models')), ['gpt-5.2']);
  assert.deepEqual(Array.from(helpers.run('publicSettings.ignoreRules[0].groups')), ['VIP']);
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.run('publicSettings.ignoreRules[1]'))),
    groupRule
  );
});

test('deletes rules by stable id and reports the empty rule kind', () => {
  const helpers = ignoreRuleHelpers();
  helpers.run(`publicSettings.ignoreRules=[
    {id:'keep',provider:'alpha',kind:'series',values:['gpt-5.1']},
    {id:'remove',provider:'alpha',kind:'group',values:['VIP']}
  ]`);
  helpers.run("deleteIgnoreRule('remove')");
  assert.deepEqual(Array.from(helpers.run('publicSettings.ignoreRules'), rule => rule.id), ['keep']);

  helpers.run('openIgnoreRuleDialog()');
  helpers.element('ignoreRuleProvider').value = 'alpha';
  helpers.run("ignoreRuleModels=[]; ignoreRuleGroups=[]; saveIgnoreRule({preventDefault(){}})");
  assert.equal(helpers.element('ignoreRuleError').textContent, '至少填写一个模型或分组');
});

test('ignores a provider model immediately, without a new price snapshot', () => {
  const item = { provider: 'wanju', model: 'codex-auto-review', price: 1 };
  assert.equal(recommendations(
    [item],
    [{ id: 'rule-1', provider: 'wanju', kind: 'series', values: [item.model] }]
  ).length, 0);
  assert.equal(recommendations([item], []).length, 1);
});

test('keeps other providers and selects their next available price', () => {
  const items = [
    { provider: 'wanju', model: 'codex-auto-review', price: 1 },
    { provider: 'aicat', model: 'codex-auto-review', price: 2 }
  ];
  const result = recommendations(
    items,
    [{ id: 'rule-1', provider: ' WANJU ', kind: 'series', values: [' CODEX-AUTO-REVIEW '] }]
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].x.provider, 'aicat');
});

test('supports provider group ignore rules', () => {
  const item = { provider: 'wanju', model: 'codex-auto-review', group: 'VIP', price: 1 };
  assert.equal(recommendations(
    [item],
    [{ id: 'rule-1', provider: 'wanju', kind: 'group', values: [' vip '] }]
  ).length, 0);
});

test('matches group labels despite invisible and full-width whitespace', () => {
  const item = { provider: 'tuoyuan', model: 'deepseek-v4', group: 'DeepSeek 烧心wb组', price: 1 };
  const other = { provider: 'tuoyuan', model: 'deepseek-v4-pro', group: 'DeepSeek 烧心wb组备用', price: 2 };
  const result = recommendations(
    [item, other],
    [{
      id: 'rule-1', provider: ' TUOYUAN ', kind: 'group',
      values: ['\u200bＤｅｅｐＳｅｅｋ\u3000\u00a0烧心 wb 组 ']
    }]
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].x.group, 'DeepSeek 烧心wb组备用');
});

test('supports applying an ignore rule to all providers', () => {
  const items = [
    { provider: 'wanju', model: 'codex-auto-review', price: 1 },
    { provider: 'aicat', model: 'codex-auto-review', price: 2 },
    { provider: 'aicat', model: 'claude-fable-5', price: 3 }
  ];
  const result = recommendations(
    items,
    [{ id: 'rule-1', provider: '*', kind: 'series', values: ['codex-auto-review'] }]
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].x.model, 'claude-fable-5');
});

test('recognizes a full-width wildcard provider', () => {
  const items = [
    { provider: 'wanju', model: 'codex-auto-review', price: 1 },
    { provider: 'aicat', model: 'claude-fable-5', price: 2 }
  ];
  const result = recommendations(
    items,
    [{ id: 'rule-1', provider: '＊', kind: 'series', values: ['codex-auto-review'] }]
  );
  assert.deepEqual(Array.from(result, item => item.x.model), ['claude-fable-5']);
});

test('merges separator variants and chooses the cheapest offer', () => {
  const items = ['codex auto review', 'CODEX_auto_review', 'codex-auto-review']
    .map((model, index) => ({ provider: 'wanju', model, price: 3 - index }));
  const result = recommendations(items, []);
  assert.equal(result.length, 1);
  assert.equal(result[0].value, 1);
  assert.equal(recommendations(
    items,
    [{ id: 'rule-1', provider: 'wanju', kind: 'series', values: ['codex-auto-review'] }]
  ).length, 0);
});

test('keeps different numeric versions separate', () => {
  const items = ['gpt-5.1', 'gpt-5.2'].map(model => ({ provider: 'wanju', model, price: 1 }));
  assert.equal(recommendations(items, []).length, 2);
});

test('normalizes arbitrary present and future model names', () => {
  for (const name of ['claude-opus-4.6', 'gemini-3.5', 'future-model-99.2', 'codex-auto-review']) {
    const fullWidth = name.toUpperCase().replace(/[!-~]/g, c =>
      String.fromCharCode(c.charCodeAt(0) + 0xfee0));
    const variants = [name, name.toUpperCase(), name.replaceAll('-', '_'),
      name.replaceAll('-', '  '), name.replaceAll('-', '\u2013'), fullWidth];
    const items = variants.map(model => ({ provider: 'wanju', model, price: 1 }));
    assert.equal(recommendations(items, []).length, 1, name);
    assert.equal(recommendations(
      items,
      [{ id: 'rule-1', provider: 'wanju', kind: 'series', values: [name] }]
    ).length, 0, name);
  }
});

test('keeps GPT variants separate while merging equivalent spellings', () => {
  const models = ['gpt5.6 luna', 'GPT-5.6-LUNA', 'gpt-5.6-terra', 'gpt-5.6-sol',
    'gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-luna', 'gpt-6.1-sol'];
  const items = models.map(model => ({ provider: 'wanju', model, price: 1 }));
  assert.equal(recommendations(items, []).length, 7);
  const result = recommendations(
    items,
    [{ id: 'rule-1', provider: 'wanju', kind: 'series', values: ['gpt5.6 sol'] }]
  );
  assert.equal(result.length, 6);
  assert.ok(result.some(item => item.series === 'gpt-5.6-terra'));
  assert.ok(!result.some(item => item.series === 'gpt-5.6-sol'));
});

test('keeps DeepSeek versions and variants separate', () => {
  const models = ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'deepseek-v4-chat',
    'deepseek-v4-coder', 'deepseek-v4-pro-0813'];
  const items = models.map(model => ({ provider: 'wanju', model, price: 1 }));
  const result = recommendations(items, []);
  assert.equal(result.length, 4);
  assert.deepEqual(Array.from(result, item => item.series).sort(), [
    'deepseek-4-chat', 'deepseek-4-coder', 'deepseek-4-pro', 'deepseek-4-pro-0813'
  ]);
});

test('recognizes DeepSeek behind regional and vendor name prefixes', () => {
  const items = ['cn:deepseek-v4.1', 'deepseek-v4.1', 'openai/gpt-5.1']
    .map(model => ({ provider: 'wanju', model, price: 1 }));
  const result = recommendations(items, []);
  assert.equal(result.length, 2);
  assert.ok(result.some(item => item.maker === 'DeepSeek' && item.series === 'deepseek-4.1'));
  assert.ok(result.some(item => item.maker === 'OpenAI' && item.series === 'gpt-5.1'));
  assert.equal(recommendations([{ provider: 'wanju', model: 'o1:free', price: 1 }], [])[0].maker, 'OpenAI');
});

function priceViewRuntime(items, ignoreRules = []) {
  const start = html.indexOf('    const fmt=');
  const end = html.indexOf('    // PRICE_VIEW_HELPERS_END', start);
  const context = vm.createContext({
    all: items, meta: { generated_at: '2026-11-12T02:00:00Z' },
    publicSettings: { ignoreRules },
    Intl, Map, console,
    $: id => ({
      search: { value: '' }, provider: { value: '' }, billing: { value: '' },
      excludeExpired: { checked: false }
    })[id]
  });
  vm.runInContext(html.slice(start, end), context);
  const nameStart = html.indexOf('    function normalizeModelName(');
  const nameEnd = html.indexOf('    function loadPreferences(', nameStart);
  const ruleStart = html.indexOf('    function normalizeRuleText(');
  vm.runInContext(html.slice(ruleStart, nameEnd), context);
  vm.runInContext(source, context);
  const filteredStart = html.indexOf('    function filteredPriceRows(');
  const filteredEnd = html.indexOf('    function renderPriceTableHeader(', filteredStart);
  vm.runInContext(html.slice(filteredStart, filteredEnd), context);
  vm.runInContext(`
    function compositePrice(item) {
      if (item.billing_mode === 'token' && item.input_price != null && item.output_price != null) {
        return Number(item.input_price) + Number(item.output_price);
      }
      if (['per_request', 'image'].includes(item.billing_mode) && item.per_request_price != null) {
        return Number(item.per_request_price);
      }
      return null;
    }
    function compositeLabel(item) {
      return item.billing_mode === 'token' ? '每 1M 输入 + 1M 输出' :
        item.billing_mode === 'image' ? '每次图片请求' : '每次请求';
    }
  `, context);
  return {
    rows: () => vm.runInContext('filteredPriceRows()', context),
    groups: () => vm.runInContext('modelComparisonData(filteredPriceRows())', context),
    fields: view => vm.runInContext(`fieldsForView(${JSON.stringify(view)})`, context),
    csv: (rows, view) => vm.runInContext('csvTextForRows(rows, view)', Object.assign(context, { rows, view })),
    composite: item => vm.runInContext('compositePrice(item)', Object.assign(context, { item })),
    recommendationGroups: () => vm.runInContext(
      'recommendationData().reduce((groups, item) => ((groups[recommendationGroupKey(item, "provider")] ??= []).push(item), groups), {})',
      context
    )
  };
}

test('groups exact normalized model and billing mode without crossing billing modes', () => {
  const runtime = priceViewRuntime([
    { provider: 'alpha', model: 'GPT-5.2', billing_mode: 'token', input_price: 2, output_price: 8 },
    { provider: 'beta', model: 'gpt_5.2', billing_mode: 'token', input_price: 1, output_price: 7 },
    { provider: 'alpha', model: 'gpt-5.2', billing_mode: 'per_request', per_request_price: 1 },
    { provider: 'alpha', model: 'gpt-5.20', billing_mode: 'token', input_price: 1, output_price: 1 }
  ]);
  const groups = runtime.groups();
  assert.equal(groups.length, 3);
  const tokenGroup = groups.find(group => group.normalizedModel === 'gpt-5.2' && group.billingMode === 'token');
  assert.equal(tokenGroup.offerCount, 2);
  assert.equal(tokenGroup.canonicalModel, 'GPT-5.2');
  assert.equal(tokenGroup.best.provider, 'beta');
  assert.equal(runtime.composite(tokenGroup.best), 8);
  assert.deepEqual(Array.from(tokenGroup.offers, offer => offer.provider), ['beta', 'alpha']);
});

test('price detail views apply provider group ignore rules', () => {
  const runtime = priceViewRuntime([
    {
      provider: 'tuoyuan', model: 'deepseek-v4', group: 'DeepSeek\u3000\u200b烧心wb组',
      billing_mode: 'token', input_price: 1, output_price: 1
    },
    {
      provider: 'tuoyuan', model: 'deepseek-v4', group: 'DeepSeek 烧心科研组',
      billing_mode: 'token', input_price: 2, output_price: 2
    }
  ], [{
    id: 'rule-1', provider: 'tuoyuan', kind: 'group',
    values: ['deepseek 烧心 wb 组']
  }]);

  const rows = runtime.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].group, 'DeepSeek 烧心科研组');
  const groups = runtime.groups();
  assert.equal(groups[0].offerCount, 1);
  assert.equal(groups[0].best.group, 'DeepSeek 烧心科研组');
});

test('price detail views remove grok only from the selected provider', () => {
  const runtime = priceViewRuntime([
    { provider: 'tuoyuan', model: 'grok-4.6', billing_mode: 'token', input_price: 0.25, output_price: 0.5 },
    { provider: 'aicat', model: 'grok-4.6', billing_mode: 'token', input_price: 0.24, output_price: 0.72 },
    { provider: 'ikuncode', model: 'grok-4.6', billing_mode: 'token', input_price: 0.5, output_price: 1.5 }
  ], [{
    id: 'grok-rule', provider: 'tuoyuan', kind: 'series', values: ['grok-4.3', 'grok-4.6']
  }]);

  const rows = runtime.rows();
  assert.deepEqual(Array.from(rows, row => row.provider).sort(), ['aicat', 'ikuncode']);
  const groups = runtime.groups();
  assert.equal(groups.length, 1);
  assert.equal(groups[0].providerCount, 2);
  assert.equal(groups[0].canonicalModel, 'grok-4.6');
});

test('uses the lowest composite offer as the model recommendation', () => {
  const runtime = priceViewRuntime([
    { provider: 'alpha', model: 'claude-opus-4.6', billing_mode: 'token', input_price: 3, output_price: 9 },
    { provider: 'beta', model: 'CLAUDE_OPUS_4.6', billing_mode: 'token', input_price: 2, output_price: 8 },
    { provider: 'gamma', model: 'claude-opus-4.6', billing_mode: 'token', input_price: 8, output_price: 12 },
    { provider: 'image', model: 'claude-opus-4.6', billing_mode: 'image', per_request_price: 0.1 }
  ]);
  const groups = runtime.groups();
  const tokenGroup = groups.find(group => group.billingMode === 'token');
  assert.equal(tokenGroup.best.provider, 'beta');
  assert.equal(tokenGroup.providerCount, 3);
  assert.deepEqual(Array.from(tokenGroup.bestProviders), ['beta']);
  assert.deepEqual(Array.from(tokenGroup.offers, offer => offer.provider), ['beta', 'alpha', 'gamma']);
  assert.equal(groups.find(group => group.billingMode === 'image').best.provider, 'image');
});

test('reports every provider tied for the lowest price', () => {
  const runtime = priceViewRuntime([
    { provider: 'alpha', model: 'gpt-5.2', billing_mode: 'token', input_price: 1, output_price: 2 },
    { provider: 'beta', model: 'gpt-5.2', billing_mode: 'token', input_price: 1, output_price: 2 },
    { provider: 'gamma', model: 'gpt-5.2', billing_mode: 'token', input_price: 2, output_price: 3 }
  ]);
  const group = runtime.groups()[0];
  assert.deepEqual(Array.from(group.bestProviders).sort(), ['alpha', 'beta']);
});

test('excludes model summaries when no comparable price exists', () => {
  const runtime = priceViewRuntime([
    { provider: 'alpha', model: 'incomplete-token', billing_mode: 'token', input_price: null, output_price: 2 },
    { provider: 'beta', model: 'incomplete-token', billing_mode: 'token', input_price: 1, output_price: null },
    { provider: 'gamma', model: 'valid-token', billing_mode: 'token', input_price: 1, output_price: 2 }
  ]);
  const groups = runtime.groups();
  assert.equal(groups.length, 1);
  assert.equal(groups[0].canonicalModel, 'valid-token');
});

test('keeps per-request and image recommendations in separate billing buckets', () => {
  const runtime = priceViewRuntime([
    { provider: 'per-request', model: 'gpt-image', billing_mode: 'per_request', per_request_price: 0.2 },
    { provider: 'image', model: 'gpt-image', billing_mode: 'image', per_request_price: 0.1 }
  ]);
  const groups = runtime.recommendationGroups();
  const values = Object.values(groups).flat();
  assert.equal(values.length, 2);
  assert.deepEqual(values.map(item => item.mode).sort(), ['图片', '按次'].sort());
});

test('derives visible headers and CSV columns from the same field definitions', () => {
  const runtime = priceViewRuntime([]);
  for (const view of ['model', 'all']) {
    const fields = runtime.fields(view);
    const firstLine = runtime.csv([], view).split('\r\n')[0];
    assert.equal(firstLine, '\ufeff' + fields.map(field => field.labels?.[view] || field.label).join(','));
    assert.ok(fields.some(field => field.key === 'composite_price'));
    assert.ok(fields.some(field => field.key === 'collected_at'));
    assert.ok(fields.some(field => field.key === 'status'));
  }
});

test('escapes commas, quotes and line breaks in CSV cells', () => {
  const runtime = priceViewRuntime([]);
  const row = {
    provider: 'alpha, inc', model: 'model "quoted"', channel: 'line one\nline two',
    group: 'VIP', billing_mode: 'token', input_price: 1, output_price: 2,
    effective_rate_multiplier: 1, suspect_expired: false
  };
  const csv = runtime.csv([row], 'all');
  assert.ok(csv.startsWith('\ufeff'));
  assert.match(csv, /"alpha, inc"/);
  assert.match(csv, /"model ""quoted"""/);
  assert.match(csv, /"line one\nline two"/);
  assert.equal((csv.match(/\r\n/g) || []).length, 1);
});

test('neutralizes spreadsheet formulas in exported text cells', () => {
  const runtime = priceViewRuntime([]);
  const row = {
    provider: '=HYPERLINK("https://example.com")', model: '@SUM(1,1)', channel: '+cmd',
    group: '-payload', billing_mode: 'token', input_price: 1, output_price: 2
  };
  const csv = runtime.csv([row], 'all');
  assert.match(csv, /"'=HYPERLINK\(""https:\/\/example.com""\)"/);
  assert.match(csv, /"'@SUM\(1,1\)"/);
  assert.match(csv, /,'\+cmd,/);
  assert.match(csv, /,'-payload,/);
});

test('keeps provider recommendation groups under a valid provider key', () => {
  const runtime = priceViewRuntime([
    { provider: 'alpha', model: 'gpt-5.2', billing_mode: 'token', input_price: 1, output_price: 1 },
    { provider: 'beta', model: 'claude-opus-4.6', billing_mode: 'token', input_price: 2, output_price: 2 }
  ]);
  const groups = runtime.recommendationGroups();
  const providers = Object.keys(groups);
  assert.equal(providers.length, 2);
  assert.ok(providers.includes('alpha'));
  assert.ok(providers.includes('beta'));
  assert.equal(groups.alpha[0].x.provider, 'alpha');
});

test('renders three labelled settings sections with matching ARIA relationships', () => {
  const tabs = [...html.matchAll(/data-settings-tab="([^"]+)"/g)].map(match => match[1]);
  const panels = [...html.matchAll(/data-settings-panel="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(tabs, ['recommendations', 'filters', 'publish']);
  assert.deepEqual(panels, tabs);
  assert.match(html, /id="settingsActionStatus"[^>]*role="status"/);
  assert.match(html, /role="tablist" aria-label="价格明细视图"/);
  assert.match(html, /id="priceResults" role="tabpanel"/);
  assert.match(html, /id="priceViewModel"[^>]*aria-selected="true"[^>]*data-price-view="model"/);
  assert.match(html, /id="exportCsv">导出当前结果<\/button>/);
});
