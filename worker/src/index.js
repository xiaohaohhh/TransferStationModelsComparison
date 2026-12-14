import { settingsStore } from "./storage.js";
import { providerAPI, scheduledCollection } from "./providers.js";
import { cheapest } from "./cheapest.js";
import { normalizeRuleText } from "./model-series.js";
import { validateModelMappings } from "./model-mappings.js";

const CONFIG_KEY = "published";
const ALLOWED_ORIGINS = new Set([
  "https://zzzmodule.xhxh.indevs.in",
  "https://transfer-station-models-comparison.pages.dev"
]);

function response(body, status, origin, cache = "no-store") {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": cache,
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "vary": "Origin"
  }});
}

async function rateLimited(env, request) {
  const address = request.headers.get("CF-Connecting-IP") || "unknown";
  const bucket = Math.floor(Date.now() / 60_000);
  const key = `rate:${bucket}:${address}`;
  const count = Number(await env.SETTINGS.get(key) || 0);
  await env.SETTINGS.put(key, String(count + 1), { expirationTtl: 120 });
  return count >= 8;
}

function validConfig(value) {
  const validRuleText = text => typeof text === "string" && text.trim().length > 0 &&
    text.length <= 200 && Boolean(normalizeRuleText(text));
  const validRuleId = text => typeof text === "string" && text.trim().length > 0 &&
    text.length <= 100 && Boolean(normalizeRuleText(text));
  const validRuleProvider = text => typeof text === "string" && text.trim().length > 0 &&
    text.length <= 100 && Boolean(normalizeRuleText(text));
  const legacyRuleKeys = new Set(["id", "provider", "kind", "values"]);
  const expandedRuleKeys = new Set(["id", "provider", "models", "groups"]);
  const hasExactKeys = (rule, keys) => {
    const actualKeys = Object.keys(rule);
    return actualKeys.length === keys.size && actualKeys.every(key => keys.has(key));
  };
  const validRuleValues = values => Array.isArray(values) && values.length <= 200 &&
    values.every(validRuleText);
  const ids = new Set();
  const modelMappings = normalizedModelMappings(value?.model_mappings);
  return value && Number.isInteger(value.expectedVersion) && value.expectedVersion >= 0 &&
    Array.isArray(value.hiddenModels) && value.hiddenModels.length <= 5000 &&
    ["maker", "mode", "provider"].includes(value.group) &&
    Array.isArray(value.ignoreRules) && value.ignoreRules.length <= 2000 &&
    value.ignoreRules.every(rule => {
      if (!rule || typeof rule !== "object" || !validRuleId(rule.id) ||
          ids.has(rule.id) || !validRuleProvider(rule.provider)) return false;
      if (hasExactKeys(rule, legacyRuleKeys)) {
        if (!["series", "group"].includes(rule.kind) || !validRuleValues(rule.values) ||
            rule.values.length < 1) return false;
      } else if (hasExactKeys(rule, expandedRuleKeys)) {
        if (!validRuleValues(rule.models) || !validRuleValues(rule.groups) ||
            rule.models.length + rule.groups.length < 1) return false;
      } else {
        return false;
      }
      ids.add(rule.id);
      return true;
    }) &&
    validProviderList(value.disabledProviders) &&
    validProviderList(value.deletedProviders) &&
    modelMappings !== null &&
    (value.note == null || typeof value.note === "string");
}

function normalizedModelMappings(value) {
  if (value === undefined) return undefined;
  try { return validateModelMappings(value); } catch { return null; }
}

function validProviderList(value) {
  return value === undefined || (Array.isArray(value) && value.length <= 200 &&
    value.every(provider => typeof provider === "string" && provider.trim().length > 0 && provider.length <= 100));
}

function normalizedProviderList(value) {
  return [...new Set((value || []).map(provider => provider.trim()))];
}

