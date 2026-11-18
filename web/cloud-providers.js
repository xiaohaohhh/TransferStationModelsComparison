/* Cloud supplier management shares the existing price viewer and settings draft. */
let cloudProviders = [], cloudLoaded = false;
const providerDialog = document.createElement('dialog');
providerDialog.className = 'cloud-dialog';
providerDialog.innerHTML = `
  <div class="cloud-dialog-header"><h2 id="providerDialogTitle">添加供应商</h2><button type="button" id="closeProviderDialog" aria-label="关闭">关闭</button></div>
  <form class="cloud-form" id="cloudProviderForm">
    <fieldset id="providerFields">
    <section class="cloud-field-section"><h3>基础信息</h3><div class="cloud-form-grid">
      <label>供应商名称<input name="name" required maxlength="100"></label>
      <label>供应商标识<input name="id" required pattern="[a-z0-9][a-z0-9_-]{0,63}" maxlength="64" placeholder="例如 tuoyuan"></label>
      <label>站点类型<select name="type"><option value="sub2api">Sub2API</option><option value="newapi">New API</option></select></label>
      <label>采集周期<select name="interval_minutes"><option value="15">15 分钟</option><option value="60">1 小时</option><option value="360" selected>6 小时</option><option value="1440">每天</option><option value="10080">每周</option></select></label>
      <label class="full">站点地址<input name="base_url" type="url" required placeholder="https://example.com"></label>
    </div></section>
    <section class="cloud-field-section"><h3>认证凭据</h3><div class="cloud-form-grid">
      <label>认证方式<select name="auth_mode"><option value="password">账号密码</option><option value="pat">个人访问令牌（PAT）</option><option value="jwt">访问令牌（JWT）</option></select></label>
      <label id="providerEmailLabel">登录邮箱<input name="email" type="email" autocomplete="off"></label>
      <label id="providerUsernameLabel">登录账号<input name="username" autocomplete="off"></label>
      <label data-auth-mode="password">登录密码<input name="password" type="password" autocomplete="new-password" placeholder="编辑时留空保留原值"></label>
      <label data-auth-mode="pat jwt"><span id="providerTokenLabel">访问令牌</span><input name="token" type="password" autocomplete="off" placeholder="不是模型调用 API Key"></label>
      <label class="full">Cookie<input name="cookie" type="password" autocomplete="off" placeholder="通常无需填写"></label>
      <label class="check-field full"><input name="clear_credentials" type="checkbox">清除已保存凭据</label>
    </div></section>
    <details class="cloud-advanced" open><summary>高级设置</summary>
      <div id="providerAdvancedFields"></div>
    </details>
    </fieldset>
    <div id="providerFormStatus" class="cloud-form-status" role="status" aria-live="polite"></div>
    <div class="cloud-form-footer"><button id="testCloudProvider" type="button">测试连接</button><button id="saveCloudProvider" type="submit" class="primary">保存并采集</button></div>
  </form>`;
providerDialog.setAttribute('aria-labelledby', 'providerDialogTitle');
document.body.append(providerDialog);
const form = $('cloudProviderForm');
const field = name => form.elements.namedItem(name);
let editedRevision = 0;
let advancedDraft = { sub2api: { available_path: '/api/v1/channels/available?timezone=Asia%2FShanghai', origin: '', headers: '', allow_image: false },
  newapi: { user_id: '', headers: '' } };
let advancedType = null;

