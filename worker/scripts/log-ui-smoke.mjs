import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const baseURL = process.env.LOG_UI_URL || "http://127.0.0.1:8799/price-viewer.html";
const screenshot = fileURLToPath(new URL("../.wrangler/log-ui-smoke.png", import.meta.url));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });

try {
  await page.goto(baseURL, { waitUntil: "networkidle", timeout: 60000 });
  await page.getByRole("link", { name: "供应商" }).click();

  await page.evaluate(() => {
    const detail = {
      kind: "run", message: "Sub2API Token 价格无效", trace_id: "trace-ui-demo",
      debug: JSON.stringify({ trace_id: "trace-ui-demo", events: [
        { level: "debug", event: "collection_started", auth_mode: "password" },
        { level: "debug", event: "login_response", http_status: 200, token_received: true },
        { level: "debug", event: "price_validation_failed", model: "gpt-test", stage: "token_price" }
      ] })
    };
    window.__showLogs({
      logs: [{ status: "failed", created_at: new Date().toISOString(), detail: JSON.stringify(detail) }]
    });
  });

  const dialog = page.locator(".cloud-log-dialog");
  await assert.doesNotReject(() => dialog.waitFor({ state: "visible" }));
  assert.equal(await page.locator(".cloud-log-entry").count(), 1);
  assert.equal(await page.locator("[data-log-filter]").count(), 3);
  assert.match(await page.locator("#collectionLogTrace").innerText(), /trace-ui-demo/);
  await page.locator('[data-log-filter="debug"]').click();
  await page.locator("#collectionLogSearch").fill("price_validation_failed");
  await page.locator("#collectionLogSearch").blur();
  await page.waitForTimeout(200);
  await assert.doesNotReject(() => page.locator(".cloud-log-entry").first().waitFor({ state: "visible" }));
  assert.match(await page.locator("#collectionLogList").innerText(), /price_validation_failed/);
  await page.locator(".cloud-log-entry summary").click();
  assert.match(await page.locator(".cloud-log-entry pre").innerText(), /login_response/);
  assert.deepEqual(errors, []);
  await mkdir(new URL("../.wrangler/", import.meta.url), { recursive: true });
  await page.screenshot({ path: screenshot, fullPage: false });
  process.stdout.write(`log UI smoke passed: ${screenshot}\n`);
} finally {
  await browser.close();
}
