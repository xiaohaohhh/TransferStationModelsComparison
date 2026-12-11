import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { database } from "./d1-helper.mjs";
import { settingsStore } from "../src/storage.js";
import { seal, unseal } from "../src/credentials.js";
import { parseSub2API, parseNewAPI, applyGovernance, collect, normalizeHiddenGroups } from "../src/adapters.js";
import { collectProvider, scheduledCollection, reconcileAuthModes, mergeProviderLogs, validateConfig } from "../src/providers.js";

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
const plaza = (price = 1) => ({ code: 0, message: "ok", data: { description: "catalog", groups: [{
  name: "vip", rate_multiplier: 2, user_rate_multiplier: 0.5,
  models: [{ name: "gpt-test", pricing: { billing_mode: "token", input_price: price / 1e6, output_price: 2 / 1e6 } }]
}] } });

test("collection maps supplier names after parsing and keeps separate quotes", async () => {
  const model_mappings = [
    { pattern: "deepseek-4.1-flash-*", official_name: "deepseek-4.1-flash" },
    { pattern: "deepseek-4.1-flash-special", official_name: "special" },
    { pattern: "deepseek-*", official_name: "fallback" },
  ];
  const credentials = { token: "jwt" };
  const parsed = validateConfig({ ...config, directory_mode: "available", model_mappings }, "example", credentials);
  const payload = channel();
  const models = payload.data[0].platforms[0].groups[0].supported_models;
  const pricing = models[0].pricing;
  models.push(...["1017", "261017", "special"].map(suffix => ({ name: `deepseek-4.1-flash-${suffix}`, pricing })));
  const items = await collect(parsed, credentials, async () => Response.json(payload));
  const mapped = items.filter(item => item.provider_model);
  assert.deepEqual(mapped.map(item => [item.model, item.provider_model]), [
    ["deepseek-4.1-flash", "deepseek-4.1-flash-1017"],
    ["deepseek-4.1-flash", "deepseek-4.1-flash-261017"],
    ["special", "deepseek-4.1-flash-special"],
  ]);
  assert.equal(applyGovernance([], mapped).length, 3);
  assert.equal(items.find(item => item.model === "gpt-test").provider_model, undefined);
  assert.equal(Object.hasOwn(validateConfig(config, "example", credentials), "model_mappings"), false);
  assert.throws(() => validateConfig({ ...config, model_mappings: [model_mappings[0], model_mappings[0]] },
    "example", credentials), /模式重复/);
});

test("model mappings normalize global route prefixes and the sg alias suffix", async () => {
  const model_mappings = [{ pattern: "*deepseek-v4.1-flash", official_name: "deepseek-v4.1-flash" }];
  const items = await collect({ ...config, model_mappings }, { token: "jwt" }, async () => Response.json({
    code: 0, data: [{ status: "active", name: "route", platforms: [{ platform: "openai", groups: [{
      name: "global", supported_models: ["global:deepseek-v4.1-flash", "global:deepseek-v4.1-flash-sg"]
        .map(name => ({ name, pricing: { input_price: 1, output_price: 2 } }))
    }] }] }]
  }));
  assert.deepEqual(items.map(item => [item.model, item.provider_model]), [
    ["deepseek-v4.1-flash", "global:deepseek-v4.1-flash"],
    ["deepseek-v4.1-flash", "global:deepseek-v4.1-flash-sg"]
  ]);
});

