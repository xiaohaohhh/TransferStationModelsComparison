import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { database } from "./d1-helper.mjs";
import { settingsStore } from "../src/storage.js";
import { modelMaker, modelSeries, normalizeModelName, normalizeRuleText } from "../src/model-series.js";

const key = btoa("01234567890123456789012345678901");
const fetched = new Date().toISOString();

function env() { return { DB: database(), CREDENTIALS_KEY: key }; }

function request(path) {
  return new Request(`https://collector.example${path}`, { headers: { "Content-Type": "application/json" } });
}

const token = (model, input, output, extra = {}) => ({
  model, billing_mode: "token", input_price: input, output_price: output,
  per_request_price: null, effective_rate_multiplier: 0.5, ...extra
});

async function addProvider(e, id, items, options = {}) {
  await e.DB.prepare("INSERT INTO providers (id, config, updated_at, result) VALUES (?, ?, ?, ?)")
    .bind(id, JSON.stringify({ id, name: id, interval_minutes: options.interval ?? 360 }), "now",
      JSON.stringify({ status: options.status || "success", fetched_at: options.fetched_at || fetched,
        data_fetched_at: options.fetched_at || fetched, items })).run();
}

async function publish(e, settings) {
  const store = await settingsStore(e);
  await store.get();
  await store.put("published", JSON.stringify({ version: 1, ...settings }));
}

async function get(e, path) {
  const res = await worker.fetch(request(path), e);
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test("model helpers keep the viewer's maker and series grouping", () => {
  assert.equal(normalizeModelName(" Claude_Fable 5 "), "claude-fable-5");
  assert.equal(modelMaker("claude-fable-5"), "Anthropic");
  assert.equal(modelMaker("gpt-5.1-sol"), "OpenAI");
  assert.equal(modelMaker("qwen3-coder-plus"), "Qwen");
  assert.equal(modelSeries("gpt-5.1-sol-2026-01"), "gpt-5.1-sol");
  assert.equal(modelSeries("claude-fable-5-1"), "claude-fable-5.1");
  assert.equal(modelSeries("gpt-5-thinking"), "gpt-5-thinking");
});

test("cheapest returns one exact model with tie candidates and cache headers", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("claude-fable-5", 1, 2, { group: "vip" })]);
  await addProvider(e, "beta", [
    token("claude-fable-5", 1, 2, { group: "vip" }),
    token("claude-fable-5", 5, 5, { group: "svip" })
  ]);
  const { body, headers } = await get(e, "/api/cheapest?model=Claude_Fable_5");
  assert.equal(headers.get("cache-control"), "public, max-age=60, s-maxage=60");
  assert.equal(body.aggregation, "model");
  assert.equal(body.billing_mode, "token");
  assert.equal(body.total, 1);
  assert.equal(body.items[0].model, "claude-fable-5");
  assert.equal(body.items[0].price, 3);
  assert.equal(body.items[0].price_basis, "input+output");
  assert.deepEqual(body.items[0].candidates.map(item => item.provider).sort(), ["alpha", "beta"]);
  assert.equal(body.items[0].candidates.length, 2);
});

test("cheapest listing keeps token and per-request prices apart", async () => {
  const e = env();
  await addProvider(e, "alpha", [
    token("gpt-5", 1, 2),
    { model: "gpt-5", billing_mode: "per_request", per_request_price: 0.9,
      input_price: null, output_price: null, effective_rate_multiplier: 1 }
  ]);
  const tokenResult = await get(e, "/api/cheapest");
  assert.equal(tokenResult.body.items.length, 1);
  assert.equal(tokenResult.body.items[0].price, 3);
  const perRequest = await get(e, "/api/cheapest?billing_mode=per_request");
  assert.equal(perRequest.body.items.length, 1);
  assert.equal(perRequest.body.items[0].price, 0.9);
  assert.equal(perRequest.body.items[0].price_basis, "per_request");
  assert.equal((await get(e, "/api/cheapest?billing_mode=banana")).status, 400);
});

test("aggregate mode merges versions under one series and lists member models", async () => {
  const e = env();
  await addProvider(e, "alpha", [
    token("claude-fable-5", 2, 2),
    token("claude-fable-5-1", 1, 1),
    token("gpt-5.1-sol", 4, 4)
  ]);
  const { body } = await get(e, "/api/cheapest?aggregate=1");
  assert.equal(body.aggregation, "series");
  assert.equal(body.total, 3);
  const fable = body.items.find(item => item.series === "claude-fable-5.1");
  assert.equal(fable.model, "claude-fable-5-1");
  assert.equal(fable.price, 2);
  assert.deepEqual(fable.models, ["claude-fable-5-1"]);
  assert.equal(fable.maker, "Anthropic");
  assert.ok(body.items.some(item => item.series === "claude-fable-5" && item.price === 4));
});

