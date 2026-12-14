/* Cloud supplier management shares the existing price viewer and settings draft. */
let cloudProviders = [], cloudLoaded = false;
let providerAdminKey = '';
const providerDialog = document.createElement('dialog');
providerDialog.id = 'cloudProviderDialog';
providerDialog.className = 'cloud-dialog';
providerDialog.innerHTML = `
  <div class="cloud-dialog-header"><h2 id="providerDialogTitle">添加供应商</h2><button type="button" id="closeProviderDialog" aria-label="关闭">关闭</button></div>
  <form class="cloud-form" id="cloudProviderForm">
    <div class="dialog-body">
    <fieldset id="providerFields">
    <section class="cloud-field-section"><h3>基础信息</h3><div class="cloud-form-grid">
      <label>供应商名称<input name="name" required maxlength="100"></label>
      <label>供应商标识<input name="id" required pattern="[a-z0-9][a-z0-9_-]{0,63}" maxlength="64" placeholder="例如 tuoyuan"></label>
      <label>站点类型<select name="type"><option value="sub2api">Sub2API</option><option value="newapi">New API</option></select></label>
      <label>采集周期<select name="interval_minutes"><option value="15">15 分钟</option><option value="60">1 小时</option><option value="360" selected>6 小时</option><option value="1440">每天</option><option value="10080">每周</option></select></label>
      <label class="full">站点地址<input name="base_url" type="url" required placeholder="https://example.com"></label>
    </div></section>
    <section class="cloud-field-section"><h3>认证凭据</h3><div class="cloud-form-grid">
      <input type="hidden" name="auth_mode" value="auto">
      <p class="full">自动认证优先级：Cookie → JWT（New API PAT）→ 账号密码。留空凭据保留已保存值，输入新值可替换。</p>
      <label id="providerEmailLabel">登录邮箱<input name="email" type="email" autocomplete="off"></label>
      <label id="providerUsernameLabel">登录账号<input name="username" autocomplete="off"></label>
      <label>登录密码<input name="password" type="password" autocomplete="new-password" placeholder="可选登录回退密码；留空保留原值"></label>
      <label><span id="providerTokenLabel">访问令牌</span><input name="token" type="password" autocomplete="off" placeholder="不是模型调用 API Key"></label>
      <label class="full">Cookie<input name="cookie" type="password" autocomplete="off" placeholder="留空保留已保存值；输入新 Cookie 可替换"></label>
      <label class="check-field full"><input name="clear_credentials" type="checkbox">清除已保存凭据</label>
    </div></section>
    <details class="cloud-advanced" open><summary>高级设置</summary>
      <div id="providerAdvancedFields"></div>
    </details>
    </fieldset>
    <div id="providerFormStatus" class="cloud-form-status" role="status" aria-live="polite"></div>
    </div>
    <div class="cloud-form-footer"><button id="loadProviderCredentials" type="button">读取已保存凭据</button><button id="testCloudProvider" type="button">测试连接</button><button id="saveCloudProvider" type="submit" class="primary">保存并采集</button></div>
  </form>`;
providerDialog.setAttribute('aria-labelledby', 'providerDialogTitle');
document.body.append(providerDialog);
const modelMappingsDialog = document.createElement('dialog');
modelMappingsDialog.id = 'modelMappingsDialog';
modelMappingsDialog.className = 'cloud-dialog model-mappings-dialog';
modelMappingsDialog.innerHTML = `
  <div class="cloud-dialog-header"><h2 id="modelMappingsTitle">全局模型映射</h2><button type="button" id="closeModelMappings" aria-label="关闭">关闭</button></div>
  <div class="cloud-form" id="modelMappingsForm">
    <div class="dialog-body">
    <table class="model-mappings-table"><thead><tr><th scope="col">供应商模型名或模式</th><th scope="col">官方模型名</th><th scope="col">操作</th></tr></thead><tbody id="modelMappingsRows"></tbody></table>
    <form id="modelMappingEntry" class="model-mapping-entry">
      <div class="model-mapping-pair">
        <label>供应商模型名或模式<input id="modelMappingPattern" required placeholder="deepseek-4.1-flash-*"></label>
        <label>官方模型名<input id="modelMappingOfficial" required placeholder="deepseek-4.1-flash"></label>
      </div>
      <div class="model-mapping-actions"><button type="button" id="cancelModelMappingEdit" hidden>取消编辑</button><button type="submit" id="applyModelMappingEntry">添加映射</button></div>
    </form>
    <div id="modelMappingsStatus" class="cloud-form-status" role="status" aria-live="polite"></div>
    </div>
    <div class="cloud-form-footer"><button type="button" id="cancelModelMappings">关闭</button><button type="button" id="saveModelMappings" class="primary">保存全局映射</button></div>
  </div>`;
