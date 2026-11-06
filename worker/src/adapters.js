import { authMode } from "./credentials.js";

const rounded = value => Math.round(value * 10000) / 10000;
const modelName = model => String(model.name || model.model || model.id || model.display_name || "").trim();
const usableNumber = value => typeof value === "number" && Number.isFinite(value) && value >= 0;

function peakActive(group, now) {
  const parts = value => /^\d{2}:\d{2}$/.test(value || "") ? value.split(":").map(Number) : null;
  const start = parts(group.peak_start), end = parts(group.peak_end);
  if (!group.peak_rate_enabled || !start || !end || [...start, ...end].some(n => n < 0) ||
      start[0] > 23 || end[0] > 23 || start[1] > 59 || end[1] > 59) return false;
  const begin = start[0] * 60 + start[1], finish = end[0] * 60 + end[1];
  const time = new Date(now.getTime() + 8 * 3600000);
  const minute = time.getUTCHours() * 60 + time.getUTCMinutes();
  return begin < finish && minute >= begin && minute < finish;
}

export function parseSub2API(id, payload, config = {}, now = new Date()) {
  if ((payload.code !== undefined && payload.code !== 0) || payload.success === false || !Array.isArray(payload.data)) {
    throw new Error("Sub2API 未返回有效渠道列表");
  }
  const items = [];
  for (const channel of payload.data) {
    if (channel.status && channel.status.toLowerCase() !== "active") continue;
    for (const platform of channel.platforms || []) {
      for (const group of platform.groups || []) {
        if (group.platform && platform.platform && group.platform.trim().toLowerCase() !== platform.platform.trim().toLowerCase()) continue;
        const models = group.supported_models?.length ? group.supported_models :
          group.models?.length ? group.models : platform.supported_models || [];
        for (const model of models) {
          if (!modelName(model) || !model.pricing) continue;
          const p = model.pricing, mode = p.billing_mode || "token";
          const baseRate = group.rate_multiplier || 1, rate = group.user_rate_multiplier ?? baseRate;
          const peak = mode === "token" && peakActive(group, now) ? group.peak_rate_multiplier || 1 : 1;
          if (!usableNumber(rate) || !usableNumber(peak)) throw new Error("Sub2API 分组倍率无效");
          const item = {
            provider: id, channel: String(channel.name || "").trim(), group: String(group.name || "").trim(),
            model: modelName(model), billing_mode: mode, rate_multiplier: rate,
            base_rate_multiplier: baseRate, user_rate_multiplier: group.user_rate_multiplier,
            effective_rate_multiplier: rate * peak, input_price: null, output_price: null, per_request_price: null,
            peak_enabled: Boolean(group.peak_rate_enabled), peak_multiplier: String(group.peak_rate_multiplier || 0),
            peak_start: group.peak_start || "", peak_end: group.peak_end || "", intervals: p.intervals?.length || 0
          };
          if (mode === "token") {
            if (!usableNumber(p.input_price) || !usableNumber(p.output_price)) throw new Error("Sub2API Token 价格无效");
            item.input_price = rounded(p.input_price * rate * peak * 1e6);
            item.output_price = rounded(p.output_price * rate * peak * 1e6);
          } else if (mode === "per_request" || (mode === "image" && config.allow_image)) {
            const price = mode === "image" ? p.per_request_price || p.image_output_price || p.image_input_price : p.per_request_price;
            if (!usableNumber(price)) throw new Error("Sub2API 按次价格无效");
            item.per_request_price = rounded(price * rate);
          } else continue;
          items.push(item);
        }
      }
    }
  }
  return items;
}

