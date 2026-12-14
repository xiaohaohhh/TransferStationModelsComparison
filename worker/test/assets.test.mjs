import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import worker from "../src/index.js";

test("serves the current viewer stylesheet through the Worker asset route", async () => {
  const css = await readFile(new URL("../../web/price-viewer.css", import.meta.url), "utf8");
  const html = await readFile(new URL("../../web/price-viewer.html", import.meta.url), "utf8");
  assert.match(html, /href="price-viewer\.css"/);
  assert.doesNotMatch(html, /m3-expressive\.css/);

  const request = new Request("https://collector.example/price-viewer.css");
  const response = await worker.fetch(request, {
    ASSETS: { fetch: async assetRequest => assetRequest.url.endsWith("/price-viewer.css")
      ? new Response(css, { headers: { "content-type": "text/css" } })
      : new Response("Not found", { status: 404 }) }
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), css);
});

test("maps the public price-viewer route to the Worker-served web entry", async () => {
  let requestedPath = "";
  const response = await worker.fetch(new Request("https://collector.example/price-viewer"), {
    ASSETS: { fetch: async assetRequest => {
      requestedPath = new URL(assetRequest.url).pathname;
      return new Response("<h1>viewer entry</h1>", { headers: { "content-type": "text/html" } });
    } }
  });
  assert.equal(response.status, 200);
  assert.equal(requestedPath, "/price-viewer.html");
});