test("D1 provider CRUD, encrypted credentials, optimistic revision and no secret readback", async () => {
  const e = env();
  const model_mappings = [{ pattern: "vendor-*", official_name: "official" }];
  let res = await worker.fetch(request("/api/providers/example", "PUT", {
    ...config, model_mappings, expectedRevision: 0, credentials: { email: "user@example.com", password: "private-password" }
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
  assert.deepEqual(JSON.parse((await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("example").first()).config).model_mappings, model_mappings);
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

test("global model mappings apply to every provider and replace legacy mappings", async context => {
  const e = env(), store = await settingsStore(e);
  await store.get();
  await store.put("published", JSON.stringify({ version: 1,
    model_mappings: [{ pattern: "gpt-*", official_name: "gpt-official" }] }));
  const credentials = await seal({ token: "private" }, key);
  for (const id of ["one", "two"]) {
    await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
      .bind(id, JSON.stringify({ ...config, id, directory_mode: "available",
        model_mappings: [{ pattern: "gpt-*", official_name: `${id}-legacy` }] }), credentials, "now").run();
  }
  context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  for (const id of ["one", "two"]) assert.equal((await collectProvider(e, id, true)).status, "success");
  for (const id of ["one", "two"]) {
    const result = JSON.parse((await e.DB.prepare("SELECT result FROM providers WHERE id = ?").bind(id).first()).result);
    assert.deepEqual(result.items.map(item => item.model), ["gpt-official"]);
  }
});

test("legacy provider mappings remain active until a global list is explicitly saved", async context => {
  const e = env(), store = await settingsStore(e);
  const settings = await store.get();
  const credentials = await seal({ token: "private" }, key);
  await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
    .bind("legacy", JSON.stringify({ ...config, id: "legacy", directory_mode: "available",
      model_mappings: [{ pattern: "gpt-*", official_name: "legacy-official" }] }), credentials, "now").run();
  context.mock.method(globalThis, "fetch", async () => Response.json(channel()));

  assert.equal((await collectProvider(e, "legacy", true)).status, "success");
  let result = JSON.parse((await e.DB.prepare("SELECT result FROM providers WHERE id = ?").bind("legacy").first()).result);
  assert.equal(result.items[0].model, "legacy-official");

  await store.put("published", JSON.stringify({ ...settings, version: 1, model_mappings: [] }));
  assert.equal((await collectProvider(e, "legacy", true)).status, "success");
  result = JSON.parse((await e.DB.prepare("SELECT result FROM providers WHERE id = ?").bind("legacy").first()).result);
  assert.equal(result.items[0].model, "gpt-test");
});

test("global mapping editor previews legacy provider rules and reports conflicts", async () => {
  const e = env();
  for (const [id, official_name] of [["one", "shared"], ["two", "different"]]) {
    await e.DB.prepare("INSERT INTO providers (id, config, updated_at) VALUES (?, ?, ?)")
      .bind(id, JSON.stringify({ ...config, id, model_mappings: [
        { pattern: "gpt-*", official_name }, { pattern: "claude-*", official_name: "claude" }
      ] }), "now").run();
  }
  const response = await worker.fetch(request("/api/settings"), e);
  assert.equal(response.status, 200);
  const settings = await response.json();
  assert.deepEqual(settings.model_mappings, [
    { pattern: "gpt-*", official_name: "shared" }, { pattern: "claude-*", official_name: "claude" }
  ]);
  assert.deepEqual(settings.legacy_model_mapping_conflicts, ["gpt-*"]);
});

test("provider test collection applies the global mapping", async context => {
  const e = env(), store = await settingsStore(e);
  await store.get();
  await store.put("published", JSON.stringify({ version: 1,
    model_mappings: [{ pattern: "gpt-*", official_name: "gpt-official" }] }));
  context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  const response = await worker.fetch(request("/api/providers/example/test", "POST", {
    ...config, directory_mode: "available",
    model_mappings: [{ pattern: "gpt-*", official_name: "provider-legacy" }],
    credentials: { token: "private" }
  }), e);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).sample, ["gpt-official"]);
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
  const items = await collect({ ...config, id: "example", directory_mode: "available" }, { email: "user", password: "private" }, async (url, options) => {
    assert.equal(options.redirect, "manual");
    paths.push(url);
    if (url.endsWith("/login")) return Response.json({ data: { access_token: "test-token" } });
    assert.equal(options.headers.get("Authorization"), "Bearer test-token");
    return Response.json(channel());
  });
  assert.equal(items.length, 1); assert.equal(paths.length, 2);
  await assert.rejects(() => collect({ ...config, id: "example", directory_mode: "available" }, { token: "private" },
    async () => new Response("private upstream data", { status: 403 })), error => /HTTP 403/.test(error.message) && !error.message.includes("private"));
});

test("credential envelopes authenticate ciphertext", async () => {
  const ciphertext = await seal({ token: "secret" }, key);
  await assert.rejects(() => unseal(ciphertext, btoa("11234567890123456789012345678901")));
});

test("Sub2API JWT directly fetches channel prices without login or HTML", async () => {
  const calls = [];
  const items = await collect({ ...config, id: "example", directory_mode: "available" }, { token: "login-jwt" }, async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.get("Authorization"), "Bearer login-jwt");
    return Response.json(channel());
  });
  assert.equal(items.length, 1);
  assert.deepEqual(calls, ["https://example.com/api/v1/channels/available?timezone=Asia%2FShanghai"]);
});

test("Sub2API auto merges plaza relations with effective rates and plaza precedence", async () => {
  const calls = [];
  const payload = channel(), extra = plaza();
  extra.data.groups.push({ ...extra.data.groups[0], name: "pro", user_rate_multiplier: undefined,
    models: [...extra.data.groups[0].models, { name: "claude-test", pricing: {
    billing_mode: "per_request", per_request_price: 3, official_pricing: { input_price: 999 }
  } }] });
  const items = await collect({ ...config, id: "example", directory_mode: "auto" }, { token: "jwt" }, async url => {
    calls.push(new URL(url).pathname);
    return Response.json(url.endsWith("/model-plaza") ? extra : payload);
  });
  assert.deepEqual(calls, ["/api/v1/channels/available", "/api/v1/model-plaza"]);
  assert.deepEqual(items.map(item => `${item.group}:${item.model}:${item.billing_mode}`),
    ["vip:gpt-test:token", "pro:gpt-test:token", "pro:claude-test:per_request"]);
  assert.equal(items[0].input_price, 0.5);
  assert.equal(items[1].input_price, 2);
  assert.equal(items[2].input_price, null);
  assert.equal(items[2].per_request_price, 6);
  assert.equal(items[2].channel, "模型广场");
});

test("Sub2API plaza applies token peak, media override and platform-aware deduplication", async context => {
  context.mock.method(console, "debug", () => {});
  const now = new Date(), originalDate = globalThis.Date;
  globalThis.Date = class extends originalDate {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
    static now() { return now.getTime(); }
  };
  try {
    const payload = plaza(), group = payload.data.groups[0];
    Object.assign(group, {
      peak_rate_enabled: true, peak_start: "00:00", peak_end: "23:59", peak_rate_multiplier: 2,
      image_rate_independent: true, image_rate_multiplier: 3
    });
    group.models = [
      { name: "gpt-test", platform: "openai", pricing: {
        billing_mode: "token", input_price: 1e-6, output_price: 2e-6
      } },
      { name: "gpt-test", platform: "anthropic", pricing: {
        billing_mode: "token", input_price: 2e-6, output_price: 3e-6
      } },
      { name: "image", platform: "openai", pricing: {
        billing_mode: "image", image_output_price: 2
      } }
    ];
    const items = await collect({ ...config, id: "example", directory_mode: "plaza", allow_image: true },
      { token: "jwt" }, async () => Response.json(payload));
    assert.equal(items.length, 3);
    assert.equal(items[0].input_price, 1);
    assert.equal(items[0].effective_rate_multiplier, 1);
    assert.equal(items[1].platform, "anthropic");
    assert.equal(items[1].input_price, 2);
    assert.equal(items[2].per_request_price, 6);
  } finally {
    globalThis.Date = originalDate;
  }
});

test("Sub2API auto keeps separate platform relations and falls back only where plaza lacks them", async context => {
  context.mock.method(console, "debug", () => {});
  const available = channel();
  available.data[0].platforms[0].groups[0].platform = "openai";
  const extra = plaza();
  extra.data.groups[0].models = [
    { name: "gpt-test", pricing: { billing_mode: "token", input_price: 1e-6, output_price: 2e-6 } },
    { name: "gpt-test", platform: "anthropic", pricing: {
      billing_mode: "token", input_price: 2e-6, output_price: 3e-6
    } }
  ];
  const items = await collect({ ...config, id: "example", directory_mode: "auto" },
    { token: "jwt" }, async url =>
      Response.json(url.endsWith("/model-plaza") ? extra : available));
  assert.deepEqual(items.map(item => `${item.group}:${item.platform || "none"}:${item.model}`),
    ["vip:none:gpt-test", "vip:anthropic:gpt-test"]);
});

test("Sub2API auto tolerates unavailable plaza and available mode skips plaza", async context => {
  context.mock.method(console, "debug", () => {});
  const autoCalls = [], availableCalls = [];
  const autoItems = await collect({ ...config, id: "example", directory_mode: "auto" }, { token: "jwt" }, async url => {
    autoCalls.push(new URL(url).pathname);
    return url.endsWith("/model-plaza") ? new Response("private upstream body", { status: 404 }) : Response.json(channel());
  });
  assert.equal(autoItems.length, 1);
  const availableItems = await collect({ ...config, id: "example", directory_mode: "available" }, { token: "jwt" }, async url => {
    availableCalls.push(new URL(url).pathname);
    return Response.json(channel());
  });
  assert.equal(availableItems.length, 1);
  assert.deepEqual(autoCalls, ["/api/v1/channels/available", "/api/v1/model-plaza"]);
  assert.deepEqual(availableCalls, ["/api/v1/channels/available"]);
});

test("Sub2API auto degrades structurally invalid plaza without changing available mode", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const items = await collect({ ...config, id: "example", directory_mode: "auto" }, { token: "jwt" },
    async url => url.endsWith("/model-plaza") ? Response.json({ code: 0, data: {} }) : Response.json(channel()));
  assert.equal(items.length, 1);
  assert.ok(messages.some(event => event.event === "directory_source_invalid"));
  const payload = channel();
  payload.data[0].platforms[0].supported_models = [];
  payload.data[0].platforms[0].groups[0].supported_models = [];
  payload.data[0].platforms[0].groups[0].models = undefined;
  let requested = false;
  assert.deepEqual(await collect({ ...config, id: "example", directory_mode: "available" }, { token: "jwt" },
    async () => { requested = true; return Response.json(payload); }), []);
  assert.equal(requested, true);
});

