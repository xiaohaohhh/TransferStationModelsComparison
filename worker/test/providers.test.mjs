import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { database } from "./d1-helper.mjs";
import { settingsStore } from "../src/storage.js";
import { seal, unseal } from "../src/credentials.js";
import { parseSub2API, parseNewAPI, applyGovernance, collect } from "../src/adapters.js";
import { collectProvider, scheduledCollection, reconcileAuthModes, mergeProviderLogs } from "../src/providers.js";

const key = btoa("01234567890123456789012345678901");
const config = { name: "Example", type: "sub2api", base_url: "https://example.com", interval_minutes: 360 };
function env() { return { DB: database(), CREDENTIALS_KEY: key }; }
function request(path, method = "GET", body) {
  return new Request(`https://collector.example${path}`, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}
const channel = (price = 1) => ({ code: 0, data: [{
  name: "channel", platforms: [{ platform: "openai", groups: [{
    name: "vip", rate_multiplier: 2, user_rate_multiplier: 0.5,
    supported_models: [{ name: "gpt-test", pricing: { billing_mode: "token", input_price: price / 1e6, output_price: 2 / 1e6 } }]
  }] }]
}] });

test("D1 provider CRUD, encrypted credentials, optimistic revision and no secret readback", async () => {
  const e = env();
  let res = await worker.fetch(request("/api/providers/example", "PUT", {
    ...config, expectedRevision: 0, credentials: { email: "user@example.com", password: "private-password" }
  }), e);
  assert.equal(res.status, 200);
  const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first();
  assert.ok(!row.credentials.includes("private-password"));
  assert.equal((await unseal(row.credentials, key)).password, "private-password");
  res = await worker.fetch(request("/api/providers"), e);
  const text = await res.text();
  assert.ok(!text.includes("private-password"));
  assert.equal(JSON.parse(text).providers[0].has_credentials, true);
  res = await worker.fetch(request("/api/providers/example", "PUT", { ...config, expectedRevision: 0 }), e);
  assert.equal(res.status, 409);
  res = await worker.fetch(request("/api/providers/example", "PUT", { ...config, name: "Edited", expectedRevision: 1 }), e);
  assert.equal(res.status, 200);
  assert.equal((await unseal((await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first()).credentials, key)).password, "private-password");
});

test("legacy providers gain auth_mode without exposing credentials or changing them", async () => {
  const e = env();
  const cases = [
    { id: "old-pat", type: "newapi", credentials: { token: "pat-private" }, want: "pat" },
    { id: "old-password", type: "sub2api", credentials: { email: "user", password: "private" }, want: "password" }
  ];
  for (const item of cases) {
    await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
      .bind(item.id, JSON.stringify({ ...config, id: item.id, type: item.type }), await seal(item.credentials, key), "now").run();
  }
  assert.equal(await reconcileAuthModes(e), 2);
  for (const item of cases) {
    const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind(item.id).first();
    assert.equal(JSON.parse(row.config).auth_mode, item.want);
    assert.deepEqual(await unseal(row.credentials, key), item.credentials);
  }
  const listed = await (await worker.fetch(request("/api/providers"), e)).text();
  assert.ok(!listed.includes("private"));
});

test("D1 settings import legacy once and rejects concurrent writes", async () => {
  const e = env();
  e.SETTINGS = { get: async () => ({ version: 21, group: "mode", history: [{ version: 20 }] }) };
  const a = await settingsStore(e), b = await settingsStore(e);
  assert.equal((await a.get()).version, 21);
  await b.get();
  await a.put("published", JSON.stringify({ version: 22 }));
  await assert.rejects(() => b.put("published", JSON.stringify({ version: 22 })), /配置已被/);
  assert.equal((await (await settingsStore(e)).get()).version, 22);
});

test("snapshots exclude deleted and disabled prices without losing stored data", async () => {
  const e = env(), store = await settingsStore(e);
  await store.get();
  for (const id of ["active", "disabled", "deleted"]) {
    await e.DB.prepare("INSERT INTO providers (id, config, updated_at, result) VALUES (?, ?, ?, ?)")
      .bind(id, JSON.stringify({ ...config, id }), "now", JSON.stringify({ status: "success", items: [{ provider: id }] })).run();
  }
  await store.put("published", JSON.stringify({ version: 1, disabledProviders: ["disabled"], deletedProviders: ["deleted"] }));
  const payload = await (await worker.fetch(request("/api/snapshot"), e)).json();
  assert.equal(payload.providers.disabled.items.length, 0);
  assert.equal(payload.providers.disabled.status, "disabled");
  assert.equal(payload.providers.deleted, undefined);
  assert.equal(payload.providers.active.items.length, 1);
  assert.equal((await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("disabled").first()).result.includes('"success"'), true);
  assert.equal((await worker.fetch(request("/api/providers/disabled/collect", "POST"), e)).status, 409);
});

test("Sub2API preserves rates, filters channels and validates prices", () => {
  assert.equal(parseSub2API("example", channel())[0].input_price, 0.5);
  assert.equal(parseSub2API("example", channel())[0].output_price, 1);
  const numericStrings = channel();
  numericStrings.data[0].platforms[0].groups[0].supported_models[0].pricing = {
    billing_mode: "token", input_price: "0.000001", output_price: "0.000002"
  };
  let item = parseSub2API("example", numericStrings)[0];
  assert.equal(item.input_price, 0.5);
  assert.equal(item.output_price, 1);
  assert.equal(item.rate_multiplier, 0.5);
  assert.equal(item.base_rate_multiplier, 2);
  assert.equal(item.user_rate_multiplier, 0.5);
  const zeroPrice = channel();
  zeroPrice.data[0].platforms[0].groups[0].supported_models[0].pricing = {
    billing_mode: "token", input_price: "0", output_price: "0"
  };
  item = parseSub2API("example", zeroPrice)[0];
  assert.equal(item.input_price, 0);
  assert.equal(item.output_price, 0);
  const stringRatios = channel();
  Object.assign(stringRatios.data[0].platforms[0].groups[0], {
    rate_multiplier: "0", user_rate_multiplier: "0"
  });
  item = parseSub2API("example", stringRatios)[0];
  assert.equal(item.rate_multiplier, 0);
  assert.equal(item.base_rate_multiplier, 0);
  assert.equal(item.user_rate_multiplier, 0);
  assert.equal(item.input_price, 0);
  const payload = channel(); payload.data[0].status = "inactive";
  assert.equal(parseSub2API("example", payload).length, 0);
  assert.throws(() => parseSub2API("example", { code: 0, data: {} }));
  assert.throws(() => parseSub2API("example", channel(-1)));
});

test("Sub2API skips unpriced models instead of failing the whole provider", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const payload = channel();
  payload.data[0].platforms[0].groups[0].supported_models.unshift({
    name: "gemini-3-flash-agent",
    pricing: { billing_mode: "token", input_price: null, output_price: null }
  });
  const items = parseSub2API("example", payload, {}, new Date(), "trace-unpriced");
  assert.equal(items.length, 1);
  assert.equal(items[0].model, "gpt-test");
  const skipped = messages.find(event => event.event === "price_skipped");
  assert.equal(skipped.reason, "missing_token_price");
  assert.equal(skipped.model, "gemini-3-flash-agent");
  assert.equal(skipped.group, "vip");
  assert.equal(skipped.input_price_type, "null");
  assert.equal(skipped.output_price_type, "null");
});

