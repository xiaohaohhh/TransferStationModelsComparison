const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(__dirname + '/cloud-providers.js', 'utf8');
const functionSource = source.slice(source.indexOf('function authFields('), source.indexOf('function openProviderEditor('));
function formFor(type, mode = 'password') {
  const elements = Object.fromEntries(['type', 'email', 'username', 'token', 'password'].map(name => [name, { value: name === 'type' ? type : '', disabled: false }]));
  const options = ['password', 'pat', 'jwt'].map(value => ({ value, hidden: false }));
  elements.auth_mode = { value: mode, options, querySelector: value => options.find(option => value.endsWith(option.value + ']')) };
  const labels = ['user_id', 'available_path', 'origin', 'allow_image'].map(name => ({
    dataset: { providerType: name === 'user_id' ? 'newapi' : 'sub2api' },
    controls: [{ name }], querySelectorAll() { return this.controls; }
  }));
  const authLabels = [{ dataset: { authMode: 'password' }, controls: [elements.password], querySelectorAll() { return this.controls; } },
    { dataset: { authMode: 'pat jwt' }, controls: [elements.token], querySelectorAll() { return this.controls; } }];
  const nodes = { providerEmailLabel: {}, providerUsernameLabel: {}, providerTokenLabel: {} };
  const context = vm.createContext({
    field: name => elements[name], $: id => nodes[id],
    form: { querySelectorAll: selector => selector === '[data-provider-type]' ? labels : authLabels }
  });
  vm.runInContext(functionSource + '\nsyncType();', context);
  return { elements, labels, nodes, context };
}

test('Sub2API password mode hides New API controls and password credential', () => {
  const { elements, labels, nodes } = formFor('sub2api');
  assert.equal(nodes.providerUsernameLabel.hidden, true);
  assert.equal(elements.username.disabled, true);
  assert.equal(labels[0].hidden, true);
  assert.equal(labels[0].controls[0].disabled, true);
  assert.ok(labels.slice(1).every(label => !label.hidden && !label.controls[0].disabled));
  assert.equal(elements.password.disabled, false);
  assert.equal(elements.token.disabled, true);
});

test('New API hides Sub2API controls and labels explicit PAT auth', () => {
  const { elements, labels, nodes, context } = formFor('newapi', 'pat');
  assert.equal(labels[0].hidden, false);
  assert.ok(labels.slice(1).every(label => label.hidden && label.controls[0].disabled));
  assert.equal(elements.email.disabled, true);
  assert.match(nodes.providerTokenLabel.textContent, /PAT/);
  elements.type.value = 'sub2api';
  vm.runInContext('syncType();', context);
  assert.equal(elements.email.disabled, false);
  assert.ok(labels.slice(1).every(label => !label.hidden && !label.controls[0].disabled));
});