test("Sub2API plaza-only fails clearly when plaza is unavailable", async () => {
  await assert.rejects(() => collect({ ...config, id: "example", directory_mode: "plaza" }, { token: "jwt" },
    async () => new Response("private upstream body", { status: 403 })), /HTTP 403/);
});

test("Sub2API refreshes credentials once when model plaza returns 401", async context => {
  context.mock.method(console, "debug", () => {});
  let plazaCalls = 0;
  const calls = [];
  const credentials = { email: "user", password: "private", token: "old", refresh_token: "refresh-old" };
  const items = await collect({ ...config, id: "example", directory_mode: "plaza", auth_mode: "password" },
    credentials, async (url, options) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === "/api/v1/auth/refresh") return Response.json({ access_token: "new", refresh_token: "refresh-new" });
      if (path === "/api/v1/model-plaza") {
        plazaCalls += 1;
        if (plazaCalls === 1) return new Response("private upstream body", { status: 401 });
        assert.equal(options.headers.get("Authorization"), "Bearer new");
        return Response.json(plaza());
      }
      throw new Error("unexpected request");
    });
  assert.equal(items.length, 1);
  assert.equal(credentials.token, "new");
  assert.deepEqual(calls, ["/api/v1/model-plaza", "/api/v1/auth/refresh", "/api/v1/model-plaza"]);
});

