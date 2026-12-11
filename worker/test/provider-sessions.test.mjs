import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { unseal } from "../src/credentials.js";
import { checkCookieSession, collect } from "../src/adapters.js";
import { scheduledCollection } from "../src/providers.js";
import { database } from "./d1-helper.mjs";

const key = btoa("01234567890123456789012345678901");
const form = {
  type: "newapi", auth_mode: "cookie", base_url: "https://supplier.example",
  cookie_check_path: "/session", expectedRevision: 0, credentials: { cookie: "Cookie: session=fake-first" }
};
const request = (path, method = "GET", body, headers) => new Request(`https://collector.example/api/providers${path}`, {
  method, headers, body: body === undefined ? undefined : JSON.stringify(body)
});

test("scheduled cookie checks rotate an encrypted session, pause on challenge, and resume on replacement", async t => {
  const env = { DB: database(), CREDENTIALS_KEY: key };
  const row = () => env.DB.prepare("SELECT * FROM providers WHERE id = 'example'").first();
  let response = await worker.fetch(request("/example", "PUT", form), env);
  assert.equal(response.status, 200);
  assert.ok(!(await row()).credentials.includes("fake-first"));
  const calls = [];
  let challenge = false;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    calls.push({ target, headers: new Headers(options.headers), redirect: options.redirect });
    return challenge ? new Response("verify", { status: 403, headers: { "cf-mitigated": "challenge" } }) :
      new Response("{}", { headers: { "Set-Cookie": "session=fake-rotated; Path=/; Secure" } });
  });
  await env.DB.prepare("UPDATE providers SET cookie_next_check = 1, next_run = ?, result = ?")
    .bind(Date.now() + 3600000, '{"status":"success","items":[{"price":1}]}').run();
  await scheduledCollection(env);
  let saved = await row();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, "https://supplier.example/session");
  assert.equal(calls[0].redirect, "manual");
  assert.equal(calls[0].headers.get("cookie"), "session=fake-first");
  assert.equal((await unseal(saved.credentials, key)).cookie, "session=fake-rotated");
  assert.deepEqual(JSON.parse(saved.result).items, [{ price: 1 }]);
  await scheduledCollection(env);
  assert.equal(calls.length, 1);

  challenge = true;
  await env.DB.prepare("UPDATE providers SET cookie_next_check = 1").run();
  await scheduledCollection(env);
  saved = await row();
  assert.equal(saved.session_status, "human_verification");
  assert.equal(saved.cookie_next_check, null);
  response = await worker.fetch(request("/example/collect", "POST"), env);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "human_verification");
  const listing = await (await worker.fetch(request(""), env)).text();
  assert.ok(!listing.includes("fake-rotated"));

  response = await worker.fetch(request("/example", "PUT", {
    ...form, expectedRevision: saved.revision, credentials: { cookie: "session=fake-replaced" }
  }), env);
  assert.equal(response.status, 200);
  saved = await row();
  assert.equal(saved.session_status, "");
  assert.equal((await unseal(saved.credentials, key)).cookie, "session=fake-replaced");
  assert.ok(saved.cookie_next_check > Date.now());
});

test("changing supplier origin cannot reuse a stored cookie", async () => {
  const env = { DB: database(), CREDENTIALS_KEY: key };
  assert.equal((await worker.fetch(request("/example", "PUT", form), env)).status, 200);
  const response = await worker.fetch(request("/example", "PUT", {
    ...form, base_url: "https://other.example", expectedRevision: 1, credentials: {}
  }), env);
  assert.equal(response.status, 400);
});

test("definite session expiry tries password login once and saves the replacement cookie", async () => {
  const calls = [], updates = [];
  await checkCookieSession(form, { username: "test", password: "test", cookie: "session=old" }, async (url, options) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/session") return new Response(null, { status: 302, headers: { Location: "/login" } });
    assert.equal(options.method, "POST");
    assert.equal(options.headers.get("Cookie"), null);
    return Response.json({ success: true, data: { id: 42 } }, { headers: { "Set-Cookie": "session=new; Path=/" } });
  }, async update => updates.push(update));
  assert.deepEqual(calls, ["/session", "/api/user/login"]);
  assert.deepEqual(updates, [{ cookie: "session=new", user_id: "42" }]);
});