test("Sub2API still rejects malformed token prices that are present", () => {
  const malformed = channel();
  malformed.data[0].platforms[0].groups[0].supported_models[0].pricing = {
    billing_mode: "token", input_price: "not-a-number", output_price: 0.000002
  };
  assert.throws(() => parseSub2API("example", malformed), /Token 价格无效/);
});

test("Sub2API emits staged debug logs without credentials or prices", async context => {
  const messages = [];
  for (const level of ["debug", "info", "warn", "error"]) {
    context.mock.method(console, level, value => messages.push(JSON.parse(value)));
  }
  const payload = channel();
  payload.data[0].platforms[0].groups[0].supported_models[0].pricing = {
    billing_mode: "token", input_price: "not-a-number", output_price: 0.000002
  };
  await assert.rejects(() => collect(
    { ...config, id: "example", auth_mode: "password" },
    { email: "private-user@example.com", password: "private-password" },
    async url => url.endsWith("/login")
      ? Response.json({ access_token: "private-token" })
      : Response.json(payload)
  ), /Token 价格无效/);

  const debug = messages.filter(entry => entry.level === "debug");
  assert.equal(debug.length, 3);
  assert.deepEqual(debug.map(entry => entry.event),
    ["collection_started", "login_response", "price_validation_failed"]);
  assert.equal(debug[0].trace_id, debug[1].trace_id);
  assert.equal(debug[1].trace_id, debug[2].trace_id);
  assert.ok(debug.every(entry => entry.provider === "example"));
  assert.equal(debug[1].token_received, true);
  assert.equal(debug[2].billing_mode, "token");
  assert.equal(debug[2].input_price_type, "string");
  assert.equal(debug[2].output_price_type, "number");
  const output = JSON.stringify(messages);
  assert.ok(!output.includes("private-user@example.com"));
  assert.ok(!output.includes("private-password"));
  assert.ok(!output.includes("private-token"));
});