test("Sub2API config accepts directory modes and rejects external plaza paths", () => {
  const credentials = { token: "jwt" };
  for (const mode of ["auto", "plaza", "available"]) {
    const parsed = validateConfig({ ...config, directory_mode: mode, model_plaza_path: "/custom/plaza" }, "example", credentials);
    assert.equal(parsed.directory_mode, mode);
    assert.equal(parsed.model_plaza_path, "/custom/plaza");
  }
  assert.equal(validateConfig(config, "example", credentials).directory_mode, "auto");
  assert.equal(validateConfig(config, "example", credentials).model_plaza_path, "/api/v1/model-plaza");
  assert.throws(() => validateConfig({ ...config, model_plaza_path: "//outside.example/plaza" }, "example", credentials), /路径无效/);
  assert.throws(() => validateConfig({ ...config, model_plaza_path: "https://outside.example/plaza" }, "example", credentials), /路径无效/);
  assert.throws(() => validateConfig({ ...config, model_plaza_path: "/plaza\\outside" }, "example", credentials), /路径无效/);
  assert.throws(() => validateConfig({ ...config, model_plaza_path: "/plaza\nnext" }, "example", credentials), /路径无效/);
  assert.throws(() => validateConfig({ ...config, directory_mode: "off" }, "example", credentials), /目录模式无效/);
  const newAPI = validateConfig({ ...config, type: "newapi", directory_mode: "plaza", model_plaza_path: "/custom/plaza" },
    "example", { token: "pat" });
  assert.equal(newAPI.directory_mode, "");
  assert.equal(newAPI.model_plaza_path, "");
});