test("an upstream transient failure does not attempt a password login", async () => {
  let requests = 0;
  await assert.rejects(checkCookieSession(form, { username: "test", password: "test", cookie: "session=valid" }, async () => {
    requests++;
    return new Response(null, { status: 503 });
  }), /HTTP 503/);
  assert.equal(requests, 1);
});

test("a rejected password fallback requests a replacement without following login redirects", async () => {
  const paths = [];
  await assert.rejects(checkCookieSession(form, { username: "test", password: "test", cookie: "session=old" },
    async (url, options) => {
      const path = new URL(url).pathname;
      paths.push(path);
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: 401 });
    }), { code: "cookie_reauth" });
  assert.deepEqual(paths, ["/session", "/api/user/login"]);
});

test("cookie-only collection sends neither verification cookies nor a bearer token", async () => {
  const paths = [];
  await collect({ ...form, id: "example", cookie_check_path: "" },
    { cookie: "session=active; cf_clearance=discard", user_id: "42" }, async (url, options) => {
      const path = new URL(url).pathname;
      paths.push(path);
      assert.equal(options.headers.get("Cookie"), "session=active");
      assert.equal(options.headers.get("Authorization"), null);
      assert.equal(options.headers.get("New-Api-User"), "42");
      return Response.json({ success: true, data: path === "/api/user/self/groups" ? {} : [] });
    });
  assert.deepEqual(paths, ["/api/user/self/groups", "/api/pricing", "/api/user/models"]);
});

const autoConfig = {
  ...form, type: "sub2api", auth_mode: "auto", id: "example",
  directory_mode: "available", available_path: "/prices", cookie_check_path: ""
};
const credentials = { cookie: "session=stored", token: "stored-jwt", email: "test@example.com", password: "fake-password" };

test("saved credential readback requires the administrator key and disables caching", async () => {
  const env = { DB: database(), CREDENTIALS_KEY: key, PROVIDER_ADMIN_KEY: "test-admin-key" };
  assert.equal((await worker.fetch(request("/example", "PUT", { ...autoConfig, credentials }), env)).status, 200);
  for (const headers of [undefined, { Authorization: "Bearer incorrect" }]) {
    const response = await worker.fetch(request("/example/credentials", "POST", undefined, headers), env);
    assert.equal(response.status, 401);
    assert.ok(!(await response.text()).includes(credentials.token));
  }
  const headers = { Authorization: "Bearer test-admin-key" };
  const response = await worker.fetch(request("/example/credentials", "POST", undefined, headers), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { credentials, revision: 1 });
  assert.equal((await worker.fetch(request("/example/credentials", "POST", undefined, headers),
    { ...env, PROVIDER_ADMIN_KEY: undefined })).status, 503);
});

test("clearing a provider removes all stored quotes", async () => {
  const env = { DB: database(), CREDENTIALS_KEY: key, PROVIDER_ADMIN_KEY: "test-admin-key" };
  assert.equal((await worker.fetch(request("/example", "PUT", { ...autoConfig, credentials }), env)).status, 200);
  await env.DB.prepare("UPDATE providers SET result = ? WHERE id = 'example'")
    .bind(JSON.stringify({ status: "success", items: [{ model: "first" }, { model: "second" }] })).run();
  assert.equal((await worker.fetch(request("/example/clear-offers", "POST", {}), env)).status, 401);
  const headers = { Authorization: "Bearer test-admin-key" };
  const response = await worker.fetch(request("/example/clear-offers", "POST", {}, headers), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { cleared: true, item_count: 2 });
  const row = await env.DB.prepare("SELECT result FROM providers WHERE id = 'example'").first();
  assert.deepEqual(JSON.parse(row.result).items, []);
});