test("provider logs group diagnostics by trace without hiding collection results", () => {
  const runs = [
    { status: "failed", created_at: "2026-11-16T00:00:02Z", detail: JSON.stringify({ kind: "run", message: "价格无效", trace_id: "trace-new" }) },
    { status: "success", created_at: "2026-11-16T00:00:01Z", detail: JSON.stringify({ kind: "run", message: "2 条价格", trace_id: "trace-old" }) },
    { status: "failed", created_at: "2026-11-15T00:00:00Z", detail: "legacy plain text" }
  ];
  const diagnostics = [
    { status: "debug", created_at: "2026-11-16T00:00:02Z", detail: JSON.stringify({ kind: "debug", trace_id: "trace-new", debug: JSON.stringify({ events: [{ event: "collection_started" }] }) }) },
    { status: "debug", created_at: "2026-11-16T00:00:02Z", detail: JSON.stringify({ kind: "debug", trace_id: "trace-new", debug: JSON.stringify({ events: [{ event: "price_validation_failed" }] }) }) }
  ];
  const merged = mergeProviderLogs(runs, diagnostics);
  const logs = merged.slice(0, 2).map(log => ({ ...log, detail: JSON.parse(log.detail) }));
  assert.equal(logs.length, 2);
  const packet = JSON.parse(logs[0].detail.debug);
  assert.deepEqual(packet.events.map(event => event.event), ["collection_started", "price_validation_failed"]);
  assert.deepEqual(JSON.parse(logs[1].detail.debug).events, []);
  assert.equal(merged[2].detail, "legacy plain text");
});

test("provider test API returns trace diagnostics when login succeeds but price parsing fails", async context => {
  context.mock.method(globalThis, "fetch", async url => new URL(url).pathname === "/api/v1/auth/login"
    ? Response.json({ access_token: "private-token" })
    : Response.json({ code: 0, data: [{ status: "active", platforms: [{ platform: "openai", groups: [{
      name: "vip", rate_multiplier: 1, supported_models: [{ name: "gpt-test",
        pricing: { billing_mode: "token", input_price: "invalid", output_price: 1e-6 } }]
    }] }] }] }));
  const e = env();
  const res = await worker.fetch(request("/api/providers/example/test", "POST", {
    ...config, auth_mode: "password", expectedRevision: 0,
    credentials: { email: "user@example.com", password: "private-password" }
  }), e);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /Token 价格无效/);
  assert.ok(body.diagnostics.trace_id);
  assert.deepEqual(body.diagnostics.debug.map(event => event.event),
    ["collection_started", "login_response", "price_validation_failed"]);
  const output = JSON.stringify(body);
  assert.ok(!output.includes("private-password"));
  assert.ok(!output.includes("private-token"));
});

test("New API enforces authoritative empty model lists and per-request pricing", () => {
  const pricing = { success: true, data: [{
    model_name: "model", model_ratio: 2, completion_ratio: 1.5, enable_groups: ["vip"]
  }] };
  assert.equal(parseNewAPI("example", pricing, { vip: { ratio: 0.5 } }, []).length, 0);
  const item = parseNewAPI("example", pricing, { vip: { ratio: 0.5 } }, ["model"])[0];
  assert.equal(item.input_price, 2); assert.equal(item.output_price, 3);
  assert.equal(item.provider, "example");
});

test("New API uses plural model group declarations", () => {
  const pricing = { success: true, data: [
    { model_name: "qwen3.8-flash", model_ratio: 0.5, completion_ratio: 1, enable_groups: ["qwen"] },
    { model_name: "qwen3.8-max", model_ratio: 4, completion_ratio: 1, enable_groups: [] }
  ] };
  const groups = { qwen: { ratio: 0.5 }, codex: { ratio: 1 } };
  const expected = [{ model: "qwen3.8-flash", group: "qwen" }];

  assert.deepEqual(parseNewAPI("example", pricing, groups).map(({ model, group }) => ({ model, group })), expected);
  delete pricing.data[1].enable_groups;
  assert.deepEqual(parseNewAPI("example", pricing, groups).map(({ model, group }) => ({ model, group })), expected);
  pricing.data[1].enable_groups = null;
  assert.throws(() => parseNewAPI("example", pricing, groups), /New API 模型分组关系无效/);
});