test("Sub2API manual hidden groups copy token prices from the declared source group", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const catalog = { code: 0, data: [{ id: 1, name: "公益池0.01x", platform: "openai", rate_multiplier: 0.01,
    user_rate_multiplier: 0.01, is_exclusive: true }] };
  const items = await collect({ ...config, id: "example", directory_mode: "available", group_catalog_path: "/groups",
    hidden_groups: ["公益池0.01x|0.01|vip"] }, { token: "jwt" }, async url =>
    Response.json(new URL(url).pathname === "/groups" ? catalog : channel()));
  assert.equal(items.length, 2);
  const copied = items.find(item => item.group === "公益池0.01x");
  assert.deepEqual([copied.model, copied.billing_mode, copied.channel],
    ["gpt-test", "token", "channel"]);
  assert.equal(copied.input_price, 0.01);
  assert.equal(copied.output_price, 0.02);
  assert.equal(copied.effective_rate_multiplier, 0.01);
  assert.equal(items.filter(item => item.group === "公益池0.01x").length, 1);
  assert.ok(messages.some(event => event.event === "manual_group_applied" && event.catalog_target_found));
});

test("Sub2API manual hidden groups scale per-request and image prices and honor allow_image", async context => {
  context.mock.method(console, "debug", () => {});
  const available = channel();
  available.data[0].platforms[0].groups[0].supported_models = [
    { name: "request-test", pricing: { billing_mode: "per_request", per_request_price: 2 } },
    { name: "image-test", pricing: { billing_mode: "image", image_output_price: 3 } }
  ];
  const hidden_groups = ["hidden|0.5|vip"];
  const withImages = await collect({ ...config, id: "example", directory_mode: "available", hidden_groups, allow_image: true },
    { token: "jwt" }, async url => new URL(url).pathname === "/api/v1/groups/available" ?
      new Response("private hidden catalog body", { status: 404 }) : Response.json(available));
  assert.deepEqual(withImages.map(item => `${item.model}:${item.per_request_price}`),
    ["request-test:1", "image-test:1.5", "request-test:1", "image-test:1.5"]);
  const withoutImages = await collect({ ...config, id: "example", directory_mode: "available", hidden_groups, allow_image: false },
    { token: "jwt" }, async url => new URL(url).pathname === "/api/v1/groups/available" ?
      new Response("private hidden catalog body", { status: 404 }) : Response.json(available));
  assert.deepEqual(withoutImages.filter(item => item.group === "hidden").map(item => item.model), ["request-test"]);
});

test("Sub2API manual groups survive missing catalog and auto plaza failures", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const items = await collect({ ...config, id: "example", directory_mode: "auto", hidden_groups: ["hidden|0.5|vip"] },
    { token: "jwt" }, async url => {
      const path = new URL(url).pathname;
      if (path === "/api/v1/model-plaza") return Response.json({ code: 0, data: { groups: "not-an-array" } });
      if (path === "/api/v1/groups/available") return Response.json({ unexpected: "private" });
      return Response.json(channel());
    });
  assert.equal(items.find(item => item.group === "hidden").input_price, 0.5);
  assert.ok(messages.some(event => event.event === "directory_source_invalid"));
  assert.ok(messages.some(event => event.event === "group_catalog_invalid"));
  assert.ok(!JSON.stringify(messages).includes("private"));
});

