const CONFIG_KEY = "published";
const ALLOWED_ORIGINS = new Set([
  "https://zzzmodule.xhxh.indevs.in",
  "https://transfer-station-models-comparison.pages.dev"
]);

function response(body, status, origin) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, PUT, OPTIONS",
    "access-control-allow-headers": "content-type, x-admin-password",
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

async function authorized(request, env) {
  if (await rateLimited(env, request)) return false;
  const provided = request.headers.get("x-admin-password") || "";
  if (!env.ADMIN_PASSWORD) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(env.ADMIN_PASSWORD))
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function validConfig(value) {
  return value && Number.isInteger(value.expectedVersion) && value.expectedVersion >= 0 &&
    Array.isArray(value.hiddenModels) && value.hiddenModels.length <= 5000 &&
    ["maker", "mode", "provider"].includes(value.group) &&
    Array.isArray(value.ignoreRules) && value.ignoreRules.length <= 2000 &&
    value.ignoreRules.every(rule => rule && typeof rule.provider === "string" && rule.provider.length <= 100 &&
      ((typeof rule.series === "string" && rule.series.length <= 200 && !rule.group) ||
       (typeof rule.group === "string" && rule.group.length <= 200 && !rule.series))) &&
    typeof value.note === "string";
}

function snapshotOf(value, note) {
  return { version: value.version || 0, publishedAt: value.publishedAt || new Date().toISOString(),
    note, hiddenModels: value.hiddenModels || [], group: value.group || "maker",
    ignoreRules: value.ignoreRules || [], expiredHistory: value.expiredHistory || [] };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.has(origin)) return new Response("Forbidden", { status: 403 });
    const cors = { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, PUT, OPTIONS",
      "access-control-allow-headers": "content-type, x-admin-password", "access-control-max-age": "86400", "vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/api/settings" && request.method === "GET") {
      const value = await env.SETTINGS.get(CONFIG_KEY, "json");
      const { history, ...published } = value || { version: 0, publishedAt: null, note: "", hiddenModels: [], group: "maker", ignoreRules: [], expiredHistory: [] };
      return response(published, 200, origin);
    }
    if (url.pathname === "/api/settings" && request.method === "PUT") {
      if (!await authorized(request, env)) return response({ error: "request rejected" }, 401, origin);
      let incoming;
      try { incoming = await request.json(); } catch { return response({ error: "invalid request" }, 400, origin); }
      if (!validConfig(incoming)) return response({ error: "invalid request" }, 400, origin);
      const current = await env.SETTINGS.get(CONFIG_KEY, "json") || { version: 0, history: [] };
      if (incoming.expectedVersion !== current.version) return response({ error: "version conflict", version: current.version }, 409, origin);
      const history = [snapshotOf(current, current.note || "previous version"), ...(current.history || [])].slice(0, 10);
      const published = { version: current.version + 1, publishedAt: new Date().toISOString(), note: incoming.note.slice(0, 200),
        hiddenModels: incoming.hiddenModels, group: incoming.group, ignoreRules: incoming.ignoreRules, expiredHistory: incoming.expiredHistory || [], history };
      const check = await env.SETTINGS.get(CONFIG_KEY, "json");
      if ((check?.version || 0) !== current.version) return response({ error: "version conflict", version: check.version }, 409, origin);
      await env.SETTINGS.put(CONFIG_KEY, JSON.stringify(published));
      return response({ version: published.version, publishedAt: published.publishedAt }, 200, origin);
    }
    if (url.pathname === "/api/history" && request.method === "GET") {
      if (!await authorized(request, env)) return response({ error: "request rejected" }, 401, origin);
      const value = await env.SETTINGS.get(CONFIG_KEY, "json");
      return response({ version: value?.version || 0, history: value?.history || [] }, 200, origin);
    }
    if (url.pathname === "/api/rollback" && request.method === "PUT") {
      if (!await authorized(request, env)) return response({ error: "request rejected" }, 401, origin);
      let incoming;
      try { incoming = await request.json(); } catch { return response({ error: "invalid request" }, 400, origin); }
      const current = await env.SETTINGS.get(CONFIG_KEY, "json") || { version: 0, history: [] };
      if (incoming.expectedVersion !== current.version) return response({ error: "version conflict", version: current.version }, 409, origin);
      const target = (current.history || []).find(item => item.version === incoming.version);
      if (!target) return response({ error: "version unavailable" }, 404, origin);
      const history = [snapshotOf(current, "before rollback"), ...(current.history || [])].slice(0, 10);
      const published = { ...target, version: current.version + 1, publishedAt: new Date().toISOString(), note: `rollback to ${target.version}`, history };
      await env.SETTINGS.put(CONFIG_KEY, JSON.stringify(published));
      return response({ version: published.version, publishedAt: published.publishedAt }, 200, origin);
    }
    return response({ error: "not found" }, 404, origin);
  }
};