export function parseNewAPI(id, pricing, groups, allowedModels) {
  if (!pricing.success || !Array.isArray(pricing.data) || !groups || typeof groups !== "object" || Array.isArray(groups)) {
    throw new Error("New API 定价或分组结构无效");
  }
  if (allowedModels !== undefined && !Array.isArray(allowedModels)) throw new Error("New API 模型列表无效");
  const allowed = allowedModels === undefined ? null : new Set(allowedModels.map(String));
  const items = [];
  for (const model of pricing.data) {
    const name = String(model.model_name || "").trim();
    if (!name || (allowed && !allowed.has(name))) continue;
    for (const [group, value] of Object.entries(groups)) {
      if (model.enable_group?.length && !model.enable_group.includes(group)) continue;
      const rate = Number(value?.ratio ?? pricing.group_ratio?.[group]);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      const item = {
        provider: id, channel: id, group, model: name, rate_multiplier: rate,
        base_rate_multiplier: 1, effective_rate_multiplier: rate, peak_multiplier: "1",
        input_price: null, output_price: null, per_request_price: null, peak_enabled: false, intervals: 0
      };
      if (model.quota_type === 1 || model.model_price > 0) {
        if (!usableNumber(model.model_price)) throw new Error("New API 按次价格无效");
        item.billing_mode = "per_request"; item.per_request_price = rounded(model.model_price * rate);
      } else {
        if (!usableNumber(model.model_ratio) || !usableNumber(model.completion_ratio ?? 1)) throw new Error("New API Token 倍率无效");
        item.billing_mode = "token"; item.input_price = rounded(model.model_ratio * 2 * rate);
        item.output_price = rounded(model.model_ratio * 2 * (model.completion_ratio || 1) * rate);
      }
      items.push(item);
    }
  }
  return items;
}

export function governanceSeries(value) {
  const name = String(value || "").replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim().toLowerCase().replace(/[\s_\-\u2010-\u2015\u2212]+/g, "-");
  const gpt = name.match(/^gpt-?(\d+)(?:[.-](\d+))?-(luna|terra|sol|astra)(?:-|$)/);
  return gpt ? `gpt-${gpt[1]}${gpt[2] ? "." + gpt[2] : ""}-${gpt[3]}` :
    name.replace(/-(thinking|reasoning|reason|coder|coding|code|chat|instruct|preview|latest|fast|flash|pro|plus|mini|small|large|medium|turbo|sol|terra|astra)$/, "");
}

export function applyGovernance(current, previous = []) {
  const key = item => `${governanceSeries(item.model)}|${String(item.group || "").trim().toLowerCase()}`;
  const old = new Map(previous.map(item => [key(item), item]));
  const seen = new Set(current.map(key));
  const result = current.map(item => ({
    ...item, ignored: Boolean(old.get(key(item))?.ignored), missing_successes: 0, suspected_expired: false
  }));
  for (const [id, item] of old) {
    if (seen.has(id)) continue;
    const count = (item.missing_successes || 0) + 1;
    result.push({ ...item, missing_successes: count, suspected_expired: count >= 3 });
  }
  return result;
}

// Never include upstream response bodies or supplied credentials in errors.
async function readJSON(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`上游 HTTP ${response.status}${response.headers.get("cf-mitigated") === "challenge" ? "（Cloudflare 验证）" : ""}`);
  }
  const reader = response.body.getReader();
  const chunks = []; let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 4 * 1024 * 1024) { await reader.cancel(); throw new Error("上游响应超过 4 MB"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("上游响应不是有效 JSON"); }
}

function authError(status, message) {
  return Object.assign(new Error(message), { status });
}