test("New API supports legacy singular model group declarations", () => {
  const pricing = { success: true, data: [
    { model_name: "qwen3.8-flash", model_ratio: 0.5, completion_ratio: 1, enable_group: ["qwen"] },
  ] };
  const groups = { qwen: { ratio: 0.5 }, codex: { ratio: 1 } };

  assert.deepEqual(parseNewAPI("example", pricing, groups).map(({ model, group }) => ({ model, group })),
    [{ model: "qwen3.8-flash", group: "qwen" }]);
});

test("New API treats all as a wildcard and rejects malformed group declarations", () => {
  const pricing = { success: true, data: [
    { model_name: "qwen3.8-flash", model_ratio: 0.5, completion_ratio: 1, enable_groups: ["all"] },
    { model_name: "qwen3.8-max", model_ratio: 4, completion_ratio: 1, enable_groups: [] }
  ] };
  const groups = { qwen: { ratio: 0.5 }, codex: { ratio: 1 } };

  assert.deepEqual(parseNewAPI("example", pricing, groups).map(({ model, group }) => `${model}:${group}`).sort(),
    ["qwen3.8-flash:codex", "qwen3.8-flash:qwen"]);
  pricing.data[0].enable_group = ["qwen"];
  pricing.data[0].enable_groups = "qwen";
  assert.throws(() => parseNewAPI("example", pricing, groups), /New API 模型分组关系无效/);
  delete pricing.data[0].enable_groups;
  pricing.data[0].enable_group = "qwen";
  assert.throws(() => parseNewAPI("example", pricing, groups), /New API 模型分组关系无效/);
});

test("missing models only expire after three successful lists", () => {
  let items = [{ model: "gpt-test", group: "vip" }];
  for (let i = 1; i <= 3; i++) {
    items = applyGovernance([], items);
    assert.equal(items[0].suspected_expired, i === 3);
  }
  const restored = applyGovernance([{ model: "gpt-test", group: "vip" }], items);
  assert.equal(restored[0].suspected_expired, false);
  assert.equal(restored[0].missing_successes, 0);
});

test("expired group relations are hidden immediately after the same series is re-collected", () => {
  const previous = [
    { model: "qwen3.8-flash", group: "codex" },
    { model: "qwen3.8-flash", group: "qwen" }
  ];
  const items = applyGovernance([{ model: "qwen3.8-flash", group: "qwen" }], previous);
  const byGroup = Object.fromEntries(items.map(item => [item.group, item]));
  assert.equal(byGroup.qwen.suspected_expired, false);
  assert.equal(byGroup.codex.suspected_expired, true);
});

test("adapter logs in with nested tokens and omits upstream error text", async () => {
  const paths = [];
  const items = await collect({ ...config, id: "example" }, { email: "user", password: "private" }, async (url, options) => {
    assert.equal(options.redirect, "manual");
    paths.push(url);
    if (url.endsWith("/login")) return Response.json({ data: { access_token: "test-token" } });
    assert.equal(options.headers.get("Authorization"), "Bearer test-token");
    return Response.json(channel());
  });
  assert.equal(items.length, 1); assert.equal(paths.length, 2);
  await assert.rejects(() => collect({ ...config, id: "example" }, { token: "private" },
    async () => new Response("private upstream data", { status: 403 })), error => /HTTP 403/.test(error.message) && !error.message.includes("private"));
});

test("credential envelopes authenticate ciphertext", async () => {
  const ciphertext = await seal({ token: "secret" }, key);
  await assert.rejects(() => unseal(ciphertext, btoa("11234567890123456789012345678901")));
});

test("Sub2API JWT directly fetches channel prices without login or HTML", async () => {
  const calls = [];
  const items = await collect({ ...config, id: "example" }, { token: "login-jwt" }, async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.get("Authorization"), "Bearer login-jwt");
    return Response.json(channel());
  });
  assert.equal(items.length, 1);
  assert.deepEqual(calls, ["https://example.com/api/v1/channels/available?timezone=Asia%2FShanghai"]);
});

test("New API PAT directly fetches groups, prices and authoritative models without login", async () => {
  const calls = [];
  const items = await collect({ ...config, id: "example", type: "newapi" },
    { token: "personal-access-token", user_id: "42" }, async (url, options) => {
      const path = new URL(url).pathname; calls.push(path);
      assert.equal(options.headers.get("Authorization"), "Bearer personal-access-token");
      assert.equal(options.headers.get("New-Api-User"), "42");
      if (path === "/api/user/self/groups") return Response.json({ success: true, data: { vip: { ratio: 0.5 } } });
      if (path === "/api/pricing") return Response.json({ success: true, data: [{
        model_name: "gpt-test", model_ratio: 2, completion_ratio: 1.5, enable_groups: ["vip"]
      }] });
      if (path === "/api/user/models") return Response.json({ success: true, data: ["gpt-test"] });
      assert.fail("unexpected login or HTML request");
    });
  assert.equal(items[0].input_price, 2);
  assert.equal(items[0].output_price, 3);
  assert.deepEqual(calls, ["/api/user/self/groups", "/api/pricing", "/api/user/models"]);
});

