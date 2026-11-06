const endpoint = process.env.COLLECTOR_URL || "https://model-price-collector-settings-api.10440180706719.workers.dev";
const request = async (route, method = "GET", body) => {
  const response = await fetch(endpoint + route, {
    method, headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
  return result;
};
const { providers } = await request("/api/providers");
let failures = 0;
for (const id of ["aicat", "wanju", "aicodelink"]) {
  const provider = providers.find(item => item.id === id);
  if (!provider) throw new Error(`Missing seeded supplier: ${id}`);
  const prefix = id.toUpperCase();
  const credentials = {};
  const mapping = { email: "EMAIL", password: "PASSWORD", cookie: "COOKIE", token: "PERSONAL_TOKEN", username: "USERNAME", user_id: "USER_ID" };
  for (const [key, suffix] of Object.entries(mapping)) {
    const value = process.env[`${prefix}_${suffix}`];
    if (value) credentials[key] = value;
  }
  if (id !== "aicodelink" && (!credentials.email || !credentials.password)) throw new Error(`Missing credentials for ${id}`);
  if (id === "aicodelink" && !credentials.token && (!credentials.username || !credentials.password)) throw new Error("Missing New API credentials");
  const base_url = id === "aicodelink" ? process.env.AICODELINK_BASE_URL : provider.base_url;
  if (!base_url) throw new Error(`Missing base URL for ${id}`);
  await request(`/api/providers/${id}`, "PUT", { ...provider, base_url, credentials, expectedRevision: provider.revision });
  if (!provider.enabled) { console.log(`${id}: credentials migrated; supplier remains disabled`); continue; }
  const result = await request(`/api/providers/${id}/collect`, "POST");
  console.log(`${id}: ${result.status}, ${result.item_count} prices`);
  if (result.status !== "success") failures++;
}
if (failures) throw new Error(`${failures} cloud collections failed; credentials were migrated`);
