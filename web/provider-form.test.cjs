const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8');
const functionSource = source.slice(source.indexOf('let advancedDraft'), source.indexOf('function openProviderEditor('));
function formFor(type, mode = 'password') {
  const elements = Object.fromEntries(['type', 'email', 'username', 'token', 'password'].map(name => [name, { value: name === 'type' ? type : '', disabled: false }]));
  const options = ['password', 'pat', 'jwt'].map(value => ({ value, hidden: false }));
  elements.auth_mode = { value: mode, options, querySelector: value => options.find(option => value.endsWith(option.value + ']')) };
  const labels = [];
  const authLabels = [{ dataset: { authMode: 'password' }, controls: [elements.password], querySelectorAll() { return this.controls; } },
    { dataset: { authMode: 'pat jwt' }, controls: [elements.token], querySelectorAll() { return this.controls; } }];
  const nodes = { providerEmailLabel: {}, providerUsernameLabel: {}, providerTokenLabel: {}, providerAdvancedFields: { innerHTML: '' } };
  elements.available_path = { value: '' }; elements.origin = { value: '' }; elements.headers = { value: '' }; elements.allow_image = { checked: false };
  const context = vm.createContext({
    field: name => elements[name], $: id => nodes[id],
    form: { querySelectorAll: selector => labels.length ? labels : authLabels },
    escAttr: value => String(value ?? ''),
    escText: value => String(value ?? '')
  });
  vm.runInContext(functionSource + '\nsyncType();', context);
  return { elements, labels, nodes, context, advanced: () => nodes.providerAdvancedFields.innerHTML };
}

test('Sub2API password mode hides New API controls and password credential', () => {
  const { elements, labels, nodes, advanced } = formFor('sub2api');
  assert.equal(nodes.providerUsernameLabel.hidden, true);
  assert.equal(elements.username.disabled, true);
  assert.equal(labels.length, 0);
  assert.match(advanced(), /Sub2API 采集/);
  assert.doesNotMatch(advanced(), /New API 采集|name="user_id"/);
  assert.equal(elements.password.disabled, false);
  assert.equal(elements.token.disabled, true);
});

test('New API hides Sub2API controls and labels explicit PAT auth', () => {
  const { elements, labels, nodes, context, advanced } = formFor('newapi', 'pat');
  assert.equal(labels.length, 0);
  assert.match(advanced(), /New API 采集/);
  assert.doesNotMatch(advanced(), /Sub2API 采集|name="available_path"|name="origin"|name="allow_image"/);
  assert.equal(elements.email.disabled, true);
  assert.match(nodes.providerTokenLabel.textContent, /PAT/);
  elements.type.value = 'sub2api';
  vm.runInContext('syncType();', context);
  assert.equal(elements.email.disabled, false);
  assert.match(advanced(), /Sub2API 采集/);
  assert.doesNotMatch(advanced(), /New API 采集|name="user_id"/);
});