function renderAdvancedFields(type) {
  const target = $('providerAdvancedFields');
  if (advancedType === 'sub2api' && field('available_path')) {
    advancedDraft.sub2api = { available_path: field('available_path').value, origin: field('origin')?.value || '',
      headers: field('headers')?.value || '', allow_image: Boolean(field('allow_image')?.checked) };
  }
  if (advancedType === 'newapi' && field('user_id')) {
    advancedDraft.newapi = { user_id: field('user_id').value, headers: field('headers_newapi')?.value || '' };
  }
  const current = advancedDraft[type];
  target.innerHTML = type === 'sub2api' ? `<section class="cloud-field-section cloud-type-fields" data-provider-type="sub2api"><h3>Sub2API 采集</h3><div class="cloud-form-grid">
    <label class="full">渠道接口路径<input name="available_path" value="${escAttr(current.available_path)}"></label>
    <label class="full">登录来源域名<input name="origin" type="url" value="${escAttr(current.origin)}" placeholder="可选"></label>
    <label class="full">请求头 JSON<textarea name="headers" placeholder='{"X-User-UI-Request":"1"}'>${escText(current.headers)}</textarea></label>
    <label class="check-field"><input name="allow_image" type="checkbox" ${current.allow_image ? 'checked' : ''}>采集图片计费</label>
  </div></section>` : `<section class="cloud-field-section cloud-type-fields" data-provider-type="newapi"><h3>New API 采集</h3><div class="cloud-form-grid">
    <label>用户 ID<input name="user_id" value="${escAttr(current.user_id)}" placeholder="旧版站点可能需要"></label>
    <label class="full">请求头 JSON<textarea name="headers_newapi" placeholder='{"X-User-UI-Request":"1"}'>${escText(current.headers)}</textarea></label>
  </div></section>`;
  advancedType = type;
}
function escAttr(value) { return String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function escText(value) { return String(value ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

async function cloudRequest(path, method = 'GET', payload) {
  const response = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(75000)
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`服务器返回了非 JSON 响应（HTTP ${response.status}）`); }
  if (!response.ok) {
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.diagnostics = body.diagnostics || null;
    throw error;
  }
  return body;
}

function cloudStatus(message) { $('cloudProviderStatus').textContent = message; }
function authFields(type, suggested = 'password') {
  const modes = type === 'sub2api' ? ['password', 'jwt'] : ['password', 'pat'];
  return { modes, mode: modes.includes(suggested) ? suggested : 'password',
    email: type === 'sub2api', username: type === 'newapi' };
}
function syncType() {
  const type = field('type').value, sub2api = type === 'sub2api';
  const modeSelect = field('auth_mode');
  const allowed = authFields(type).modes;
  for (const option of modeSelect.options) option.hidden = !allowed.includes(option.value);
  if (!allowed.includes(modeSelect.value)) modeSelect.value = 'password';
  renderAdvancedFields(type);
  syncAuthMode();
}
function syncAuthMode() {
  const mode = field('auth_mode').value;
  form.querySelectorAll('[data-auth-mode]').forEach(label => {
    const visible = label.dataset.authMode.split(' ').includes(mode);
    label.hidden = !visible;
    label.querySelectorAll('input,select,textarea').forEach(input => { input.disabled = !visible; });
  });
  const password = mode === 'password';
  $('providerEmailLabel').hidden = field('type').value !== 'sub2api' || !password;
  $('providerUsernameLabel').hidden = field('type').value !== 'newapi' || !password;
  field('email').disabled = field('type').value !== 'sub2api' || !password;
  field('username').disabled = field('type').value !== 'newapi' || !password;
  $('providerTokenLabel').textContent = mode === 'pat' ? '个人访问令牌（PAT）' : '登录访问令牌（JWT）';
  field('token').placeholder = mode === 'pat' ? '不是 sk- 模型调用密钥' : '不是模型调用 API Key';
}
function openProviderEditor(id) {
  const provider = cloudProviders.find(item => item.id === id);
  form.reset(); editedRevision = provider?.revision || 0;
  advancedDraft = { sub2api: { available_path: '/api/v1/channels/available?timezone=Asia%2FShanghai', origin: '', headers: '', allow_image: false },
    newapi: { user_id: '', headers: '' } };
  advancedType = null;
  $('providerDialogTitle').textContent = provider ? '编辑供应商' : '添加供应商';
  field('auth_mode').value = 'password';
  for (const name of ['id', 'name', 'type', 'base_url', 'interval_minutes']) {
    if (provider?.[name] !== undefined) field(name).value = provider[name];
  }
  if (provider) {
    field('auth_mode').value = provider.auth_mode || 'password';
    const headers = JSON.stringify(provider.headers || {}, null, 2);
    if (provider.type === 'sub2api') advancedDraft.sub2api = { available_path: provider.available_path || advancedDraft.sub2api.available_path,
      origin: provider.origin || '', headers, allow_image: Boolean(provider.allow_image) };
    else advancedDraft.newapi = { user_id: provider.user_id || '', headers };
  }
  field('id').readOnly = Boolean(provider);
  $('providerFormStatus').textContent = provider?.has_credentials ? '已保存凭据；留空保留原值。' : '';
  syncType(); providerDialog.showModal();
}
function formPayload() {
  const value = Object.fromEntries(new FormData(form));
  let headers = {};
  const isNewAPI = value.type === 'newapi';
  const rawHeaders = isNewAPI ? (value.headers_newapi ?? advancedDraft.newapi.headers) : (value.headers ?? advancedDraft.sub2api.headers);
  try { headers = rawHeaders?.trim() ? JSON.parse(rawHeaders) : {}; }
  catch { throw new Error('请求头必须是有效 JSON'); }
  const credentials = {};
  for (const name of ['email', 'username', 'password', 'token', 'cookie', 'user_id']) credentials[name] = value[name] || '';
  return { id: value.id, name: value.name, type: value.type, base_url: value.base_url,
    available_path: isNewAPI ? "/api/v1/channels/available?timezone=Asia%2FShanghai" : (value.available_path ?? advancedDraft.sub2api.available_path),
    origin: isNewAPI ? '' : (value.origin ?? advancedDraft.sub2api.origin), headers, auth_mode: value.auth_mode,
    interval_minutes: Number(value.interval_minutes), allow_image: !isNewAPI && Boolean(field('allow_image')?.checked ?? advancedDraft.sub2api.allow_image),
    clear_credentials: field('clear_credentials').checked, credentials, expectedRevision: editedRevision };
}
async function formAction(save) {
  if (!form.reportValidity()) return;
  let payload;
  try { payload = formPayload(); } catch (error) { $('providerFormStatus').textContent = error.message; return; }
  const path = '/api/providers/' + encodeURIComponent(payload.id);
  $('providerFields').disabled = true;
  $('testCloudProvider').disabled = true; $('saveCloudProvider').disabled = true;
  $('closeProviderDialog').disabled = true;
  $('providerFormStatus').textContent = save ? '正在保存并采集…' : '正在测试连接…';
  let diagnostics = null;
  try {
    if (!save) {
      const result = await cloudRequest(path + '/test', 'POST', payload);
      $('providerFormStatus').textContent = `连接成功，${result.item_count} 条价格\n${result.sample.join('、')}`;
      diagnostics = { id: payload.id, trace_id: result.trace_id, debug: result.debug || [] };
    } else {
      const saved = await cloudRequest(path, 'PUT', payload);
      editedRevision = saved.revision;
      let result;
      try {
        result = await cloudRequest(path + '/collect', 'POST');
        cloudStatus(result.status === 'success' ? `${payload.name} 已保存，采集 ${result.item_count} 条价格` : `配置已保存，采集失败：${result.error}`);
      } catch (error) { cloudStatus(`配置已保存，采集未完成：${error.message}`); }
      providerDialog.close(); form.reset();
      await refreshCloudProviders();
    }
  } catch (error) {
    $('providerFormStatus').textContent = error.message;
    if (error.diagnostics) diagnostics = { id: payload.id, ...error.diagnostics };
  }
  finally {
    $('providerFields').disabled = false; $('testCloudProvider').disabled = false;
    $('saveCloudProvider').disabled = false; $('closeProviderDialog').disabled = false;
    if (diagnostics) showDebugDiagnostics(diagnostics);
  }
}

async function refreshCloudProviders() {
  const [catalog, data] = await Promise.all([cloudRequest('/api/providers'), cloudRequest('/api/snapshot')]);
  cloudProviders = catalog.providers; cloudLoaded = true;
  normalize(data); $('drop').textContent = '云端实时数据';
}

renderProviderManagement = function() {
  if (!cloudLoaded) {
    $('providerManagementList').textContent = '正在读取供应商配置…';
    return;
  }
  const list = cloudProviders.filter(item => !isProviderDeleted(item.id));
  $('providerManagementSummary').textContent = `${list.filter(item => !isProviderDisabled(item.id)).length} 启用 / ${list.length} 保留`;
  $('providerManagementList').innerHTML = list.length ? list.map(provider => {
    const disabled = isProviderDisabled(provider.id), p = meta.providers?.[provider.id] || {};
    const status = providerStatus(provider.id, p);
    return `<div class="provider-manage-item${disabled ? ' is-disabled' : ''}">
      <div><div class="provider-management-title"><strong>${esc(provider.name)}</strong><small>${esc(provider.id)} · ${esc(provider.type)}</small></div>
      <div class="provider-manage-meta"><span class="provider-state ${status.state}">${esc(status.label)}</span>
      <span>${provider.item_count} 条 · 每 ${provider.interval_minutes} 分钟</span>
      <span>上次成功：${provider.last_success ? esc(formatBeijingTime(provider.last_success)) : '尚无'}</span>
      ${provider.has_credentials ? '' : '<span>未保存凭据</span>'}
      <span>认证：${esc(provider.auth_mode === 'pat' ? 'PAT' : provider.auth_mode === 'jwt' ? 'JWT' : provider.auth_mode === 'password' ? '账号密码' : '未配置')}</span>
      ${provider.running ? '<span>采集中</span>' : ''}
      ${provider.error ? `<span class="cloud-error">${esc(provider.error)}${provider.last_success ? '；保留上次成功价格' : ''}</span>` : ''}</div></div>
      <div class="provider-manage-actions">
        <button type="button" data-cloud-action="edit" data-id="${esc(provider.id)}">编辑</button>
        <button type="button" data-cloud-action="collect" data-id="${esc(provider.id)}" ${disabled || provider.running ? 'disabled' : ''}>立即采集</button>
        <button type="button" data-cloud-action="logs" data-id="${escAttr(provider.id)}" ${provider.id ? '' : 'disabled title="旧数据缺少供应商标识"'}>日志</button>
        <button type="button" data-cloud-action="toggle" data-id="${esc(provider.id)}">${disabled ? '启用' : '禁用'}</button>
        <button type="button" class="danger" data-cloud-action="delete" data-id="${esc(provider.id)}">删除</button>
      </div></div>`;
  }).join('') : '<div class="setting-note">暂无供应商</div>';
  $('providerManagementList').querySelectorAll('[data-cloud-action]').forEach(button => {
    button.onclick = async () => {
      const id = button.dataset.id, action = button.dataset.cloudAction;
      if (action === 'edit') return openProviderEditor(id);
      if (action === 'toggle') { toggleProvider(id); cloudStatus('供应商状态已暂存，保存并发布后生效。'); return; }
      if (action === 'delete') { deleteProvider(id); cloudStatus('删除操作需保存并发布后生效。'); return; }
      button.disabled = true;
      try {
        if (action === 'logs') {
          const result = await cloudRequest(`/api/providers/${encodeURIComponent(id)}/logs`);
          showCollectionLogs(id, result.logs);
        } else {
          cloudStatus(`${id} 正在采集…`);
          const result = await cloudRequest(`/api/providers/${encodeURIComponent(id)}/collect`, 'POST');
          cloudStatus(result.status === 'success' ? `${id} 采集完成：${result.item_count} 条价格` : `${id} 采集失败：${result.error}`);
          await refreshCloudProviders();
        }
      } catch (error) { cloudStatus(error.message); }
      finally { button.disabled = false; }
    };
  });
};

const logsDialog = document.createElement('dialog');
logsDialog.className = 'cloud-dialog cloud-log-dialog';
logsDialog.setAttribute('aria-labelledby', 'collectionLogTitle');
logsDialog.innerHTML = `<div class="cloud-dialog-header"><div><h2 id="collectionLogTitle">采集日志</h2><p class="cloud-log-trace" id="collectionLogTrace">最近 30 次采集</p></div><div class="cloud-dialog-header-actions"><button type="button" id="refreshCollectionLogs">刷新</button><button type="button" id="closeCollectionLogs">关闭</button></div></div>
  <div class="cloud-log-toolbar"><div class="cloud-log-filters" role="group" aria-label="日志筛选"><button type="button" data-log-filter="all" aria-pressed="true">全部</button><button type="button" data-log-filter="result" aria-pressed="false">采集结果</button><button type="button" data-log-filter="debug" aria-pressed="false">调试事件</button></div><label class="cloud-log-search">搜索<input type="search" id="collectionLogSearch" placeholder="事件、模型或 trace_id" autocomplete="off"></label></div>
  <div class="cloud-log-list" id="collectionLogList" aria-live="polite"></div>`;
document.body.append(logsDialog);
let currentLogProvider = '', currentLogs = [], logFilter = 'all';
function logJSON(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value) return null;
  try { return JSON.parse(value); } catch { return null; }
}
function normalizeLog(log) {
  const detail = logJSON(log.detail), packet = logJSON(detail?.debug);
  const events = Array.isArray(packet?.events) ? packet.events : (Array.isArray(packet) ? packet : []);
  return { status: String(log.status || ''), created_at: log.created_at || '',
    message: typeof detail?.message === 'string' ? detail.message : (detail ? log.detail : String(log.detail || '')),
    trace_id: detail?.trace_id || packet?.trace_id || '', kind: detail?.kind || (log.status === 'debug' ? 'debug' : 'result'),
    events };
}
function visibleLogs() {
  const query = $('collectionLogSearch').value.trim().toLowerCase();
  return currentLogs.filter(log => (logFilter === 'all' ||
    (logFilter === 'debug' ? log.kind === 'debug' || log.events.length > 0 : log.kind === 'result')) &&
    (!query || JSON.stringify(log).toLowerCase().includes(query)));
}
function renderCollectionLogs() {
  const logs = visibleLogs(), searching = Boolean($('collectionLogSearch').value.trim());
  $('collectionLogList').innerHTML = logs.length ? logs.map(log => {
    const isDebug = log.kind === 'debug';
    const label = log.status === 'success' ? '采集成功' : log.status === 'failed' ? '采集失败' : '调试事件';
    const events = log.events.map(event => event.event).filter(Boolean).join(' → ');
    return `<details class="cloud-log-entry${isDebug ? ' is-debug' : ` is-${escAttr(log.status)}`}">
      <summary><span class="cloud-log-badge">${esc(label)}</span><span class="cloud-log-summary">${esc(events || log.message)}</span><time>${esc(formatBeijingTime(log.created_at))}</time></summary>
      <div class="cloud-log-detail"><p>${esc(log.message)}</p>${log.trace_id ? `<div class="cloud-log-trace-id">trace_id · <code>${esc(log.trace_id)}</code><button type="button" data-log-action="copy" data-trace="${escAttr(log.trace_id)}">复制</button></div>` : ''}
      ${log.events.length ? `<pre>${esc(JSON.stringify(log.events, null, 2))}</pre>` : ''}</div></details>`;
  }).join('') : `<div class="cloud-log-empty">${searching || logFilter !== 'all' ? '没有匹配的日志' : '暂无采集记录，先测试连接或立即采集'}</div>`;
}
function setLogFilter(filter) {
  logFilter = ['all', 'result', 'debug'].includes(filter) ? filter : 'all';
  logsDialog.querySelectorAll('[data-log-filter]').forEach(button =>
    button.setAttribute('aria-pressed', String(button.dataset.logFilter === logFilter)));
}
function showCollectionLogs(id, logs) {
  $('collectionLogTitle').textContent = id + ' 采集日志';
  $('refreshCollectionLogs').hidden = Boolean(id === 'test-connection');
  currentLogProvider = id; currentLogs = logs.map(normalizeLog);
  const trace = currentLogs.find(log => log.trace_id)?.trace_id;
  $('collectionLogTrace').textContent = `${currentLogs.length} 条 · ${trace ? '最近 trace_id ' + trace : '尚无 trace_id'}`;
  setLogFilter('all'); renderCollectionLogs(); if (!logsDialog.open) logsDialog.showModal();
}
function showDebugDiagnostics(diagnostics) {
  const events = Array.isArray(diagnostics.debug) ? diagnostics.debug : [];
  if (!events.length && !diagnostics.trace_id) return;
  currentLogProvider = diagnostics.id;
  currentLogs = [normalizeLog({ status: events.some(event => event.event === 'price_validation_failed') ? 'failed' : 'debug',
    created_at: new Date().toISOString(), detail: JSON.stringify({ kind: 'debug', message: '本次测试连接的诊断事件',
      trace_id: diagnostics.trace_id || '', debug: { events } }) })];
  $('collectionLogTitle').textContent = diagnostics.id + ' · 测试连接诊断';
  $('refreshCollectionLogs').hidden = true;
  $('collectionLogTrace').textContent = `本次请求 · ${diagnostics.trace_id || '无 trace_id'}`;
  setLogFilter('debug'); renderCollectionLogs(); if (!logsDialog.open) logsDialog.showModal();
}
window.__showLogs = result => showCollectionLogs('test-connection', result.logs);
const logHubDialog = document.createElement('dialog');
logHubDialog.className = 'cloud-dialog cloud-log-hub-dialog';
logHubDialog.setAttribute('aria-labelledby', 'logHubTitle');
logHubDialog.innerHTML = `<div class="cloud-dialog-header"><div><h2 id="logHubTitle">采集与调试日志</h2><p class="cloud-log-trace">选择供应商查看最近的采集结果和 debug 事件</p></div><button type="button" id="closeLogHub">关闭</button></div>
  <div class="cloud-log-hub-list" id="logHubList"></div>`;