export async function collect(config, credentials, fetcher = fetch, onCredentials = async () => {}) {
  const base = config.base_url.replace(/\/$/, "");
  const mode = authMode(config, credentials);
  const headers = new Headers({ Accept: "application/json", ...config.headers });
  if (credentials.cookie) headers.set("Cookie", credentials.cookie);
  const request = async (path, body) => {
    const options = { headers, signal: AbortSignal.timeout(12000), redirect: "manual" };
    if (body) { options.method = "POST"; options.body = JSON.stringify(body); headers.set("Content-Type", "application/json"); }
    let response;
    try { response = await fetcher(base + path, options); }
    catch (error) {
      console.warn(JSON.stringify({ event: "upstream_fetch_failed", host: new URL(base).host, name: error.name, message: error.message }));
      throw new Error("上游连接失败或请求超时");
    }
    const cookies = response.headers.getSetCookie?.() || [];
    if (cookies.length) {
      const merged = new Map((headers.get("Cookie") || "").split(/;\s*/).filter(Boolean).map(pair => {
        const index = pair.indexOf("="); return [pair.slice(0, index), pair.slice(index + 1)];
      }));
      for (const cookie of cookies) {
        const pair = cookie.split(";")[0], index = pair.indexOf("=");
        if (index > 0) merged.set(pair.slice(0, index), pair.slice(index + 1));
      }
      headers.set("Cookie", [...merged].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    return readJSON(response);
  };
  if (config.type === "sub2api") {
    if (mode === "jwt") {
      if (!credentials.token) throw authError(401, "Sub2API 尚未配置访问 JWT");
      headers.set("Authorization", `Bearer ${credentials.token}`);
      try { return parseSub2API(config.id, await request(config.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai"), config); }
      catch (error) {
        if (/HTTP 401/.test(error.message)) throw authError(401, "Sub2API 访问 JWT 已失效，请更新凭据");
        throw error;
      }
    }
    if (mode !== "password") throw authError(401, "Sub2API 尚未配置登录凭据");
    if (!credentials.email || !credentials.password) throw authError(401, "Sub2API 登录邮箱或密码未配置");
    let token = credentials.token, expiresAt = Number(credentials.expires_at || 0);
    headers.set("Origin", config.origin || base);
    headers.set("Referer", (config.origin || base) + "/login");
    const savePair = async pair => {
      const access = pair.access_token || pair.token || pair.data?.access_token || pair.data?.token;
      const refresh = pair.refresh_token || pair.data?.refresh_token;
      const expires = Number(pair.expires_in || pair.data?.expires_in || 0);
      if (!access) throw authError(401, "Sub2API 登录未返回访问令牌");
      const next = { token: access, refresh_token: refresh || credentials.refresh_token || "",
        expires_at: expires ? Date.now() + expires * 1000 : 0 };
      Object.assign(credentials, next);
      token = access;
      expiresAt = next.expires_at;
      await onCredentials(next);
      return access;
    };
    const login = async () => {
      headers.delete("Authorization");
      return savePair(await request("/api/v1/auth/login", { email: credentials.email, password: credentials.password }));
    };
    const refresh = async () => {
      if (!credentials.refresh_token) return false;
      headers.delete("Authorization");
      try { await savePair(await request("/api/v1/auth/refresh", { refresh_token: credentials.refresh_token })); return true; }
      catch (error) {
        if (/HTTP (400|401|403)/.test(error.message)) return false;
        throw error;
      }
    };
    if (!token || (expiresAt && expiresAt <= Date.now() + 60000)) {
      if (!await refresh()) await login();
    }
    headers.set("Authorization", `Bearer ${token}`);
    let payload;
      try { payload = await request(config.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai"); }
    catch (error) {
      if (!/HTTP 401/.test(error.message)) throw error;
      if (!await refresh()) await login();
      headers.set("Authorization", `Bearer ${token}`);
      payload = await request(config.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai");
    }
    return parseSub2API(config.id, payload, config);
  }
  if (mode === "pat" && !credentials.token) throw authError(401, "New API 个人访问令牌未配置");
  if (mode === "password" && (!credentials.username || !credentials.password)) throw authError(401, "New API 登录账号或密码未配置");
  if (!["pat", "password"].includes(mode)) throw authError(401, "New API 尚未配置认证凭据");
  let token = credentials.token, userID = credentials.user_id;
  const login = async () => {
    const payload = await request("/api/user/login", { username: credentials.username, password: credentials.password });
    if (!payload.success) throw new Error("New API 登录失败");
    token = payload.data?.access_token || payload.data?.token; userID ||= String(payload.data?.user?.id || "");
    if (!token) throw new Error("New API 登录未返回访问令牌");
  };
  const fetchAuthenticated = async () => {
    headers.set("Authorization", `Bearer ${token}`);
    if (userID) headers.set("New-Api-User", userID);
    const groups = await request("/api/user/self/groups");
    const pricing = await request("/api/pricing");
    const models = await request("/api/user/models");
    if (!groups.success || !models.success) throw new Error("New API 分组或模型接口返回失败");
    return parseNewAPI(config.id, pricing, groups.data, models.data);
  };
  try {
    if (mode === "password") { token = ""; await login(); }
    return await fetchAuthenticated();
  } catch (error) {
    if (!/HTTP (401|403)/.test(error.message)) throw error;
    if (mode === "pat") throw authError(401, "New API 个人访问令牌已失效或权限不足，请更新令牌");
    throw authError(401, "New API 账号密码认证失败，请检查账号或权限");
  }
}