modelMappingsDialog.setAttribute('aria-labelledby', 'modelMappingsTitle');
document.body.append(modelMappingsDialog);
const adminKeyDialog = document.createElement('dialog');
adminKeyDialog.className = 'cloud-dialog';
adminKeyDialog.innerHTML = `<div class="cloud-dialog-header"><h2>供应商管理密钥</h2><button type="button" data-admin-cancel>取消</button></div><form class="cloud-form"><label>管理员密钥<input type="password" autocomplete="off" required></label><div class="cloud-form-footer"><button class="primary" type="submit">继续</button></div></form>`;
document.body.append(adminKeyDialog);
function requestProviderAdminKey() {
  return new Promise(resolve => {
    const input = adminKeyDialog.querySelector('input');
    const form = adminKeyDialog.querySelector('form');
    const finish = value => { adminKeyDialog.close(); input.value = ''; resolve(value); };
    form.onsubmit = event => { event.preventDefault(); finish(input.value); };
    adminKeyDialog.querySelector('[data-admin-cancel]').onclick = () => finish('');
    adminKeyDialog.addEventListener('cancel', () => { input.value = ''; resolve(''); }, { once: true });
    adminKeyDialog.showModal(); input.focus();
  });
}
async function adminProviderRequest(path, payload) {
  if (!providerAdminKey) providerAdminKey = await requestProviderAdminKey();
  if (!providerAdminKey) throw new Error('已取消供应商管理操作');
  try {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${providerAdminKey}` },
      cache: 'no-store', redirect: 'error', body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
    const text = await response.text(); let body;
    try { body = text ? JSON.parse(text) : {}; } catch { throw new Error(`服务器返回了非 JSON 响应（HTTP ${response.status}）`); }
    if (!response.ok) {
      if (response.status === 401) providerAdminKey = '';
      throw new Error(body.error || `HTTP ${response.status}`);
    }
    return body;
  } catch (error) { if (error.message.includes('供应商管理密钥')) providerAdminKey = ''; throw error; }
}
const form = $('cloudProviderForm');
const field = name => form.elements.namedItem(name);
let editedRevision = 0;
let advancedDraft = { sub2api: { directory_mode: 'auto', available_path: '/api/v1/channels/available?timezone=Asia%2FShanghai',
    model_plaza_path: '/api/v1/model-plaza', group_catalog_path: '/api/v1/groups/available', hidden_groups: '',
    origin: '', headers: '', allow_image: false, cookie_check_path: '' },
  newapi: { user_id: '', headers: '', cookie_check_path: '' } };
let advancedType = null;

function renderAdvancedFields(type) {
  const target = $('providerAdvancedFields');
  if (advancedType === 'sub2api' && field('available_path')) {
    advancedDraft.sub2api = { directory_mode: field('directory_mode')?.value || 'auto',
      available_path: field('available_path').value, model_plaza_path: field('model_plaza_path')?.value || '/api/v1/model-plaza',
      group_catalog_path: field('group_catalog_path')?.value || '/api/v1/groups/available',
      hidden_groups: field('hidden_groups')?.value || '',
      origin: field('origin')?.value || '',
      headers: field('headers')?.value || '', allow_image: Boolean(field('allow_image')?.checked), cookie_check_path: field('cookie_check_path')?.value || '' };
  }
  if (advancedType === 'newapi' && field('user_id')) {
    advancedDraft.newapi = { user_id: field('user_id').value, headers: field('headers_newapi')?.value || '', cookie_check_path: field('cookie_check_path')?.value || '' };
  }
  const current = advancedDraft[type];
  target.innerHTML = type === 'sub2api' ? `<section class="cloud-field-section cloud-type-fields" data-provider-type="sub2api"><h3>Sub2API 采集</h3><div class="cloud-form-grid">
    <label>目录模式<select name="directory_mode"><option value="auto"${current.directory_mode === 'auto' ? ' selected' : ''}>自动补全</option><option value="plaza"${current.directory_mode === 'plaza' ? ' selected' : ''}>仅模型广场</option><option value="available"${current.directory_mode === 'available' ? ' selected' : ''}>仅可用渠道</option></select></label>
    <label class="full">渠道接口路径<input name="available_path" value="${escAttr(current.available_path)}"></label>
    <label class="full">模型广场路径<input name="model_plaza_path" value="${escAttr(current.model_plaza_path)}"></label>
    <label class="full">分组目录路径<input name="group_catalog_path" value="${escAttr(current.group_catalog_path)}" placeholder="/api/v1/groups/available"></label>
    <label class="full">隐藏分组<textarea name="hidden_groups" placeholder="公益池0.01x|0.01|GPT-特惠">${escText(current.hidden_groups)}</textarea><small>每行：目标分组|倍率|模型来源分组；需先从可见分组复制模型，不会猜测隐藏分组包含的模型。</small></label>
    <label class="full">登录来源域名<input name="origin" type="url" value="${escAttr(current.origin)}" placeholder="可选"></label>
    <label class="full">请求头 JSON<textarea name="headers" placeholder='{"X-User-UI-Request":"1"}'>${escText(current.headers)}</textarea></label>
    <label class="check-field"><input name="allow_image" type="checkbox" ${current.allow_image ? 'checked' : ''}>采集图片计费</label>
    <label class="full">Cookie 会话检查路径<input name="cookie_check_path" value="${escAttr(current.cookie_check_path || '')}" placeholder="留空关闭周期保活"><small>仅填写已批准的同源只读页面或接口路径；留空时不进行周期保活。</small></label>
  </div></section>` : `<section class="cloud-field-section cloud-type-fields" data-provider-type="newapi"><h3>New API 采集</h3><div class="cloud-form-grid">
    <label>用户 ID<input name="user_id" value="${escAttr(current.user_id)}" placeholder="旧版站点可能需要"></label>
    <label class="full">请求头 JSON<textarea name="headers_newapi" placeholder='{"X-User-UI-Request":"1"}'>${escText(current.headers)}</textarea></label>
    <label class="full">Cookie 会话检查路径<input name="cookie_check_path" value="${escAttr(current.cookie_check_path || '')}" placeholder="留空关闭周期保活"><small>仅填写已批准的同源只读页面或接口路径；留空时不进行周期保活。</small></label>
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
    error.code = body.code;
    error.diagnostics = body.diagnostics || null;
    throw error;
  }
  return body;
}