test("Sub2API missing manual source is skipped without hiding valid prices", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const items = await collect({ ...config, id: "example", directory_mode: "available",
    hidden_groups: ["target|0.1|missing-source"] }, { token: "private-manual-token" },
    async url => new URL(url).pathname === "/api/v1/groups/available" ?
      Response.json({ code: 0, data: [] }) : Response.json(channel()));
  assert.deepEqual(items.map(item => item.group), ["vip"]);
  const event = messages.find(entry => entry.event === "manual_group_source_missing");
  assert.equal(event.source_group, "missing-source");
  assert.ok(!JSON.stringify(messages).includes("private-manual-token"));
});

test("Sub2API manual groups replace duplicates and accept object declarations", async context => {
  context.mock.method(console, "debug", () => {});
  const available = channel();
  available.data[0].platforms[0].groups.unshift({ name: "hidden", rate_multiplier: 1,
    supported_models: [{ name: "stale", pricing: { billing_mode: "token", input_price: 1e-6, output_price: 1e-6 } }] });
  const hidden_groups = [
    { name: "hidden", rate_multiplier: 0.25, source_group: "vip" },
    { name: "hidden2", rate_multiplier: "0", source_group: "vip" }
  ];
  const items = await collect({ ...config, id: "example", directory_mode: "available", hidden_groups },
    { token: "jwt" }, async url => new URL(url).pathname === "/api/v1/groups/available" ?
      Response.json({ code: 0, data: [{ name: "hidden2", rate_multiplier: 0 }] }) : Response.json(available));
  const hidden = items.filter(item => item.group === "hidden");
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].input_price, 0.25);
  assert.ok(items.every(item => item.model !== "stale"));
  assert.equal(items.filter(item => item.group === "hidden2").length, 1);
});

test("Sub2API manual groups preserve separate source channels for the same model", async context => {
  context.mock.method(console, "debug", () => {});
  const available = channel();
  available.data.push({ name: "second-channel", platforms: [{
    platform: "openai", groups: [{ name: "vip", rate_multiplier: 2, user_rate_multiplier: 0.5 }],
    supported_models: [{ name: "gpt-test", pricing: {
      billing_mode: "token", input_price: 3e-6, output_price: 6e-6
    } }]
  }] });
  const items = await collect({ ...config, id: "example", directory_mode: "available",
    hidden_groups: ["公益池0.01x|0.01|vip"] }, { token: "jwt" },
    async url => new URL(url).pathname === "/api/v1/groups/available" ?
      new Response("", { status: 404 }) : Response.json(available));
  const copies = items.filter(item => item.group === "公益池0.01x");
  assert.deepEqual(copies.map(item => item.channel).sort(), ["channel", "second-channel"]);
  assert.deepEqual(copies.map(item => item.input_price).sort((a, b) => a - b), [0.01, 0.03]);
});

test("Sub2API manual group config normalizes lines and rejects unsafe values", () => {
  assert.deepEqual(normalizeHiddenGroups([" target | 2 | source "]), ["target|2|source"]);
  assert.deepEqual(normalizeHiddenGroups([" target | 0.01 | source | token "]), ["target|0.01|source|token"]);
  assert.deepEqual(normalizeHiddenGroups([{ name: "target", rate_multiplier: 0, source_group: "source" }]),
    ["target|0|source"]);
  assert.deepEqual(normalizeHiddenGroups(undefined), []);
  assert.throws(() => normalizeHiddenGroups(["target|NaN|source"]), /倍率/);
  assert.throws(() => normalizeHiddenGroups(["target|-1|source"]), /倍率/);
  assert.throws(() => normalizeHiddenGroups(["missing separators"]), /格式/);
  assert.throws(() => normalizeHiddenGroups(["target|1|source", "target|2|source"]), /重复/);
  assert.throws(() => normalizeHiddenGroups(["target|1|source|video"]), /计费方式/);
  assert.throws(() => normalizeHiddenGroups(Array.from({ length: 51 }, (_, i) => `target${i}|1|source`)), /50/);
  const credentials = { token: "jwt" };
  const parsed = validateConfig({ ...config, group_catalog_path: "/groups", hidden_groups: ["hidden|0.1|vip"] },
    "example", credentials);
  assert.equal(parsed.group_catalog_path, "/groups");
  assert.deepEqual(parsed.hidden_groups, ["hidden|0.1|vip"]);
  assert.equal(validateConfig(config, "example", credentials).group_catalog_path, "/api/v1/groups/available");
  assert.deepEqual(validateConfig(config, "example", credentials).hidden_groups, []);
  assert.throws(() => validateConfig({ ...config, group_catalog_path: "//outside/path" }, "example", credentials), /路径无效/);
  assert.throws(() => validateConfig({ ...config, group_catalog_path: "/groups\\outside" }, "example", credentials), /路径无效/);
  const newAPI = validateConfig({ ...config, type: "newapi", hidden_groups: ["hidden|0.1|vip"],
    group_catalog_path: "/private" }, "example", { token: "pat" });
  assert.equal(newAPI.group_catalog_path, "");
  assert.deepEqual(newAPI.hidden_groups, []);
});