test("clearing a provider rejects an active collection lease even when quotes are empty", async () => {
  const env = { DB: database(), CREDENTIALS_KEY: key, PROVIDER_ADMIN_KEY: "test-admin-key" };
  assert.equal((await worker.fetch(request("/example", "PUT", { ...autoConfig, credentials }), env)).status, 200);
  const headers = { Authorization: "Bearer test-admin-key" };
  for (const items of [[], [{ model: "existing" }]]) {
    await env.DB.prepare("UPDATE providers SET result = ?, lease_until = ? WHERE id = 'example'")
      .bind(JSON.stringify({ status: "success", items }), Date.now() + 60_000).run();
    const response = await worker.fetch(request("/example/clear-offers", "POST", {}, headers), env);
    assert.equal(response.status, 409);
    const row = await env.DB.prepare("SELECT result FROM providers WHERE id = 'example'").first();
    assert.deepEqual(JSON.parse(row.result).items, items);
  }
});

test("saving automatic authentication preserves the other credentials when only the JWT changes", async () => {
  const env = { DB: database(), CREDENTIALS_KEY: key };
  const save = body => worker.fetch(request("/example", "PUT", body), env);
  assert.equal((await save({ ...autoConfig, credentials })).status, 200);
  assert.equal((await save({ ...autoConfig, expectedRevision: 1, credentials: { token: "updated-jwt" } })).status, 200);
  const row = await env.DB.prepare("SELECT config, credentials FROM providers WHERE id = 'example'").first();
  assert.equal(JSON.parse(row.config).auth_mode, "auto");
  assert.deepEqual(await unseal(row.credentials, key), { ...credentials, token: "updated-jwt" });
});

for (const accepted of ["cookie", "jwt", "password"]) {
  test(`automatic authentication stops after ${accepted} succeeds`, async () => {
    const attempts = [], updates = [];
    const initial = { ...credentials };
    const prices = () => Response.json({ code: 0, data: [] });
    await collect(autoConfig, initial, async (url, options) => {
      const path = new URL(url).pathname;
      if (path === "/api/v1/auth/login") {
        attempts.push("password-login");
        assert.equal(options.headers.get("Cookie"), null);
        assert.equal(options.headers.get("Authorization"), null);
        return Response.json({ data: { access_token: "new-token" } });
      }
      assert.equal(path, "/prices");
      const cookie = options.headers.get("Cookie");
      const bearer = options.headers.get("Authorization");
      assert.ok(!(cookie && bearer));
      const method = cookie ? "cookie" : bearer === "Bearer stored-jwt" ? "jwt" : "password";
      attempts.push(method);
      return method === accepted ? prices() : new Response(null, { status: 401 });
    }, async update => updates.push(update), () => {});
    assert.deepEqual(attempts, {
      cookie: ["cookie"], jwt: ["cookie", "jwt"], password: ["cookie", "jwt", "password-login", "password"]
    }[accepted]);
    assert.deepEqual(initial, credentials);
    assert.deepEqual(updates, []);
  });
}

test("a challenge or temporary failure stops automatic authentication without trying other credentials", async () => {
  for (const status of [403, 429, 503]) {
    let calls = 0;
    await assert.rejects(collect(autoConfig, { ...credentials }, async () => {
      calls++;
      return new Response(null, { status, headers: status === 403 ? { "cf-mitigated": "challenge" } : {} });
    }, undefined, () => {}), { status });
    assert.equal(calls, 1);
  }
});

test("scheduled keepalive leaves JWT fallback to collection when the cookie expires", async t => {
  const env = { DB: database(), CREDENTIALS_KEY: key };
  const save = await worker.fetch(request("/example", "PUT", {
    ...autoConfig, cookie_check_path: "/session", credentials
  }), env);
  assert.equal(save.status, 200);
  await env.DB.prepare("UPDATE providers SET cookie_next_check = 1, next_run = ?")
    .bind(Date.now() + 3600000).run();
  const paths = [];
  t.mock.method(globalThis, "fetch", async url => {
    paths.push(new URL(url).pathname);
    return new Response(null, { status: 401 });
  });
  await scheduledCollection(env);
  const row = await env.DB.prepare("SELECT session_status, cookie_next_check FROM providers WHERE id = 'example'").first();
  assert.deepEqual(paths, ["/session"]);
  assert.equal(row.session_status, "cookie_expired");
  assert.ok(row.cookie_next_check > Date.now());
});
