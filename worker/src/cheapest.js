import { readSettings, policies } from "./storage.js";
import { ignoreRuleSeries, modelMaker, modelSeries, normalizeModelName, normalizeRuleText } from "./model-series.js";

const BILLING_MODES = new Set(["token", "per_request", "image"]);
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

export function comparablePrice(item) {
  if (item.billing_mode === "token") {
    if (item.input_price == null || item.output_price == null) return null;
    const value = Number(item.input_price) + Number(item.output_price);
    return Number.isFinite(value) ? value : null;
  }
  if (item.billing_mode === "per_request" || item.billing_mode === "image") {
    if (item.per_request_price == null) return null;
    const value = Number(item.per_request_price);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

export function priceBasis(mode) {
  return mode === "token" ? "input+output" : "per_request";
}

function ignoreRuleMatches(item, rules) {
  return (rules || []).some(rule => {
    const provider = normalizeRuleText(rule.provider);
    if (!provider || (provider !== "*" && provider !== normalizeRuleText(item.provider)) ||
        !Array.isArray(rule.values)) return false;
    return (rule.models || []).some(value => ignoreRuleSeries(value) === ignoreRuleSeries(item.model)) ||
      (rule.groups || []).some(value => normalizeRuleText(value) === normalizeRuleText(item.group)) ||
      (rule.values || []).some(value => rule.kind === "series"
      ? ignoreRuleSeries(value) === ignoreRuleSeries(item.model)
      : rule.kind === "group" && normalizeRuleText(value) === normalizeRuleText(item.group));
  });
}

function readFlag(params, name) {
  const value = params.get(name);
  return value === "1" || value === "true";
}

function readInteger(params, name, fallback, min, max) {
  const raw = params.get(name);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须为 ${min} 至 ${max} 的整数`);
  }
  return value;
}

function compareText(a, b) {
  return String(a || "").localeCompare(String(b || ""), "zh-CN");
}

function compareRecords(a, b) {
  return a.price - b.price || compareText(a.provider, b.provider) ||
    compareText(a.channel, b.channel) || compareText(a.model, b.model);
}

function fetchedAtOf(result) {
  return result.data_fetched_at || result.fetched_at || null;
}

function staleOf(fetchedAt, intervalMinutes, now) {
  if (!fetchedAt) return null;
  const time = Date.parse(fetchedAt);
  if (!Number.isFinite(time)) return true;
  return now - time > 2 * (intervalMinutes || 360) * 60000;
}

function makeRecord(item, providerId, result, config, now) {
  const mode = item.billing_mode || "token";
  const dataFetchedAt = fetchedAtOf(result) || item.data_fetched_at || null;
  return {
    model: item.model,
    ...(item.provider_model ? { provider_model: item.provider_model } : {}),
    provider: item.provider || providerId,
    channel: item.channel || "",
    group: item.group || "",
    billing_mode: mode,
    input_price: item.input_price ?? null,
    output_price: item.output_price ?? null,
    per_request_price: item.per_request_price ?? null,
    effective_rate_multiplier: item.effective_rate_multiplier ?? null,
    price: comparablePrice(item),
    price_basis: priceBasis(mode),
    data_fetched_at: dataFetchedAt,
    stale: staleOf(dataFetchedAt, config.interval_minutes, now),
    provider_status: result.status || "unknown"
  };
}

export async function cheapest(env, url, now = Date.now()) {
  const params = url.searchParams;
  const mode = params.get("billing_mode") || "token";
  if (!BILLING_MODES.has(mode)) throw new Error("billing_mode 仅支持 token、per_request、image");
  const aggregate = readFlag(params, "aggregate");
  const includeExpired = readFlag(params, "include_expired");
  const includeIgnored = readFlag(params, "include_ignored");
  const limit = readInteger(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = readInteger(params, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const wantedModel = params.get("model") ? normalizeModelName(params.get("model")) : "";
  const query = normalizeModelName(params.get("q") || "");

  const settings = await readSettings(env);
  const { results } = await env.DB.prepare("SELECT * FROM providers ORDER BY id").all();
  const groups = new Map();
  let latest = "";

  for (const row of results) {
    const policy = policies(settings, row.id);
    if (policy.deleted) continue;
    const result = JSON.parse(row.result);
    const fetchedAt = fetchedAtOf(result);
    if (fetchedAt > latest) latest = fetchedAt;
    if (policy.disabled) continue;
    const config = JSON.parse(row.config);
    for (const item of result.items || []) {
      const itemMode = item.billing_mode || "token";
      if (itemMode !== mode) continue;
      if (!includeIgnored && item.ignored) continue;
      if (!includeExpired && item.suspected_expired) continue;
      if (ignoreRuleMatches(item, settings.ignoreRules)) continue;
      const series = modelSeries(item.model);
      const maker = modelMaker(item.model);
      const normalized = normalizeModelName(item.model);
      if (wantedModel && normalized !== wantedModel) continue;
      if (query && ![normalized, series, normalizeModelName(maker)].some(value => value.includes(query))) continue;
      const record = makeRecord(item, row.id, result, config, now);
      if (record.price == null) continue;
      const key = aggregate ? `${maker}|${mode}|${series}` : normalized;
      let group = groups.get(key);
      if (!group) {
        group = { key, series, maker, records: [] };
        groups.set(key, group);
      }
      group.records.push(record);
    }
  }

  const items = [];
  for (const group of groups.values()) {
    group.records.sort(compareRecords);
    const primary = group.records[0];
    const candidates = group.records.filter(record => record.price === primary.price);
    const entry = { ...primary, candidates };
    if (aggregate) {
      const models = [...new Set(group.records.map(record => record.model))].sort(compareText);
      Object.assign(entry, { series: group.series, maker: group.maker, models });
    }
    items.push(entry);
  }
  items.sort((a, b) => a.price - b.price ||
    compareText(a.maker || "", b.maker || "") ||
    compareText(a.series || a.model, b.series || b.model) ||
    compareText(a.model, b.model));

  return {
    generated_at: latest || null,
    source: "cloudflare-d1",
    aggregation: aggregate ? "series" : "model",
    billing_mode: mode,
    total: items.length,
    limit,
    offset,
    items: items.slice(offset, offset + limit)
  };
}