test("collection immediately expires stale relations from removed manual groups", async context => {
  const e = env(), credentials = await seal({ token: "private" }, key);
  const previousItems = [
    { provider: "example", channel: "channel", group: "vip", model: "gpt-test", billing_mode: "token", input_price: 1, output_price: 1 },
    { provider: "example", channel: "模型广场", group: "公益池0.01x", model: "old-image", billing_mode: "per_request", per_request_price: 0 }
  ];
  await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at, result) VALUES (?, ?, ?, ?, ?)")
    .bind("example", JSON.stringify({ ...config, id: "example", directory_mode: "available",
      hidden_groups: ["公益池0.01x|0.01|vip|token"] }), credentials, "now",
    JSON.stringify({ status: "success", fetched_at: "old", items: previousItems })).run();
  context.mock.method(globalThis, "fetch", async url => new URL(url).pathname === "/api/v1/groups/available" ?
    new Response("", { status: 404 }) : Response.json(channel()));
  assert.equal((await collectProvider(e, "example", true)).status, "success");
  const result = JSON.parse((await e.DB.prepare("SELECT result FROM providers WHERE id = 'example'").first()).result);
  const staleImage = result.items.find(item => item.model === "old-image");
  assert.equal(staleImage, undefined);
});

test("Sub2API plaza skips missing and disallowed image prices", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const payload = plaza();
  payload.data.groups[0].models = [
    { name: "unpriced" },
    { name: "image", pricing: { billing_mode: "image", image_output_price: 2 } },
    { name: "gpt-test", pricing: { billing_mode: "token", input_price: 1e-6, output_price: 2e-6 } }
  ];
  const items = await collect({ ...config, id: "example", directory_mode: "plaza", allow_image: true }, { token: "jwt" },
    async () => Response.json(payload));
  assert.deepEqual(items.map(item => item.model), ["image", "gpt-test"]);
  assert.equal(items[0].per_request_price, 1);
  const withoutImages = await collect({ ...config, id: "example", directory_mode: "plaza", allow_image: false }, { token: "jwt" },
    async () => Response.json(payload));
  assert.deepEqual(withoutImages.map(item => item.model), ["gpt-test"]);
  assert.ok(messages.some(event => event.reason === "missing_model_plaza_pricing"));
});

test("Sub2API plaza supports video pricing, media override and per-request intervals", async context => {
  context.mock.method(console, "debug", () => {});
  const payload = plaza(), group = payload.data.groups[0];
  Object.assign(group, { video_rate_independent: true, video_rate_multiplier: 1.5 });
  group.models = [
    { name: "video-model", pricing: { billing_mode: "video", per_request_price: 2 } },
    { name: "interval-model", pricing: { billing_mode: "per_request", intervals: [{ per_request_price: 0.4 }] } }
  ];
  const items = await collect({ ...config, id: "example", directory_mode: "plaza" },
    { token: "jwt" }, async () => Response.json(payload));
  assert.deepEqual(items.map(item => `${item.model}:${item.billing_mode}`),
    ["video-model:per_request", "interval-model:per_request"]);
  assert.equal(items[0].per_request_price, 3);
  assert.equal(items[1].per_request_price, 0.2);
});