document.body.append(logHubDialog);
function renderLogHub() {
  const providers = cloudProviders.filter(provider => provider.id && !isProviderDeleted(provider.id));
  $('logHubList').innerHTML = providers.length ? providers.map(provider => {
    const failure = provider.error ? `<span class="cloud-error">${esc(provider.error)}</span>` : '';
    return `<button type="button" class="cloud-log-hub-entry" data-hub-provider="${escAttr(provider.id)}">
      <span><strong>${esc(provider.name)}</strong><small>${esc(provider.auth_mode === 'password' ? '账号密码' : provider.auth_mode === 'jwt' ? 'JWT' : provider.auth_mode === 'pat' ? 'PAT' : '未配置认证')} · 上次成功 ${provider.last_success ? esc(formatBeijingTime(provider.last_success)) : '尚无'}</small>${failure}</span>
      <span aria-hidden="true">查看日志 →</span></button>`;
  }).join('') : '<div class="cloud-log-empty">还没有可查看日志的供应商</div>';
  $('logHubList').querySelectorAll('[data-hub-provider]').forEach(button => button.onclick = async () => {
    const id = button.dataset.hubProvider;
    button.disabled = true; button.querySelector('[aria-hidden="true"]').textContent = '读取中…';
    try {
      const result = await cloudRequest(`/api/providers/${encodeURIComponent(id)}/logs`);
      logHubDialog.close(); showCollectionLogs(id, result.logs);
    } catch (error) {
      button.disabled = false; button.querySelector('[aria-hidden="true"]').textContent = error.message;
    }
  });
}
const logHubButton = document.createElement('button');
logHubButton.type = 'button'; logHubButton.id = 'openLogHub'; logHubButton.className = 'cloud-log-hub-trigger';
logHubButton.textContent = '采集与调试日志';
$('addCloudProvider').before(logHubButton);
logHubButton.onclick = () => { renderLogHub(); logHubDialog.showModal(); };
$('closeLogHub').onclick = () => logHubDialog.close();
$('closeCollectionLogs').onclick = () => logsDialog.close();
$('refreshCollectionLogs').onclick = async () => {
  if (!currentLogProvider) return;
  const button = $('refreshCollectionLogs'); button.disabled = true;
  try {
    const result = await cloudRequest(`/api/providers/${encodeURIComponent(currentLogProvider)}/logs`);
    showCollectionLogs(currentLogProvider, result.logs);
  } catch (error) { $('collectionLogTrace').textContent = error.message; }
  finally { button.disabled = false; }
};
$('collectionLogSearch').oninput = renderCollectionLogs;
logsDialog.querySelectorAll('[data-log-filter]').forEach(button => {
  button.onclick = () => { setLogFilter(button.dataset.logFilter); renderCollectionLogs(); };
});
$('collectionLogList').onclick = event => {
  const button = event.target.closest('[data-log-action="copy"]'); if (!button) return;
  void navigator.clipboard.writeText(button.dataset.trace).then(() => {
    button.textContent = '已复制'; setTimeout(() => { button.textContent = '复制'; }, 1200);
  });
};
$('closeProviderDialog').onclick = () => { if (providerDialog.open) providerDialog.close(); form.reset(); };
providerDialog.addEventListener('cancel', event => { if ($('providerFields').disabled) event.preventDefault(); });
providerDialog.addEventListener('close', () => form.reset());
$('addCloudProvider').onclick = () => openProviderEditor();
$('testCloudProvider').onclick = () => formAction(false);
form.onsubmit = event => { event.preventDefault(); void formAction(true); };
field('type').onchange = syncType;
field('auth_mode').onchange = syncAuthMode;
void refreshCloudProviders().catch(error => {
  cloudStatus('云端供应商读取失败：' + error.message);
  $('providerManagementList').innerHTML = '<button id="retryCloudProviders" type="button">重新读取</button>';
  $('retryCloudProviders').onclick = () => { void refreshCloudProviders().catch(error => cloudStatus(error.message)); };
});