test("New API PAT failure never falls back to saved password", async () => {
  const paths = [];
  await assert.rejects(() => collect({ ...config, id: "example", type: "newapi", auth_mode: "pat" },
    { token: "expired-pat", username: "saved-user", password: "saved-password" }, async url => {
      paths.push(new URL(url).pathname);
      return new Response("", { status: 401 });
    }), /令牌已失效/);
  assert.deepEqual(paths, ["/api/user/self/groups"]);
});

test("Sub2API refreshes an expired JWT, persists the new pair and avoids password login", async () => {
  const saved = [];
  const calls = [];
  const e = env(), settings = await settingsStore(e);
  await settings.get();
  const credentials = await seal({ email: "user@example.com", password: "private", token: "old",
    refresh_token: "refresh-old", expires_at: Date.now() + 30000 }, key);
  await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
    .bind("example", JSON.stringify({ ...config, id: "example", auth_mode: "password" }), credentials, "now").run();
  const mocked = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname; calls.push(path);
    if (path === "/api/v1/auth/refresh") {
      assert.deepEqual(JSON.parse(options.body), { refresh_token: "refresh-old" });
      return Response.json({ access_token: "new", refresh_token: "refresh-new", expires_in: 3600 });
    }
    if (path === "/api/v1/auth/login") assert.fail("must not login when refresh succeeds");
    assert.equal(options.headers.get("Authorization"), "Bearer new");
    return Response.json(channel());
  };
  try {
    const result = await collectProvider(e, "example", true);
    assert.equal(result.status, "success");
  } finally { globalThis.fetch = mocked; }
  assert.deepEqual(calls, ["/api/v1/auth/refresh", "/api/v1/channels/available"]);
  const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first();
  const stored = await unseal(row.credentials, key);
  assert.equal(stored.token, "new"); assert.equal(stored.refresh_token, "refresh-new");
  assert.ok(stored.expires_at > Date.now());
});

test("collection persists success, preserves last success on failure, and records logs", async context => {
  const e = env(), credentials = await seal({ token: "private" }, key);
  await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
    .bind("example", JSON.stringify({ ...config, id: "example" }), credentials, "now").run();
  const mocked = context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  const first = await collectProvider(e, "example", true);
  assert.equal(first.status, "success"); assert.equal(first.item_count, 1);
  const before = JSON.parse((await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first()).result);
  mocked.mock.mockImplementation(async () => new Response("secret", { status: 503 }));
  const second = await collectProvider(e, "example", true);
  assert.equal(second.status, "failed"); assert.equal(second.item_count, 1);
  const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first();
  const after = JSON.parse(row.result);
  assert.equal(after.data_fetched_at, before.data_fetched_at);
  assert.deepEqual(after.items, before.items);
  assert.equal(row.lease_until, 0);
  const logs = (await e.DB.prepare("SELECT * FROM collection_logs").all()).results.map(row => ({
    status: row.status, detail: JSON.parse(row.detail) }));
  const results = logs.filter(log => log.detail.kind === "run");
  assert.equal(results.length, 2);
  assert.deepEqual(results.map(log => log.status).sort(), ["failed", "success"]);
  assert.ok(logs.filter(log => log.detail.kind === "debug").length >= 2);
});

test("scheduler ignores disabled suppliers and claims due active suppliers", async context => {
  const e = env(), store = await settingsStore(e);
  await store.get(); await store.put("published", JSON.stringify({ version: 1, disabledProviders: ["disabled"] }));
  const credentials = await seal({ token: "private" }, key);
  for (const id of ["disabled", "active"]) {
    await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
      .bind(id, JSON.stringify({ ...config, id }), credentials, "now").run();
  }
  const mock = context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  await scheduledCollection(e);
  assert.equal(mock.mock.callCount(), 1);
  const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("active").first();
  assert.ok(row.next_run > Date.now());
  await e.DB.prepare("UPDATE providers SET lease_until = ? WHERE id = ?").bind(Date.now() + 10000, "active").run();
  await assert.rejects(() => collectProvider(e, "active", true), /正在采集/);
});