test("Sub2API plaza does not publish model-specific time pricing as a fixed quote", async context => {
  const messages = [];
  context.mock.method(console, "debug", value => messages.push(JSON.parse(value)));
  const payload = plaza();
  payload.data.groups[0].models = [
    { name: "time-priced", pricing: { billing_mode: "token", input_price: 1e-6, output_price: 2e-6 },
      time_pricing: { timezone: "Asia/Shanghai", periods: [{ start_time: "00:00", end_time: "08:00", multiplier: 0.5 }] } },
    { name: "fixed", pricing: { billing_mode: "token", input_price: 2e-6, output_price: 4e-6 } }
  ];
  const items = await collect({ ...config, id: "example", directory_mode: "plaza" },
    { token: "jwt" }, async () => Response.json(payload));
  assert.deepEqual(items.map(item => item.model), ["fixed"]);
  assert.ok(messages.some(event => event.reason === "time_pricing_unsupported"));
});

test("Sub2API plaza debug and errors do not expose credentials or response bodies", async context => {
  const messages = [];
  for (const level of ["debug", "info", "warn", "error"]) {
    context.mock.method(console, level, value => messages.push(JSON.parse(value)));
  }
  const credentials = { email: "private-user@example.com", password: "private-password", token: "private-token" };
  await collect({ ...config, id: "example", directory_mode: "auto" }, credentials, async url =>
    url.endsWith("/model-plaza") ? new Response("private upstream body", { status: 404 }) : Response.json(channel()));
  const output = JSON.stringify(messages);
  assert.ok(!output.includes("private-user@example.com"));
  assert.ok(!output.includes("private-password"));
  assert.ok(!output.includes("private-token"));
  assert.ok(!output.includes("private upstream body"));
  assert.ok(messages.some(event => event.event === "directory_source_unavailable" &&
    event.directory_mode === "auto" && event.http_status === 404));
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
      .bind("example", JSON.stringify({ ...config, id: "example", auth_mode: "password", directory_mode: "available" }), credentials, "now").run();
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

test("clearing saved model mappings restores the original name on the next collection", async context => {
  const e = env();
  const input = { ...config, directory_mode: "available" };
  const path = "/api/providers/example";
  const model_mappings = [{ pattern: "gpt-*", official_name: "official" }];
  const save = body => worker.fetch(request(path, "PUT", { ...input, ...body }), e);
  assert.equal((await save({ expectedRevision: 0, model_mappings, credentials: { token: "jwt" } })).status, 200);
  context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  assert.equal((await collectProvider(e, "example", true)).status, "success");
  const readItems = async () => (await (await worker.fetch(request("/api/snapshot"), e)).json()).providers.example.items;
  assert.deepEqual((await readItems()).map(item => [item.model, item.provider_model]), [["official", "gpt-test"]]);
  assert.equal((await save({ expectedRevision: 1, model_mappings: [] })).status, 200);
  assert.equal((await collectProvider(e, "example", true)).status, "success");
  assert.deepEqual((await readItems()).map(item => [item.model, item.provider_model]), [["gpt-test", undefined]]);
});

test("collection persists success, preserves last success on failure, and records logs", async context => {
  const e = env(), credentials = await seal({ token: "private" }, key);
  await e.DB.prepare("INSERT INTO providers (id, config, credentials, updated_at) VALUES (?, ?, ?, ?)")
    .bind("example", JSON.stringify({ ...config, id: "example", directory_mode: "available" }), credentials, "now").run();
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
      .bind(id, JSON.stringify({ ...config, id, directory_mode: "available" }), credentials, "now").run();
  }
  const mock = context.mock.method(globalThis, "fetch", async () => Response.json(channel()));
  await scheduledCollection(e);
  assert.equal(mock.mock.callCount(), 1);
  const row = await e.DB.prepare("SELECT * FROM providers WHERE id = ?").bind("active").first();
  assert.ok(row.next_run > Date.now());
  await e.DB.prepare("UPDATE providers SET lease_until = ? WHERE id = ?").bind(Date.now() + 10000, "active").run();
  await assert.rejects(() => collectProvider(e, "active", true), /正在采集/);
});