async function legacyModelMappings(env) {
  if (!env.DB) return { mappings: [], conflicts: [] };
  const { results } = await env.DB.prepare("SELECT config FROM providers ORDER BY id").all();
  const mappings = new Map(), conflicts = new Set();
  for (const row of results) {
    const config = JSON.parse(row.config);
    let rules;
    try { rules = validateModelMappings(config.model_mappings); } catch { continue; }
    for (const rule of rules) {
      const previous = mappings.get(rule.pattern);
      if (previous && previous.official_name !== rule.official_name) conflicts.add(rule.pattern);
      else if (!previous) mappings.set(rule.pattern, rule);
    }
  }
  return { mappings: [...mappings.values()], conflicts: [...conflicts] };
}

function beijingNow() {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  }).format(new Date()).replace(/\//g, "-");
}

function snapshotOf(value, note) {
  const snapshot = { version: value.version || 0, publishedAt: value.publishedAt || beijingNow(),
    note, hiddenModels: value.hiddenModels || [], group: value.group || "maker",
    ignoreRules: value.ignoreRules || [], disabledProviders: value.disabledProviders || [],
    deletedProviders: value.deletedProviders || [], model_mappings: value.model_mappings || [],
    expiredHistory: value.expiredHistory || [] };
  return snapshot;
}