function cloudStatus(message) {
  for (const id of ['cloudProviderStatus', 'settingsProviderStatus']) {
    const target = $(id);
    if (target) target.textContent = message;
  }
}
function authModeLabel(mode) {
  return ({ auto: '自动', cookie: 'Cookie', pat: 'PAT', jwt: 'JWT', password: '账号密码' })[mode] || '未配置';
}
function syncType() {
  renderAdvancedFields(field('type').value);
  syncAuthMode();
}
function syncAuthMode() {
  const isNewAPI = field('type').value === 'newapi';
  $('providerEmailLabel').hidden = isNewAPI;
  $('providerUsernameLabel').hidden = !isNewAPI;
  field('email').disabled = isNewAPI;
  field('username').disabled = !isNewAPI;
  field('auth_mode').value = 'auto';
  $('providerTokenLabel').textContent = isNewAPI ? '个人访问令牌（PAT）' : '登录访问令牌（JWT）';
  field('token').placeholder = isNewAPI ? '不是 sk- 模型调用密钥' : '不是模型调用 API Key';
}
function syncTypeFromField() {
  renderAdvancedFields(field('type').value);
  syncAuthMode();
}
function openProviderEditor(id) {
  const provider = cloudProviders.find(item => item.id === id);
  form.reset(); editedRevision = provider?.revision || 0;
  advancedDraft = { sub2api: { directory_mode: 'auto', available_path: '/api/v1/channels/available?timezone=Asia%2FShanghai',
    model_plaza_path: '/api/v1/model-plaza', group_catalog_path: '/api/v1/groups/available', hidden_groups: '',
    origin: '', headers: '', allow_image: false, cookie_check_path: '' },
    newapi: { user_id: '', headers: '', cookie_check_path: '' } };
  advancedType = null;
  $('providerDialogTitle').textContent = provider ? '编辑供应商' : '添加供应商';
  for (const name of ['id', 'name', 'type', 'base_url', 'interval_minutes']) {
    if (provider?.[name] !== undefined) field(name).value = provider[name];
  }
  field('type').value = provider?.type || 'sub2api';
  if (provider) {
    const headers = JSON.stringify(provider.headers || {}, null, 2);
    if (provider.type === 'sub2api') advancedDraft.sub2api = { directory_mode: ['auto', 'plaza', 'available'].includes(provider.directory_mode) ? provider.directory_mode : 'auto',
      available_path: provider.available_path || advancedDraft.sub2api.available_path,
      model_plaza_path: provider.model_plaza_path || advancedDraft.sub2api.model_plaza_path,
      group_catalog_path: provider.group_catalog_path || advancedDraft.sub2api.group_catalog_path,
      hidden_groups: (provider.hidden_groups || []).join('\n'),
      origin: provider.origin || '', headers, allow_image: Boolean(provider.allow_image), cookie_check_path: provider.cookie_check_path || '' };
    else advancedDraft.newapi = { user_id: provider.user_id || '', headers, cookie_check_path: provider.cookie_check_path || '' };
  }
  field('id').readOnly = Boolean(provider);
  const reauth = requiresCookieReauth(provider);
  $('providerFormStatus').textContent = reauth ? provider.session_error || '请更新供应商凭据。' :
    provider?.has_credentials ? '留空保留已保存凭据。' : '';
  syncType(); providerDialog.showModal();
  if (reauth) field('cookie').focus();
}
function requiresCookieReauth(provider) {
  return ['cookie_reauth', 'human_verification'].includes(provider?.session_status) ||
    ['cookie_reauth', 'human_verification'].includes(provider?.result?.code);
}
function formPayload() {
  const value = Object.fromEntries(new FormData(form));
  let headers = {};
  const isNewAPI = value.type === 'newapi';
  const rawHeaders = isNewAPI ? (value.headers_newapi ?? advancedDraft.newapi.headers) : (value.headers ?? advancedDraft.sub2api.headers);
  try { headers = rawHeaders?.trim() ? JSON.parse(rawHeaders) : {}; }
  catch { throw new Error('请求头必须是有效 JSON'); }
  const credentials = {};
  const hiddenGroups = isNewAPI ? [] : String(value.hidden_groups ?? advancedDraft.sub2api.hidden_groups ?? '')
    .split('\n').map(line => line.trim()).filter(Boolean);
  for (const name of ['email', 'username', 'password', 'token', 'cookie', 'user_id']) credentials[name] = value[name] || '';
  return { id: value.id, name: value.name, type: value.type, base_url: value.base_url,
    cookie_check_path: value.cookie_check_path ?? advancedDraft[isNewAPI ? 'newapi' : 'sub2api'].cookie_check_path ?? '',
    directory_mode: isNewAPI ? '' : (value.directory_mode || advancedDraft.sub2api.directory_mode || 'auto'),
    available_path: isNewAPI ? "/api/v1/channels/available?timezone=Asia%2FShanghai" : (value.available_path ?? advancedDraft.sub2api.available_path),
    model_plaza_path: isNewAPI ? '' : (value.model_plaza_path || advancedDraft.sub2api.model_plaza_path || '/api/v1/model-plaza'),
    group_catalog_path: isNewAPI ? '' : (value.group_catalog_path || advancedDraft.sub2api.group_catalog_path || '/api/v1/groups/available'),
    hidden_groups: hiddenGroups,
    origin: isNewAPI ? '' : (value.origin ?? advancedDraft.sub2api.origin), headers, auth_mode: 'auto',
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
  let refocusCookie = false;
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
      } catch (error) {
        if (requiresCookieReauth({ session_status: error.code })) result = error;
        cloudStatus(`配置已保存，采集未完成：${error.message}`);
      }
      if (requiresCookieReauth({ session_status: result?.code })) {
        await refreshCloudProviders();
        editedRevision = cloudProviders.find(provider => provider.id === payload.id)?.revision ?? editedRevision;
        $('providerFormStatus').textContent = result.error || result.message || '请更新供应商凭据。';
        syncAuthMode();
        field('cookie').value = '';
        refocusCookie = true;
        return;
      }
      providerDialog.close(); form.reset();
      await refreshCloudProviders();
    }
  } catch (error) {
    $('providerFormStatus').textContent = error.message;
    refocusCookie = requiresCookieReauth({ session_status: error.code });
    if (error.diagnostics) diagnostics = { id: payload.id, ...error.diagnostics };
  }
  finally {
    $('providerFields').disabled = false; $('testCloudProvider').disabled = false;
    $('saveCloudProvider').disabled = false; $('closeProviderDialog').disabled = false;
    if (refocusCookie) field('cookie').focus();
    if (diagnostics) showDebugDiagnostics(diagnostics);
  }
}

