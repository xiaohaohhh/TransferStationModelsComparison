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
  assert.match(html, /<select id="sort"><option value="composite_price">/);
  assert.match(html, /let sortKey='composite_price';/);
});

function recommendations(items, rules) {
  const context = vm.createContext({
    all: items, publicSettings: { ignoreRules: rules },
    compositePrice: item => item.price,
    modelMaker: () => 'Other',
  });
  const nameStart = html.indexOf('    function normalizeModelName(');
  const nameEnd = html.indexOf('    function loadPreferences(', nameStart);
  vm.runInContext(html.slice(nameStart, nameEnd), context);
  vm.runInContext(source, context);
  return vm.runInContext('recommendationData()', context);
}

test('ignores a provider model immediately, without a new price snapshot', () => {
  const item = { provider: 'wanju', model: 'codex-auto-review', price: 1 };
  assert.equal(recommendations([item], [{ provider: 'wanju', series: item.model }]).length, 0);
  assert.equal(recommendations([item], []).length, 1);
});

test('keeps other providers and selects their next available price', () => {
  const items = [
    { provider: 'wanju', model: 'codex-auto-review', price: 1 },
    { provider: 'aicat', model: 'codex-auto-review', price: 2 }
  ];
  const result = recommendations(items, [{ provider: ' WANJU ', series: ' CODEX-AUTO-REVIEW ' }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].x.provider, 'aicat');
});

test('supports provider group ignore rules', () => {
  const item = { provider: 'wanju', model: 'codex-auto-review', group: 'VIP', price: 1 };
  assert.equal(recommendations([item], [{ provider: 'wanju', group: ' vip ' }]).length, 0);
});

test('merges separator variants and chooses the cheapest offer', () => {
  const items = ['codex auto review', 'CODEX_auto_review', 'codex-auto-review']
    .map((model, index) => ({ provider: 'wanju', model, price: 3 - index }));
  const result = recommendations(items, []);
  assert.equal(result.length, 1);
  assert.equal(result[0].value, 1);
  assert.equal(recommendations(items, [{ provider: 'wanju', series: 'codex-auto-review' }]).length, 0);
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
    assert.equal(recommendations(items, [{ provider: 'wanju', series: name }]).length, 0, name);
  }
});

test('keeps GPT variants separate while merging equivalent spellings', () => {
  const models = ['gpt5.6 luna', 'GPT-5.6-LUNA', 'gpt-5.6-terra', 'gpt-5.6-sol',
    'gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-luna', 'gpt-6.1-sol'];
  const items = models.map(model => ({ provider: 'wanju', model, price: 1 }));
  assert.equal(recommendations(items, []).length, 7);
  const result = recommendations(items, [{ provider: 'wanju', series: 'gpt5.6 sol' }]);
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
