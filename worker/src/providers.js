import { collect, applyGovernance } from "./adapters.js";
import { seal, unseal, mergeCredentials, authMode } from "./credentials.js";
import { readSettings, policies } from "./storage.js";

function debugMessage(entry) {
  const fields = Object.entries(entry).filter(([key]) => !["level", "trace_id", "provider"].includes(key))
    .map(([key, value]) => `${key}=${typeof value === "boolean" ? (value ? "true" : "false") : String(value)}`);
  return [`[debug] ${entry.event}`, ...fields].join(" · ");
}

export function validateConfig(value, id, credentials = {}) {
  if (!value || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id || "")) throw new Error("供应商标识仅支持小写字母、数字、下划线和连字符");
  if (!["sub2api", "newapi"].includes(value.type)) throw new Error("请选择 Sub2API 或 New API");
  const url = new URL(value.base_url);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      !url.hostname.includes(".") || /(^localhost$|\.local$|\.internal$|^\d+\.\d+\.\d+\.\d+$|:)/i.test(url.hostname)) {
    throw new Error("站点地址必须是公开 HTTPS 域名，不含路径或凭据");
  }
  const interval = Number(value.interval_minutes ?? 360);
  if (!Number.isInteger(interval) || interval < 15 || interval > 10080) throw new Error("采集周期必须为 15 至 10080 分钟");
  const path = value.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai";
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.length > 1000) throw new Error("渠道接口路径无效");
  const headers = value.headers || {};
  if (typeof headers !== "object" || Array.isArray(headers) || Object.keys(headers).length > 20) throw new Error("高级请求头格式无效");
  for (const [key, val] of Object.entries(headers)) {
    if (!/^[a-z0-9-]+$/i.test(key) || typeof val !== "string" || val.length > 1000 || /[\r\n]/.test(val) ||
        /^(authorization|cookie|host|content-length|new-api-user)$/i.test(key)) throw new Error("请求头无效，令牌和 Cookie 请填入凭据字段");
  }
  let origin = "";
  if (value.origin) {
    const parsed = new URL(value.origin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error("登录来源必须是 HTTPS 域名");
    origin = parsed.origin;
  }
  const name = String(value.name || id).trim();
  if (!name || name.length > 100) throw new Error("供应商名称必须为 1 至 100 字符");
  const mode = authMode({ type: value.type }, credentials);
  if (value.type === "sub2api" && mode === "none") throw new Error("Sub2API 尚未配置登录凭据");
  if (value.type === "newapi" && mode === "none") throw new Error("New API 尚未配置个人访问令牌或账号密码");
  if (value.type === "newapi" && value.auth_mode && value.auth_mode !== mode) throw new Error("New API 认证方式与已保存凭据不一致");
  return { id, name, type: value.type, auth_mode: value.type === "newapi" && value.auth_mode ? value.auth_mode : mode,
    base_url: url.origin, available_path: path,
    allow_image: Boolean(value.allow_image), interval_minutes: interval, headers, origin };
}

export function safeProvider(row, settings) {
  const config = JSON.parse(row.config), result = JSON.parse(row.result), policy = policies(settings, row.id);
  return { ...config, auth_mode: authMode(config, {}), revision: row.revision, has_credentials: Boolean(row.credentials),
    enabled: !policy.disabled, deleted: policy.deleted, status: policy.disabled ? "disabled" : result.status,
    last_attempt: result.fetched_at || null, last_success: result.data_fetched_at || null,
    error: result.error || "", item_count: result.items?.length || 0,
    running: row.lease_until > Date.now(), next_run: row.next_run ? new Date(row.next_run).toISOString() : null };
}

export async function reconcileAuthModes(env) {
  const { results } = await env.DB.prepare("SELECT id, config, credentials FROM providers").all();
  let changed = 0;
  for (const row of results) {
    const config = JSON.parse(row.config);
    if (["password", "pat", "jwt"].includes(config.auth_mode)) continue;
    const credentials = await unseal(row.credentials, env.CREDENTIALS_KEY);
    const mode = authMode(config, credentials);
    if (mode === "none") continue;
    const update = await env.DB.prepare("UPDATE providers SET config = ?, revision = revision + 1 WHERE id = ? AND config = ?")
      .bind(JSON.stringify({ ...config, auth_mode: mode }), row.id, row.config).run();
    changed += Number(update.meta.changes || 0);
  }
  return changed;
}

export async function snapshot(env) {
  const settings = await readSettings(env);
  const { results } = await env.DB.prepare("SELECT * FROM providers ORDER BY id").all();
  const providers = Object.create(null); let latest = "";
  for (const row of results) {
    const policy = policies(settings, row.id);
    if (policy.deleted) continue;
    const config = JSON.parse(row.config), result = JSON.parse(row.result);
    if (result.fetched_at > latest) latest = result.fetched_at;
    providers[row.id] = { ...result, display_name: config.name, status: policy.disabled ? "disabled" : result.status,
      items: policy.disabled ? [] : result.items || [] };
  }
  return { generated_at: latest || null, providers, source: "cloudflare-d1" };
}