async function refreshCloudProviders() {
  const [catalog, data] = await Promise.all([cloudRequest('/api/providers'), cloudRequest('/api/snapshot')]);
  cloudProviders = catalog.providers; cloudLoaded = true;
  normalize(data);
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
      <div><div class="provider-management-title"><strong>${esc(provider.name)}</strong><small>${provider.name === provider.id ? esc(provider.type) : esc(provider.id) + ' · ' + esc(provider.type)}</small></div>
      <div class="provider-manage-meta"><span class="provider-state ${status.state}">${esc(status.label)}</span>
      ${provider.session_error ? `<span class="cloud-error">${esc(provider.session_error)}</span>` : ''}
      <span>${provider.item_count} 条 · 每 ${provider.interval_minutes} 分钟</span>
      <span>上次成功：${provider.last_success ? esc(formatBeijingTime(provider.last_success)) : '尚无'}</span>
      ${provider.has_credentials ? '' : '<span>未保存凭据</span>'}
      <span>认证：${esc(authModeLabel(provider.auth_mode))}</span>
      ${provider.running ? '<span>采集中</span>' : ''}
      ${provider.error ? `<span class="cloud-error">${esc(provider.error)}${provider.last_success ? '；保留上次成功价格' : ''}</span>` : ''}</div></div>
      <div class="provider-manage-actions">
        <button type="button" data-cloud-action="collect" data-id="${esc(provider.id)}" ${disabled || provider.running || requiresCookieReauth(provider) ? 'disabled' : ''}>立即采集</button>
        <details class="provider-row-actions">
          <summary>更多操作</summary>
          <div class="provider-row-menu">
            <button type="button" data-cloud-action="edit" data-id="${esc(provider.id)}">编辑配置与凭据</button>
            ${requiresCookieReauth(provider) ? `<button type="button" data-cloud-action="cookie-reauth" data-id="${escAttr(provider.id)}">重新验证 Cookie</button>` : ''}
            <button type="button" data-cloud-action="logs" data-id="${escAttr(provider.id)}" ${provider.id ? '' : 'disabled title="旧数据缺少供应商标识"'}>查看日志</button>
            <button type="button" data-cloud-action="toggle" data-id="${esc(provider.id)}">${disabled ? '启用供应商' : '禁用供应商'}</button>
            <button type="button" class="danger" data-cloud-action="clear-offers" data-id="${esc(provider.id)}">清除全部报价</button>
            <button type="button" class="danger" data-cloud-action="delete" data-id="${esc(provider.id)}">清除供应商</button>
          </div>
        </details>
      </div></div>`;
  }).join('') : '<div class="setting-note">暂无供应商</div>';
  $('providerManagementList').querySelectorAll('[data-cloud-action]').forEach(button => {
    button.onclick = async () => {
      const id = button.dataset.id, action = button.dataset.cloudAction;
      const rowMenu = button.closest('.provider-row-actions');
      if (rowMenu) rowMenu.open = false;
      if (action === 'edit' || action === 'cookie-reauth') return openProviderEditor(id);
      if (action === 'toggle') { toggleProvider(id); cloudStatus('供应商状态已暂存，保存并发布后生效。'); return; }
      if (action === 'delete') { deleteProvider(id); cloudStatus('清除供应商操作需保存并发布后生效。'); return; }
      if (action === 'clear-offers') {
        if (!confirm(`确定清除供应商“${id}”的全部报价吗？清除后请重新采集。`)) return;
        button.disabled = true;
        try {
          const result = await adminProviderRequest(`/api/providers/${encodeURIComponent(id)}/clear-offers`, {});
          if (result.cleared !== true) throw new Error('服务器未确认清除报价');
          await refreshCloudProviders();
          cloudStatus(`已清除 ${result.item_count || 0} 条报价，请重新采集。`);
        } catch (error) { cloudStatus(error.message); }
        finally { button.disabled = false; }
        return;
      }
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
logsDialog.id = 'collectionLogsDialog';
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
logHubDialog.id = 'logHubDialog';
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
      <span><strong>${esc(provider.name)}</strong><small>${esc(authModeLabel(provider.auth_mode))} · 上次成功 ${provider.last_success ? esc(formatBeijingTime(provider.last_success)) : '尚无'}</small>${failure}</span>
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
let mappingSettings, mappingDraft = [], mappingEdit = -1, mappingDirty = false;

function renderMappingRows() {
  $('modelMappingsRows').innerHTML = mappingDraft.map((rule, index) => `
    <tr><td>${escText(rule.pattern)}</td><td>${escText(rule.official_name)}</td>
    <td><div class="model-mapping-actions"><button type="button" data-mapping-edit="${index}">编辑</button><button type="button" data-mapping-remove="${index}">删除</button></div></td></tr>
  `).join('') || '<tr><td colspan="3">暂无映射</td></tr>';
}

function resetMappingEntry() {
  mappingEdit = -1;
  $('modelMappingEntry').reset();
  $('applyModelMappingEntry').textContent = '添加映射';
  $('cancelModelMappingEdit').hidden = true;
}

function setMappingRule(rules, index, pattern, official_name) {
  pattern = pattern.trim();
  official_name = official_name.trim();
  if (!pattern || !official_name || official_name.includes('*')) throw new Error('请填写两侧名称，官方模型名不能包含 *。');
  if (rules.some((rule, i) => i !== index && rule.pattern === pattern)) throw new Error(`匹配模式已存在：${pattern}`);
  const next = [...rules];
  next[index < 0 ? next.length : index] = { pattern, official_name };
  return next;
}

if ($('editGlobalModelMappings')) $('editGlobalModelMappings').onclick = async () => {
  const button = $('editGlobalModelMappings');
  button.disabled = true;
  $('modelMappingsStatus').textContent = '正在读取全局设置…';
  try {
    mappingSettings = await cloudRequest('/api/settings');
    mappingDraft = [...(mappingSettings.model_mappings || [])];
    mappingDirty = false;
    resetMappingEntry();
    renderMappingRows();
    const conflicts = mappingSettings.legacy_model_mapping_conflicts || [];
    $('modelMappingsStatus').textContent = conflicts.length
      ? `旧供应商配置中有 ${conflicts.length} 个模式指向不同官方名称：${conflicts.join('、')}。请确认合并目标后再保存。`
      : '';
    modelMappingsDialog.showModal();
  } catch (error) {
    cloudStatus(`读取全局模型映射失败：${error.message}`);
  } finally {
    button.disabled = false;
  }
};
$('modelMappingsRows').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.mappingEdit !== undefined) {
    mappingEdit = Number(button.dataset.mappingEdit);
    const rule = mappingDraft[mappingEdit];
    $('modelMappingPattern').value = rule.pattern;
    $('modelMappingOfficial').value = rule.official_name;
    $('applyModelMappingEntry').textContent = '更新条目';
    $('cancelModelMappingEdit').hidden = false;
    $('modelMappingPattern').focus();
  } else if (button.dataset.mappingRemove !== undefined) {
    const index = Number(button.dataset.mappingRemove);
    mappingDraft.splice(index, 1);
    if (mappingEdit === index) resetMappingEntry();
    else if (mappingEdit > index) mappingEdit--;
    mappingDirty = true;
    renderMappingRows();
    $('modelMappingsStatus').textContent = '条目已删除，尚未保存。';
  }
};
$('cancelModelMappingEdit').onclick = resetMappingEntry;
$('modelMappingEntry').onsubmit = event => {
  event.preventDefault();
  try {
    mappingDraft = setMappingRule(mappingDraft, mappingEdit, $('modelMappingPattern').value, $('modelMappingOfficial').value);
    mappingDirty = true;
    resetMappingEntry();
    renderMappingRows();
    $('modelMappingsStatus').textContent = '条目已更新，尚未保存。';
    $('modelMappingPattern').focus();
  } catch (error) {
    $('modelMappingsStatus').textContent = error.message;
  }
};
const pendingMappingEntry = () => mappingEdit !== -1 || $('modelMappingPattern').value.trim() || $('modelMappingOfficial').value.trim();
function closeMappings() {
  if ($('saveModelMappings').disabled) return;
  if ((mappingDirty || pendingMappingEntry()) && !confirm('放弃未保存的映射更改？')) return;
  modelMappingsDialog.close();
}
$('closeModelMappings').onclick = $('cancelModelMappings').onclick = closeMappings;
modelMappingsDialog.addEventListener('cancel', event => { event.preventDefault(); closeMappings(); });
$('saveModelMappings').onclick = async () => {
  const save = $('saveModelMappings'), status = $('modelMappingsStatus');
  if (save.disabled) return;
  if (pendingMappingEntry()) {
    status.textContent = '请先添加或更新当前条目，或清空输入。';
    return;
  }
  try {
    const conflicts = mappingSettings.legacy_model_mapping_conflicts || [];
    if (conflicts.length && !confirm(`以下旧规则在不同供应商中指向不同名称：${conflicts.join('、')}。保存后将对所有供应商使用编辑框中的目标。仍要保存吗？`)) return;
    const payload = { ...mappingSettings, expectedVersion: mappingSettings.version || 0,
      model_mappings: mappingDraft, note: '更新全局模型映射' };
    save.disabled = true;
    $('modelMappingsRows').inert = $('modelMappingEntry').inert = true;
    status.textContent = '正在保存…';
    const result = await cloudRequest('/api/settings', 'PUT', payload);
    status.textContent = `已保存配置版本 v${result.version}；所有供应商将在下次成功采集时应用。`;
    mappingSettings = { ...payload, ...result, legacy_model_mapping_conflicts: [] };
    mappingDirty = false;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    save.disabled = false;
    $('modelMappingsRows').inert = $('modelMappingEntry').inert = false;
  }
};
$('loadProviderCredentials').onclick = async () => {
  const id = field('id').value;
  if (!field('id').readOnly) { $('providerFormStatus').textContent = '请先保存供应商后再读取凭据。'; return; }
  const button = $('loadProviderCredentials'); button.disabled = true;
  $('providerFields').disabled = true;
  $('testCloudProvider').disabled = true;
  $('saveCloudProvider').disabled = true;
  $('closeProviderDialog').disabled = true;
  try {
    const result = await adminProviderRequest(`/api/providers/${encodeURIComponent(id)}/credentials`, {});
    if (result.revision !== editedRevision) throw new Error('供应商配置已更新，请刷新页面后重新编辑。');
    const credentials = result.credentials || {};
    for (const name of ['email', 'username', 'password', 'token', 'cookie']) field(name).value = credentials[name] || '';
    if (field('user_id')) field('user_id').value = credentials.user_id || '';
    $('providerFormStatus').textContent = '已载入凭据；保存时留空项目会保留当前值。';
  } catch (error) { $('providerFormStatus').textContent = error.message; }
  finally {
    button.disabled = false;
    $('providerFields').disabled = false;
    $('testCloudProvider').disabled = false;
    $('saveCloudProvider').disabled = false;
    $('closeProviderDialog').disabled = false;
  }
};
$('testCloudProvider').onclick = () => formAction(false);
form.onsubmit = event => { event.preventDefault(); void formAction(true); };
field('type').onchange = syncTypeFromField;
void refreshCloudProviders().catch(error => {
  cloudStatus('云端供应商读取失败：' + error.message);
  $('providerManagementList').innerHTML = '<button id="retryCloudProviders" type="button">重新读取</button>';
  $('retryCloudProviders').onclick = () => { void refreshCloudProviders().catch(error => cloudStatus(error.message)); };
});
