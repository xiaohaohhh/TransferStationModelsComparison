const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8');
const functionSource = source.slice(source.indexOf('let advancedDraft'), source.indexOf('async function formAction('));

test('mapping dialog adds, publishes, reopens and edits a pair in place', async () => {
  const nodes = {};
  const $ = id => nodes[id] ??= { value: '', focus() {} };
  $('modelMappingEntry').reset = () => {
    $('modelMappingPattern').value = $('modelMappingOfficial').value = '';
  };
  let persisted = { version: 38, ignoreRules: [], model_mappings: [] };
  let writes = 0;
  const context = vm.createContext({
    $, escText: String,
    modelMappingsDialog: { showModal() {}, addEventListener() {} },
    cloudRequest: async (path, method, payload) => {
      assert.equal(path, '/api/settings');
      if (!method) return structuredClone(persisted);
      assert.equal(method, 'PUT');
      assert.equal(payload.expectedVersion, persisted.version);
      persisted = { ...structuredClone(payload), version: persisted.version + 1 };
      writes++;
      return { version: persisted.version };
    }
  });
  vm.runInContext(source.slice(source.indexOf('let mappingSettings'), source.indexOf("$('loadProviderCredentials').onclick")), context);
  const submit = () => $('modelMappingEntry').onsubmit({ preventDefault() {} });
  const save = () => $('saveModelMappings').onclick();
  await $('editGlobalModelMappings').onclick();
  $('modelMappingPattern').value = 'vendor-*';
  $('modelMappingOfficial').value = 'official';
  await save();
  assert.equal(writes, 0);
  submit();
  await save();
  assert.deepEqual(persisted.model_mappings, [{ pattern: 'vendor-*', official_name: 'official' }]);
  $('modelMappingPattern').value = 'vendor-*';
  $('modelMappingOfficial').value = 'duplicate';
  submit();
  assert.match($('modelMappingsStatus').textContent, /已存在/);
  assert.equal(writes, 1);
  await $('editGlobalModelMappings').onclick();
  $('modelMappingsRows').onclick({ target: { closest: () => ({ dataset: { mappingEdit: '0' } }) } });
  assert.equal($('modelMappingPattern').value, 'vendor-*');
  assert.equal($('modelMappingOfficial').value, 'official');
  $('modelMappingOfficial').value = 'official-v2';
  submit();
  await save();
  assert.deepEqual(persisted.model_mappings, [{ pattern: 'vendor-*', official_name: 'official-v2' }]);
  assert.match($('modelMappingsRows').innerHTML, /official-v2/);
});
function formFor(type, mode = 'password') {
  const elements = Object.fromEntries(['type', 'email', 'username', 'token', 'password'].map(name => [name, { value: name === 'type' ? type : '', disabled: false }]));
  elements.auth_mode = { value: 'auto' };
  const labels = [];
  const nodes = { providerEmailLabel: {}, providerUsernameLabel: {}, providerTokenLabel: {}, providerAdvancedFields: { innerHTML: '' } };
  elements.available_path = { value: '' }; elements.directory_mode = { value: 'auto' };
  elements.model_plaza_path = { value: '/api/v1/model-plaza' };
  elements.group_catalog_path = { value: '/api/v1/groups/available' }; elements.hidden_groups = { value: '' };
  elements.origin = { value: '' }; elements.headers = { value: '' }; elements.allow_image = { checked: false };
  elements.id = { value: 'example' }; elements.name = { value: 'Example' }; elements.base_url = { value: 'https://example.com' };
  elements.interval_minutes = { value: '360' }; elements.headers_newapi = { value: '' };
  elements.clear_credentials = { checked: false };
  const context = vm.createContext({
    editedRevision: 0,
    field: name => elements[name], $: id => nodes[id],
    form: { querySelectorAll: () => [] },
    FormData: class { constructor() { return undefined; } },
    escAttr: value => String(value ?? ''),
    escText: value => String(value ?? '')
  });
  vm.runInContext(functionSource + '\nsyncType();', context);
  return { elements, labels, nodes, context, advanced: () => nodes.providerAdvancedFields.innerHTML };
}