export async function collectProvider(env, id, force = false) {
  const settings = await readSettings(env), policy = policies(settings, id);
  if (policy.deleted || policy.disabled) throw Object.assign(new Error("供应商已禁用或删除"), { status: 409 });
  const now = Date.now(), lease = crypto.randomUUID();
  const acquired = await env.DB.prepare(
    "UPDATE providers SET lease_until = ?, lease_token = ? WHERE id = ? AND lease_until < ? AND (? = 1 OR next_run <= ?)")
    .bind(now + 180000, lease, id, now, force ? 1 : 0, now).run();
  if (!acquired.meta.changes) throw Object.assign(new Error("供应商正在采集或尚未到采集时间"), { status: 409 });
  const row = await env.DB.prepare("SELECT * FROM providers WHERE id = ?").bind(id).first();
  const config = JSON.parse(row.config), previous = JSON.parse(row.result);
  const started = new Date(now).toISOString(); let result, refreshed = false;
  const debugEvents = []; let traceID = "";
  try {
    const credentials = await unseal(row.credentials, env.CREDENTIALS_KEY);
    const items = await collect(config, credentials, fetch, async updated => {
      await env.DB.prepare("UPDATE providers SET credentials = ? WHERE id = ? AND revision = ?")
        .bind(await seal({ ...credentials, ...updated }, env.CREDENTIALS_KEY), id, row.revision).run();
      refreshed = true;
    }, event => {
      traceID ||= event.trace_id || "";
      if (debugEvents.length < 100) debugEvents.push(event);
    });
    result = { status: "success", fetched_at: started, data_fetched_at: started,
      auth_mode: config.auth_mode, items: applyGovernance(items, previous.items || []) };
  } catch (error) {
    if (!debugEvents.length) debugEvents.push({ level: "debug", event: "collection_exception",
      trace_id: "", provider: id, error_type: error.name || "Error", message: error.message });
    result = { ...previous, status: "failed", fetched_at: started, error: error.message,
      data_fetched_at: previous.data_fetched_at || (previous.status === "success" ? previous.fetched_at : null), items: previous.items || [] };
  }
  // A changed provider or an expired lease must never receive a stale result.
  const update = await env.DB.prepare(
    "UPDATE providers SET result = ?, next_run = ?, lease_until = 0, lease_token = NULL, revision = revision + ? WHERE id = ? AND revision = ? AND lease_token = ?")
    .bind(JSON.stringify(result), Date.now() + config.interval_minutes * 60000, refreshed ? 1 : 0, id, row.revision, lease).run();
  if (update.meta.changes) {
    const debugDetail = debugEvents.length ? JSON.stringify({ trace_id: traceID, events: debugEvents }) : "";
    const detail = JSON.stringify({ kind: "run", message: result.error || `${result.items.length} 条价格`,
      trace_id: traceID, debug: debugDetail });
    const diagnosticDetails = debugEvents.map((entry, index) => ({
      detail: JSON.stringify({
      kind: "debug", message: debugMessage(entry), trace_id: entry.trace_id || traceID,
      debug: JSON.stringify({ events: [entry] }), sequence: index
      }), traceID: entry.trace_id || traceID
    }));
    const status = result.status.replace(/'/g, "''");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO collection_logs (provider_id, status, detail, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, result.status, detail, started),
      ...diagnosticDetails.map(entry => env.DB.prepare(
        "INSERT INTO collection_logs (provider_id, status, detail, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, "debug", entry.detail, started)),
      env.DB.prepare(`DELETE FROM collection_logs WHERE provider_id = ? AND status IN ('${status}', 'debug') AND id NOT IN (SELECT id FROM collection_logs WHERE provider_id = ? ORDER BY id DESC LIMIT 200)`).bind(id, id)
    ]);
  }
  return { status: result.status, error: result.error, item_count: result.items.length,
    trace_id: traceID, debug: debugEvents, discarded: !update.meta.changes };
}

export async function scheduledCollection(env) {
  const settings = await readSettings(env);
  const { results } = await env.DB.prepare("SELECT id FROM providers WHERE next_run <= ? AND lease_until < ? ORDER BY next_run")
    .bind(Date.now(), Date.now()).all();
  let count = 0;
  for (const row of results) {
    const policy = policies(settings, row.id);
    if (policy.deleted || policy.disabled) continue;
    if (++count > 4) break;
    try { await collectProvider(env, row.id); }
    catch (error) { console.error(JSON.stringify({ event: "collection_error", provider: row.id, message: error.message })); }
  }
}

export async function providerAPI(request, env, url) {
  if (!env.DB) throw Object.assign(new Error("D1 数据库尚未配置"), { status: 503 });
  const json = async () => {
    if (Number(request.headers.get("Content-Length")) > 32768) throw new Error("请求内容过长");
    const text = await request.text();
    if (text.length > 32768) throw new Error("请求内容过长");
    try { return JSON.parse(text); } catch { throw new Error("请求不是有效 JSON"); }
  };
  const settings = await readSettings(env);
  if (url.pathname === "/api/snapshot" && request.method === "GET") return snapshot(env);
  if (url.pathname === "/api/providers" && request.method === "GET") {
    await reconcileAuthModes(env);
    const { results } = await env.DB.prepare("SELECT * FROM providers ORDER BY id").all();
    return { providers: results.map(row => safeProvider(row, settings)).filter(row => !row.deleted) };
  }
  const match = url.pathname.match(/^\/api\/providers\/([a-z0-9_-]+)(?:\/(test|collect|logs))?$/);
  if (!match) return undefined;
  const [, id, action] = match;
  const row = await env.DB.prepare("SELECT * FROM providers WHERE id = ?").bind(id).first();
  if (action === "logs" && request.method === "GET") {
    if (!row) throw Object.assign(new Error("供应商不存在，请先保存供应商配置"), { status: 404 });
    const { results: runs } = await env.DB.prepare(
      "SELECT status, detail, created_at FROM collection_logs WHERE provider_id = ? AND status IN ('success', 'failed') ORDER BY id DESC LIMIT 30")
      .bind(id).all();
    const { results: diagnostics } = await env.DB.prepare(
      "SELECT status, detail, created_at FROM collection_logs WHERE provider_id = ? AND status = 'debug' ORDER BY id DESC LIMIT 400")
      .bind(id).all();
    return { logs: mergeProviderLogs(runs, diagnostics) };
  }
  if (action === "collect" && request.method === "POST") {
    if (!row) throw Object.assign(new Error("供应商不存在"), { status: 404 });
    return collectProvider(env, id, true);
  }
  if (action === "test" && request.method === "POST") {
    const input = await json();
    const previous = row && !input.clear_credentials ? await unseal(row.credentials, env.CREDENTIALS_KEY) : {};
    const credentials = mergeCredentials(previous, input.credentials);
    const config = validateConfig(input, id, credentials);
    const debug = []; let traceID = "";
    try {
      const items = await collect(config, credentials, fetch, async () => {}, event => {
        traceID ||= event.trace_id || "";
        if (debug.length < 100) debug.push(event);
      });
      return { item_count: items.length, auth_mode: config.auth_mode, trace_id: traceID,
        sample: items.slice(0, 5).map(item => item.model), debug };
    } catch (error) {
      error.diagnostics = { trace_id: traceID, debug };
      throw error;
    }
  }
  if (!action && request.method === "PUT") {
    const input = await json();
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision !== (row?.revision || 0)) {
      throw Object.assign(new Error("供应商配置已更新，请刷新后重试"), { status: 409 });
    }
    if (policies(settings, id).deleted) throw Object.assign(new Error("该标识已删除，请更换标识或先回滚配置"), { status: 409 });
    const previous = row && !input.clear_credentials ? await unseal(row.credentials, env.CREDENTIALS_KEY) : {};
    const credentials = mergeCredentials(previous, input.credentials);
    const config = validateConfig(input, id, credentials);
    const encrypted = Object.keys(credentials).length ? await seal(credentials, env.CREDENTIALS_KEY) : null;
    const now = new Date().toISOString(); let update;
    if (row) {
      update = await env.DB.prepare(
        "UPDATE providers SET config = ?, credentials = ?, revision = revision + 1, updated_at = ?, next_run = 0, lease_until = 0, lease_token = NULL WHERE id = ? AND revision = ?")
        .bind(JSON.stringify(config), encrypted, now, id, input.expectedRevision).run();
    } else {
      update = await env.DB.prepare("INSERT OR IGNORE INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
        .bind(id, JSON.stringify(config), encrypted, now).run();
    }
    if (!update.meta.changes) throw Object.assign(new Error("供应商配置冲突，请刷新后重试"), { status: 409 });
    return { id, revision: input.expectedRevision + 1 };
  }
  return undefined;
}

export function mergeProviderLogs(runs, diagnostics) {
  const byTrace = new Map();
  for (const item of diagnostics) {
    let detail;
    try { detail = JSON.parse(item.detail); } catch { continue; }
    const trace = detail.trace_id || "";
    if (!byTrace.has(trace)) byTrace.set(trace, []);
    let packet = detail.debug;
    if (typeof packet === "string") {
      try { packet = JSON.parse(packet); } catch { packet = []; }
    }
    const events = Array.isArray(packet) ? packet : packet?.events || [];
    byTrace.get(trace).push(...events);
  }
  return runs.map(run => {
    try {
      const detail = JSON.parse(run.detail);
      if (detail && typeof detail === "object") {
        return { ...run, detail: JSON.stringify({ ...detail, debug: JSON.stringify({
          trace_id: detail.trace_id || "", events: byTrace.get(detail.trace_id || "") || []
        }) }) };
      }
    } catch {}
    return run;
  });
}