const settingsHandler = {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.has(origin)) return new Response("Forbidden", { status: 403 });
    const cors = { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type", "access-control-max-age": "86400", "vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
      if (url.pathname === "/api/settings" && request.method === "GET") {
      const value = await env.SETTINGS.get(CONFIG_KEY, "json");
      const { history, ...published } = value || { version: 0, publishedAt: null, note: "", hiddenModels: [],
        group: "maker", ignoreRules: [], disabledProviders: [], deletedProviders: [], expiredHistory: [] };
      const legacy = published.model_mappings === undefined ? await legacyModelMappings(env) : null;
      const settings = { ...published, legacy_model_mapping_conflicts: legacy?.conflicts || [],
        disabledProviders: published.disabledProviders || [], deletedProviders: published.deletedProviders || [] };
      if (Array.isArray(published.model_mappings)) settings.model_mappings = published.model_mappings;
      else if (legacy.mappings.length) settings.model_mappings = legacy.mappings;
      return response(settings, 200, origin);
    }
    if (url.pathname === "/api/settings" && request.method === "PUT") {
      let incoming;
      try { incoming = await request.json(); } catch { return response({ error: "invalid request" }, 400, origin); }
      if (!validConfig(incoming)) return response({ error: "invalid request" }, 400, origin);
      const current = await env.SETTINGS.get(CONFIG_KEY, "json") || { version: 0, history: [] };
      if (incoming.expectedVersion !== current.version) return response({ error: "version conflict", version: current.version }, 409, origin);
      const modelMappings = normalizedModelMappings(incoming.model_mappings);
      const effectiveMappings = modelMappings === undefined ? current.model_mappings : modelMappings;
      const history = [snapshotOf(current, current.note || "previous version"), ...(current.history || [])].slice(0, 10);
      const published = { version: current.version + 1, publishedAt: beijingNow(), note: (incoming.note || "").slice(0, 200),
        hiddenModels: incoming.hiddenModels, group: incoming.group, ignoreRules: incoming.ignoreRules,
        model_mappings: effectiveMappings,
        disabledProviders: normalizedProviderList(incoming.disabledProviders),
        deletedProviders: normalizedProviderList(incoming.deletedProviders),
        expiredHistory: incoming.expiredHistory || [], history };
      const check = await env.SETTINGS.get(CONFIG_KEY, "json");
      if ((check?.version || 0) !== current.version) return response({ error: "version conflict", version: check.version }, 409, origin);
      await env.SETTINGS.put(CONFIG_KEY, JSON.stringify(published));
      return response({ version: published.version, publishedAt: published.publishedAt }, 200, origin);
    }
    if (url.pathname === "/api/history" && request.method === "GET") {
      const value = await env.SETTINGS.get(CONFIG_KEY, "json");
      return response({ version: value?.version || 0, history: value?.history || [] }, 200, origin);
    }
    if (url.pathname === "/api/history" && request.method === "DELETE") {
      let incoming;
      try { incoming = await request.json(); } catch { return response({ error: "invalid request" }, 400, origin); }
      const current = await env.SETTINGS.get(CONFIG_KEY, "json") || { version: 0, history: [] };
      const version = Number(incoming.version);
      if (!Number.isInteger(version) || version < 0) return response({ error: "invalid version" }, 400, origin);
      const history = (current.history || []).filter(item => item.version !== version);
      if (history.length === (current.history || []).length) return response({ error: "version unavailable" }, 404, origin);
      await env.SETTINGS.put(CONFIG_KEY, JSON.stringify({ ...current, history }));
      return response({ version: current.version, deleted: version }, 200, origin);
    }
    if (url.pathname === "/api/rollback" && request.method === "PUT") {
      let incoming;
      try { incoming = await request.json(); } catch { return response({ error: "invalid request" }, 400, origin); }
      const current = await env.SETTINGS.get(CONFIG_KEY, "json") || { version: 0, history: [] };
      if (incoming.expectedVersion !== current.version) return response({ error: "version conflict", version: current.version }, 409, origin);
      const target = (current.history || []).find(item => item.version === incoming.version);
      if (!target) return response({ error: "version unavailable" }, 404, origin);
      const history = [snapshotOf(current, "before rollback"), ...(current.history || [])].slice(0, 10);
      const published = { ...target, version: current.version + 1, publishedAt: beijingNow(), note: `rollback to ${target.version}`,
        disabledProviders: target.disabledProviders || [], deletedProviders: target.deletedProviders || [],
        model_mappings: target.model_mappings || [], history };
      await env.SETTINGS.put(CONFIG_KEY, JSON.stringify(published));
      return response({ version: published.version, publishedAt: published.publishedAt }, 200, origin);
    }
    return response({ error: "not found" }, 404, origin);
  }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      if (!env.ASSETS) return new Response("Not found", { status: 404 });
      if (url.pathname === "/" || url.pathname === "/price-viewer") url.pathname = "/price-viewer.html";
      return env.ASSETS.fetch(new Request(url, request));
    }
    const origin = request.headers.get("Origin") || url.origin;
    const allowed = ALLOWED_ORIGINS.has(origin) || origin === url.origin ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!allowed) return new Response("Forbidden", { status: 403 });
    if (request.method === "OPTIONS") return response({}, 200, origin);
    try {
      if (url.pathname === "/api/cheapest" && request.method === "GET") {
        const result = await cheapest(env, url);
        return response(result, 200, origin, "public, max-age=60, s-maxage=60");
      }
      if (url.pathname.startsWith("/api/providers") || url.pathname === "/api/snapshot") {
        const result = await providerAPI(request, env, url);
        return response(result || { error: "not found" }, result === undefined ? 404 : 200, origin);
      }
      const headers = new Headers(request.headers);
      headers.set("Origin", "https://zzzmodule.xhxh.indevs.in");
      const result = await settingsHandler.fetch(new Request(request, { headers }), {
        ...env, SETTINGS: await settingsStore(env)
      });
      const out = new Headers(result.headers);
      out.set("access-control-allow-origin", origin);
      out.set("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
      return new Response(result.body, { status: result.status, headers: out });
    } catch (error) {
      const message = /^(D1_|SQLITE|OperationError)/.test(error.message) ? "云端存储操作失败，请稍后重试" : error.message;
      const body = { error: message };
      if (error.diagnostics) body.diagnostics = error.diagnostics;
      if (error.code === "cookie_reauth" || error.code === "human_verification") body.code = error.code;
      return response(body, error.status || 400, origin);
    }
  },
  async scheduled(controller, env) {
    await scheduledCollection(env, controller.scheduledTime);
  }
};