test('Sub2API keeps all credential inputs available and labels JWT', () => {
  const { elements, nodes, advanced } = formFor('sub2api');
  assert.equal(nodes.providerUsernameLabel.hidden, true);
  assert.equal(elements.username.disabled, true);
  assert.match(advanced(), /Sub2API 采集/);
  assert.doesNotMatch(advanced(), /New API 采集|name="user_id"/);
  assert.equal(elements.password.disabled, false);
  assert.equal(elements.token.disabled, false);
  assert.equal(elements.password.disabled, false);
  assert.match(nodes.providerTokenLabel.textContent, /JWT/);
  assert.match(advanced(), /name="directory_mode"/);
  assert.match(advanced(), /value="auto" selected/);
  assert.match(advanced(), /name="model_plaza_path" value="\/api\/v1\/model-plaza"/);
  assert.match(advanced(), /name="group_catalog_path" value="\/api\/v1\/groups\/available"/);
  assert.match(advanced(), /目标分组\|倍率\|模型来源分组/);
});

test('New API keeps all credential inputs available and labels PAT', () => {
  const { elements, nodes, context, advanced } = formFor('newapi', 'pat');
  assert.match(advanced(), /New API 采集/);
  assert.doesNotMatch(advanced(), /Sub2API 采集|name="available_path"|name="origin"|name="allow_image"/);
  assert.equal(elements.email.disabled, true);
  assert.equal(elements.username.disabled, false);
  assert.equal(elements.password.disabled, false);
  assert.equal(elements.token.disabled, false);
  assert.match(nodes.providerTokenLabel.textContent, /PAT/);
  elements.type.value = 'sub2api';
  vm.runInContext('syncType();', context);
  assert.equal(elements.email.disabled, false);
  assert.match(advanced(), /Sub2API 采集/);
  assert.doesNotMatch(advanced(), /New API 采集|name="user_id"/);
});

test('serializes Cookie, token, password, and site identity together with automatic auth', () => {
  const { context } = formFor('newapi');
  context.FormData = class { constructor() { return Object.entries({ type: 'newapi', id: 'example', name: 'Example',
    base_url: 'https://example.com', interval_minutes: '360', auth_mode: 'auto', username: 'admin',
    password: 'fallback', token: 'pat-value', cookie: 'session=value', user_id: '42' }); } };
  const payload = vm.runInContext('formPayload()', context);
  assert.equal(payload.auth_mode, 'auto');
  assert.equal(Object.hasOwn(payload, 'model_mappings'), false);
  assert.equal(payload.base_url, 'https://example.com');
  assert.equal(JSON.stringify(payload.credentials), JSON.stringify({ email: '', username: 'admin', password: 'fallback', token: 'pat-value', cookie: 'session=value', user_id: '42' }));
});

test('Sub2API serializes directory defaults and preserves stored plaza settings', () => {
  const { elements, context } = formFor('sub2api');
  context.FormData = class { constructor() { return Object.entries({ type: 'sub2api', id: 'example', name: 'Example',
    base_url: 'https://example.com', interval_minutes: '360', auth_mode: 'password', headers: '',
    directory_mode: 'auto', available_path: '/available', model_plaza_path: '/plaza',
    group_catalog_path: '/groups', hidden_groups: '公益池0.01x|0.01|GPT-特惠\n第二组|1.5|vip' }); } };
  const payload = vm.runInContext('formPayload()', context);
  assert.equal(payload.directory_mode, 'auto');
  assert.equal(payload.model_plaza_path, '/plaza');
  assert.equal(payload.group_catalog_path, '/groups');
  assert.equal(JSON.stringify(payload.hidden_groups), JSON.stringify(['公益池0.01x|0.01|GPT-特惠', '第二组|1.5|vip']));
  elements.directory_mode.value = 'plaza';
  vm.runInContext('renderAdvancedFields("sub2api")', context);
  assert.equal(vm.runInContext('advancedDraft.sub2api.directory_mode', context), 'plaza');
});

test('hidden groups default to an empty list for legacy Sub2API and New API data', () => {
  const { context } = formFor('newapi', 'pat');
  context.FormData = class { constructor() { return Object.entries({ type: 'newapi', id: 'example', name: 'Example',
    base_url: 'https://example.com', interval_minutes: '360', auth_mode: 'pat' }); } };
  const payload = vm.runInContext('formPayload()', context);
  assert.equal(JSON.stringify(payload.hidden_groups), '[]');
  assert.equal(payload.group_catalog_path, '');
});