test("cheapest skips deleted, disabled, ignored and expired quotes by default", async () => {
  const e = env();
  await addProvider(e, "live", [
    token("gpt-5", 3, 3),
    token("gpt-5", 1, 1, { ignored: true }),
    token("gpt-5", 2, 2, { suspected_expired: true })
  ], { status: "failed" });
  await addProvider(e, "off", [token("gpt-5", 0.1, 0.1)]);
  await addProvider(e, "gone", [token("gpt-5", 0.1, 0.1)]);
  await publish(e, { disabledProviders: ["off"], deletedProviders: ["gone"] });

  const { body } = await get(e, "/api/cheapest?model=gpt-5");
  assert.equal(body.total, 1);
  assert.equal(body.items[0].provider, "live");
  assert.equal(body.items[0].price, 6);
  assert.equal(body.items[0].provider_status, "failed");

  const relaxed = await get(e, "/api/cheapest?model=gpt-5&include_ignored=true&include_expired=true");
  assert.equal(relaxed.body.total, 1);
  assert.equal(relaxed.body.items[0].price, 2);
  assert.equal(relaxed.body.items[0].candidates.length, 1);
});

test("aggregate mode applies provider ignore rules and narrows by query", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("gpt-5-thinking", 1, 1), token("claude-fable-5", 2, 2)]);
  await addProvider(e, "beta", [token("gpt-5", 9, 9)]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "alpha", kind: "series", values: ["gpt-5"] }] });

  const { body } = await get(e, "/api/cheapest");
  const series = body.items.map(item => item.model);
  const gpt = body.items.find(item => item.model === "gpt-5");
  assert.equal(gpt.provider, "beta", JSON.stringify(body.items));
  assert.equal(gpt.price, 18);
  assert.ok(series.includes("claude-fable-5"));

  const searched = await get(e, "/api/cheapest?q=anthropic");
  assert.equal(searched.body.total, 1);
  assert.equal(searched.body.items[0].model, "claude-fable-5");
});

test("aggregate mode applies an ignore rule to every provider", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("gpt-5-thinking", 1, 1), token("claude-fable-5", 2, 2)]);
  await addProvider(e, "beta", [token("gpt-5", 9, 9)]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "*", kind: "series", values: ["gpt-5"] }] });

  const { body } = await get(e, "/api/cheapest?aggregate=true");
  assert.ok(!body.items.some(item => item.series === "gpt-5"));
  assert.ok(body.items.some(item => item.series === "claude-fable-5"));
});

test("aggregate mode keeps all-provider rules effective after normalization", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("gpt-5", 1, 1)]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "＊", kind: "series", values: ["gpt-5"] }] });

  const { body } = await get(e, "/api/cheapest?aggregate=true");
  assert.equal(body.total, 0);
});

test("group rules tolerate invisible and display-only whitespace variants", () => {
  const canonical = "DeepSeek·烧心wb组";
  const variants = [
    "DeepSeek\u3000烧心wb组",
    "DeepSeek\u00a0\u00a0烧心wb组",
    "\u200bDeepSeek 烧心wb组\u200b",
    " DeepSeek\t烧心wb组\n",
    "ＤｅｅｐＳｅｅｋ　烧心ｗｂ组"
  ];
  for (const value of variants) assert.equal(normalizeRuleText(value), normalizeRuleText(canonical), value);
  assert.equal(normalizeRuleText("DeepSeek 烧心 wb 组"), normalizeRuleText(canonical));
  assert.equal(normalizeRuleText("DeepSeek 烧心wb 组"), normalizeRuleText("DeepSeek 烧心 wb组"));
  assert.notEqual(normalizeRuleText("DeepSeek·烧心wb组"), normalizeRuleText("DeepSeek·烧心wb组备用"));
  assert.equal(normalizeRuleText("\u200b\u3000\t\n"), "");
});

