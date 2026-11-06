import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { database } from "./d1-helper.mjs";
import { settingsStore } from "../src/storage.js";
import { seal, unseal } from "../src/credentials.js";
import { parseSub2API, parseNewAPI, applyGovernance, collect } from "../src/adapters.js";
import { collectProvider, scheduledCollection, reconcileAuthModes } from "../src/providers.js";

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
  const payload = channel(); payload.data[0].status = "inactive";
  assert.equal(parseSub2API("example", payload).length, 0);
  assert.throws(() => parseSub2API("example", { code: 0, data: {} }));
  assert.throws(() => parseSub2API("example", channel(-1)));
});

test("New API enforces authoritative empty model lists and per-request pricing", () => {
  const pricing = { success: true, data: [{ model_name: "model", model_ratio: 2, completion_ratio: 1.5 }] };
  assert.equal(parseNewAPI("example", pricing, { vip: { ratio: 0.5 } }, []).length, 0);
  const item = parseNewAPI("example", pricing, { vip: { ratio: 0.5 } }, ["model"])[0];
  assert.equal(item.input_price, 2); assert.equal(item.output_price, 3);
  assert.equal(item.provider, "example");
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
      if (path === "/api/pricing") return Response.json({ success: true, data: [{ model_name: "gpt-test", model_ratio: 2, completion_ratio: 1.5 }] });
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
  assert.equal((await e.DB.prepare("SELECT * FROM collection_logs").all()).results.length, 2);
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
