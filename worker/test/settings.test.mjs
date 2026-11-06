import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

const ORIGIN = "https://transfer-station-models-comparison.pages.dev";

class MemoryKV {
  constructor() {
    this.values = new Map();
  }

  async get(key, type) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    return type === "json" ? JSON.parse(value) : value;
  }

  async put(key, value) {
    this.values.set(key, value);
  }
}

function settingsRequest(method, body) {
  return new Request("https://settings.example/api/settings", {
    method,
    headers: { Origin: ORIGIN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

function basePayload(overrides = {}) {
  return {
    expectedVersion: 0,
    hiddenModels: [],
    group: "maker",
    ignoreRules: [],
    note: "",
    ...overrides
  };
}

test("publishes and reads provider policies", async () => {
  const env = { SETTINGS: new MemoryKV() };
  const putResponse = await worker.fetch(settingsRequest("PUT", basePayload({
    disabledProviders: ["wanju"],
    deletedProviders: ["legacy"]
  })), env);
  assert.equal(putResponse.status, 200);

  const getResponse = await worker.fetch(settingsRequest("GET"), env);
  assert.equal(getResponse.status, 200);
  const published = await getResponse.json();
  assert.deepEqual(published.disabledProviders, ["wanju"]);
  assert.deepEqual(published.deletedProviders, ["legacy"]);
});

test("keeps older clients compatible and returns empty provider lists", async () => {
  const env = { SETTINGS: new MemoryKV() };
  const putResponse = await worker.fetch(settingsRequest("PUT", basePayload()), env);
  assert.equal(putResponse.status, 200);

  const getResponse = await worker.fetch(settingsRequest("GET"), env);
  const published = await getResponse.json();
  assert.deepEqual(published.disabledProviders, []);
  assert.deepEqual(published.deletedProviders, []);
});

test("returns provider defaults for legacy stored config", async () => {
  const env = { SETTINGS: new MemoryKV() };
  await env.SETTINGS.put("published", JSON.stringify({
    version: 3,
    publishedAt: "2026-11-06T09:00:00+08:00",
    note: "legacy",
    hiddenModels: [],
    group: "maker",
    ignoreRules: [],
    expiredHistory: [],
    history: []
  }));

  const getResponse = await worker.fetch(settingsRequest("GET"), env);
  const published = await getResponse.json();
  assert.deepEqual(published.disabledProviders, []);
  assert.deepEqual(published.deletedProviders, []);
});

test("rejects invalid provider names", async () => {
  const env = { SETTINGS: new MemoryKV() };
  const putResponse = await worker.fetch(settingsRequest("PUT", basePayload({
    disabledProviders: [" "]
  })), env);
  assert.equal(putResponse.status, 400);
});