test("aggregate mode applies normalized group ignore rules", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("deepseek-v4", 3, 3, { group: "DeepSeek·烧心wb组" })]);
  await addProvider(e, "beta", [token("deepseek-v4", 2, 2, { group: "DeepSeek·烧心wb组备用" })]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "alpha", kind: "group",
    values: [" ＤｅｅｐＳｅｅｋ\u3000\u200b烧心 wb 组 "] }] });

  for (const suffix of ["", "?aggregate=true"]) {
    const { body } = await get(e, `/api/cheapest${suffix}`);
    assert.equal(body.total, 1, suffix);
    assert.deepEqual(body.items[0].candidates.map(item => [item.provider, item.group]),
      [["beta", "DeepSeek·烧心wb组备用"]], suffix);
  }
});

test("rules that normalize to empty are rejected instead of matching empty groups", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("deepseek-v4", 1, 1)]);

  for (const group of ["\u200b", " \u3000 ", "\u0000\u200b"]) {
    const response = await worker.fetch(new Request("https://collector.example/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 0, hiddenModels: [], group: "maker",
        ignoreRules: [{ id: "r1", provider: "alpha", kind: "group", values: [group] }],
        disabledProviders: [], deletedProviders: [] })
    }), e);
    assert.equal(response.status, 400, JSON.stringify(group));
  }
  for (const provider of ["\u200b", " \u3000 ", "\u0000\u200b"]) {
    const response = await worker.fetch(new Request("https://collector.example/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: 0, hiddenModels: [], group: "maker",
        ignoreRules: [{ id: "r1", provider, kind: "group", values: ["target"] }],
        disabledProviders: [], deletedProviders: [] })
    }), e);
    assert.equal(response.status, 400, JSON.stringify(provider));
  }
  assert.equal((await get(e, "/api/cheapest?aggregate=true")).body.total, 1);
});

test("a series ignore rule matches any of its values without filtering other models", async () => {
  const e = { DB: database(), CREDENTIALS_KEY: key, SETTINGS: { get: async () => null } };
  await addProvider(e, "alpha", [
    token("gpt-5", 1, 1, { provider: "alpha" }),
    token("gpt-5-thinking", 1, 1, { provider: "alpha" }),
    token("claude-fable-5", 2, 2, { provider: "alpha" }),
    token("qwen3-coder-plus", 3, 3, { provider: "alpha" })
  ]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "alpha", kind: "series",
    values: ["gpt-5", "claude-fable-5"] }] });

  const { body } = await get(e, "/api/cheapest");
  assert.deepEqual(body.items.map(item => item.model), ["qwen3-coder-plus"]);
});

test("a group ignore rule matches any of its values", async () => {
  const e = { DB: database(), CREDENTIALS_KEY: key, SETTINGS: { get: async () => null } };
  await addProvider(e, "alpha", [
    token("deepseek-v4", 1, 1, { provider: "alpha", group: "vip" }),
    token("deepseek-v4-lite", 2, 2, { provider: "alpha", group: "svip" }),
    token("deepseek-v4-pro", 3, 3, { provider: "alpha", group: "standard" })
  ]);
  await publish(e, { ignoreRules: [{ id: "r1", provider: "alpha", kind: "group",
    values: ["vip", "svip"] }] });

  const { body } = await get(e, "/api/cheapest");
  assert.deepEqual(body.items.map(item => item.model), ["deepseek-v4-pro"]);
});

test("cheapest paginates and flags stale snapshots", async () => {
  const e = env();
  const old = new Date(Date.now() - 30 * 86400000).toISOString();
  await addProvider(e, "alpha", [
    token("model-a", 3, 3), token("model-b", 1, 1), token("model-c", 2, 2)
  ], { fetched_at: old, interval: 60 });
  const first = await get(e, "/api/cheapest?limit=2");
  assert.equal(first.body.total, 3);
  assert.equal(first.body.items.length, 2);
  assert.deepEqual(first.body.items.map(item => item.model), ["model-b", "model-c"]);
  assert.equal(first.body.items[0].stale, true);
  const next = await get(e, "/api/cheapest?limit=2&offset=2");
  assert.deepEqual(next.body.items.map(item => item.model), ["model-a"]);
  assert.equal((await get(e, "/api/cheapest?limit=0")).status, 400);
});

test("cheapest never exposes provider credentials", async () => {
  const e = env();
  await addProvider(e, "alpha", [token("gpt-5", 1, 1)]);
  const res = await worker.fetch(request("/api/cheapest"), e);
  const text = await res.text();
  assert.ok(!text.includes("CREDENTIALS_KEY"));
  assert.ok(!text.includes("private"));
});
