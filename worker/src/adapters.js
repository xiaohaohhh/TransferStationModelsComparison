import { authMode, authModes, isVerificationCookie } from "./credentials.js";
import { applyModelMappings } from "./model-mappings.js";

const rounded = value => Math.round(value * 10000) / 10000;
const modelName = model => String(model.name || model.model || model.id || model.display_name || "").trim();
const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const numericValue = value => typeof value === "number" ? value :
  typeof value === "string" && decimal.test(value.trim()) ? Number(value) : NaN;
const usableNumber = value => {
  const number = numericValue(value);
  return Number.isFinite(number) && number >= 0;
};
const priceType = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
const missingPrice = value => value === null || value === undefined || value === "";
const availablePath = config => config.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai";
const modelPlazaPath = config => config.model_plaza_path || "/api/v1/model-plaza";
const groupCatalogPath = config => config.group_catalog_path || "/api/v1/groups/available";
const directoryMode = config => config.directory_mode || "auto";

export function normalizeHiddenGroups(value) {
  if (value === undefined || value === null || value === "") return [];
  if (!Array.isArray(value) || value.length > 50) throw new Error("隐藏分组必须为最多 50 项的数组");
  const groups = new Map();
  for (const raw of value) {
    let name, rateMultiplier, sourceGroup, billingMode;
    if (typeof raw === "string") {
      const parts = raw.split("|");
      if (parts.length !== 3 && parts.length !== 4) throw new Error("隐藏分组格式必须为 目标分组|倍率|来源分组[|计费方式]");
      [name, rateMultiplier, sourceGroup, billingMode = ""] = parts.map(part => part.trim());
    } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      name = String(raw.name ?? "").trim();
      rateMultiplier = raw.rate_multiplier;
      sourceGroup = String(raw.source_group ?? "").trim();
      billingMode = String(raw.billing_mode ?? "").trim();
    } else {
      throw new Error("隐藏分组必须是文本行或对象");
    }
    if (!name || name.length > 100 || /[|\u0000-\u001f\u007f]/.test(name)) throw new Error("隐藏分组名称无效");
    if (!sourceGroup || sourceGroup.length > 100 || /[|\u0000-\u001f\u007f]/.test(sourceGroup)) throw new Error("隐藏分组来源分组无效");
    if (!usableNumber(rateMultiplier)) throw new Error("隐藏分组倍率必须是有限非负数");
    if (billingMode && !["token", "per_request", "image"].includes(billingMode)) throw new Error("隐藏分组计费方式无效");
    if (groups.has(name)) throw new Error(`隐藏分组目标重复：${name}`);
    const rate = numericValue(rateMultiplier);
    groups.set(name, { name, rate_multiplier: rate, source_group: sourceGroup, billing_mode: billingMode });
  }
  return [...groups.values()].map(group =>
    `${group.name}|${String(group.rate_multiplier)}|${group.source_group}${group.billing_mode ? `|${group.billing_mode}` : ""}`);
}

function debug(event, sink) {
  const entry = { level: "debug", ...event };
  console.debug(JSON.stringify(entry));
  if (sink) sink(entry);
}

function diagnosticMessage(entry) {
  const fields = Object.entries(entry).filter(([key]) => !["level", "trace_id", "provider"].includes(key))
    .map(([key, value]) => `${key}=${typeof value === "boolean" ? (value ? "true" : "false") : String(value)}`);
  return [`[debug] ${entry.event}`, ...fields].join(" · ");
}

function peakActive(group, now) {
  const parts = value => /^\d{2}:\d{2}$/.test(value || "") ? value.split(":").map(Number) : null;
  const start = parts(group.peak_start), end = parts(group.peak_end);
  if (!group.peak_rate_enabled || !start || !end || [...start, ...end].some(n => n < 0) ||
      start[0] > 23 || end[0] > 23 || start[1] > 59 || end[1] > 59) return false;
  const begin = start[0] * 60 + start[1], finish = end[0] * 60 + end[1];
  const time = new Date(now.getTime() + 8 * 3600000);
  const minute = time.getUTCHours() * 60 + time.getUTCMinutes();
  return begin < finish && minute >= begin && minute < finish;
}

export function parseSub2API(id, payload, config = {}, now = new Date(), traceID = crypto.randomUUID(), onDebug) {
  if ((payload.code !== undefined && payload.code !== 0) || payload.success === false || !Array.isArray(payload.data)) {
    debug({ event: "upstream_response_invalid", trace_id: traceID, provider: id, evidence: "missing_channel_list" }, onDebug);
    throw new Error("Sub2API 未返回有效渠道列表");
  }
  const items = []; let channels = 0, groups = 0, modelsSeen = 0, pricesSeen = 0, skipped = 0;
  for (const channel of payload.data) {
    if (channel.status && channel.status.toLowerCase() !== "active") continue;
    channels += 1;
    for (const platform of channel.platforms || []) {
      for (const group of platform.groups || []) {
        if (group.platform && platform.platform && group.platform.trim().toLowerCase() !== platform.platform.trim().toLowerCase()) continue;
        groups += 1;
        const models = group.supported_models?.length ? group.supported_models :
          group.models?.length ? group.models : platform.supported_models || [];
        for (const model of models) {
          modelsSeen += 1;
          if (!modelName(model) || !model.pricing) { skipped += 1; continue; }
          const p = model.pricing, mode = p.billing_mode || "token";
          const baseRate = group.rate_multiplier ?? 1;
          let rate = group.user_rate_multiplier ?? baseRate;
          const peak = mode === "token" && peakActive(group, now) ? group.peak_rate_multiplier ?? 1 : 1;
          if (!usableNumber(baseRate) || !usableNumber(rate) || !usableNumber(peak)) {
            debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "group_rate",
              billing_mode: mode, base_rate_type: priceType(baseRate), base_rate_valid: usableNumber(baseRate),
              group_rate_type: priceType(rate), group_rate_valid: usableNumber(rate),
              peak_rate_type: priceType(peak), peak_rate_valid: usableNumber(peak) }, onDebug);
            throw new Error("Sub2API 分组倍率无效");
          }
          rate = numericValue(rate);
          const numericBaseRate = numericValue(baseRate);
          const numericPeak = numericValue(peak);
          const item = {
            provider: id, channel: String(channel.name || "").trim(), group: String(group.name || "").trim(),
            platform: String(model.platform || group.platform || platform.platform || "").trim(),
            model: modelName(model), billing_mode: mode, rate_multiplier: rate,
            base_rate_multiplier: numericBaseRate, user_rate_multiplier: group.user_rate_multiplier === undefined ? undefined : rate,
            effective_rate_multiplier: rate * numericPeak, input_price: null, output_price: null, per_request_price: null,
            peak_enabled: Boolean(group.peak_rate_enabled), peak_multiplier: String(group.peak_rate_multiplier ?? 0),
            peak_start: group.peak_start || "", peak_end: group.peak_end || "", intervals: p.intervals?.length || 0
          };
          if (mode === "token") {
            pricesSeen += 1;
            if (missingPrice(p.input_price) || missingPrice(p.output_price)) {
              skipped += 1;
              debug({ event: "price_skipped", trace_id: traceID, provider: id, reason: "missing_token_price",
                billing_mode: mode, model: item.model, group: item.group,
                input_price_type: priceType(p.input_price), output_price_type: priceType(p.output_price) }, onDebug);
              continue;
            }
            if (!usableNumber(p.input_price) || !usableNumber(p.output_price)) {
              debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "token_price",
                billing_mode: mode, model: item.model, group: item.group,
                input_price_type: priceType(p.input_price), input_price_valid: usableNumber(p.input_price),
                output_price_type: priceType(p.output_price), output_price_valid: usableNumber(p.output_price) }, onDebug);
              throw new Error("Sub2API Token 价格无效");
            }
            item.input_price = rounded(numericValue(p.input_price) * rate * numericPeak * 1e6);
            item.output_price = rounded(numericValue(p.output_price) * rate * numericPeak * 1e6);
          } else if (mode === "per_request" || (mode === "image" && config.allow_image)) {
            const price = mode === "image" ? p.per_request_price || p.image_output_price || p.image_input_price : p.per_request_price;
            pricesSeen += 1;
            if (missingPrice(price)) {
              skipped += 1;
              debug({ event: "price_skipped", trace_id: traceID, provider: id, reason: "missing_per_request_price",
                billing_mode: mode, model: item.model, group: item.group,
                per_request_price_type: priceType(price) }, onDebug);
              continue;
            }
            if (!usableNumber(price)) {
              debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "per_request_price",
                billing_mode: mode, model: item.model, group: item.group,
                per_request_price_type: priceType(price), per_request_price_valid: false }, onDebug);
              throw new Error("Sub2API 按次价格无效");
            }
            item.per_request_price = rounded(numericValue(price) * rate);
          } else { skipped += 1; continue; }
          items.push(item);
        }
      }
    }
  }
  debug({ event: "price_parse_completed", trace_id: traceID, provider: id, active_channels: channels,
    groups, models_seen: modelsSeen, priced_models: pricesSeen, skipped_models: skipped,
    items: items.length }, onDebug);
  return items;
}

export function parseSub2APIModelPlaza(id, payload, config = {}, traceID = crypto.randomUUID(), onDebug) {
  const groupsPayload = payload?.data?.groups;
  if ((payload?.code !== undefined && payload.code !== 0) || !Array.isArray(groupsPayload)) {
    debug({ event: "upstream_response_invalid", trace_id: traceID, provider: id, evidence: "missing_model_plaza_groups" }, onDebug);
    throw new Error("Sub2API 模型广场数据无效");
  }
  const now = new Date();
  const items = [], seen = new Set(); let groups = 0, modelsSeen = 0, pricesSeen = 0, skipped = 0;
  for (const group of groupsPayload) {
    if (!group || typeof group !== "object") continue;
    groups += 1;
    const models = Array.isArray(group.models) ? group.models : [];
    const baseRate = group.rate_multiplier ?? 1, rate = group.user_rate_multiplier ?? baseRate;
    if (!usableNumber(baseRate) || !usableNumber(rate)) {
      skipped += models.length;
      debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "model_plaza_group_rate",
        base_rate_type: priceType(baseRate), base_rate_valid: usableNumber(baseRate),
        group_rate_type: priceType(rate), group_rate_valid: usableNumber(rate) }, onDebug);
      continue;
    }
    const numericRate = numericValue(rate);
    const peak = peakActive(group, now) ? group.peak_rate_multiplier ?? 1 : 1;
    if (!usableNumber(peak)) {
      skipped += models.length;
      debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "model_plaza_peak_rate",
        peak_rate_type: priceType(peak), peak_rate_valid: false }, onDebug);
      continue;
    }
    const numericPeak = numericValue(peak);
    for (const model of models) {
      modelsSeen += 1;
      const name = modelName(model);
      if (!name || !model?.pricing || typeof model.pricing !== "object" || Array.isArray(model.pricing)) {
        skipped += 1;
        debug({ event: "price_skipped", trace_id: traceID, provider: id, reason: "missing_model_plaza_pricing",
          model: name, group: String(group.name || "").trim() }, onDebug);
        continue;
      }
      const p = model.pricing, rawMode = p.billing_mode || "token";
      const mode = rawMode === "video" ? "per_request" : rawMode;
      if (Array.isArray(model.time_pricing?.periods) && model.time_pricing.periods.length) {
        skipped += 1;
        debug({ event: "price_skipped", trace_id: traceID, provider: id, reason: "time_pricing_unsupported",
          billing_mode: mode, model: name, group: String(group.name || "").trim() }, onDebug);
        continue;
      }
      const independentMedia = (mode === "image" && group.image_rate_independent === true &&
        usableNumber(group.image_rate_multiplier)) ||
        (rawMode === "video" && group.video_rate_independent === true &&
        usableNumber(group.video_rate_multiplier));
      const mediaRate = mode === "image" ? group.image_rate_multiplier : group.video_rate_multiplier;
      const effectiveRate = independentMedia ? numericValue(mediaRate) : numericRate;
      const effectivePeak = mode === "token" ? numericPeak : 1;
      const item = {
        provider: id, channel: "模型广场", group: String(group.name || "").trim(),
        platform: String(model.platform || group.platform || "").trim(), model: name, billing_mode: mode,
        rate_multiplier: numericRate, base_rate_multiplier: numericValue(baseRate),
        user_rate_multiplier: group.user_rate_multiplier === undefined ? undefined : numericRate,
        effective_rate_multiplier: effectiveRate * effectivePeak,
        input_price: null, output_price: null, per_request_price: null,
        peak_enabled: Boolean(group.peak_rate_enabled), peak_multiplier: String(group.peak_rate_multiplier ?? 0),
        peak_start: group.peak_start || "", peak_end: group.peak_end || "", intervals: p.intervals?.length || 0
      };
      if (mode === "token") {
        pricesSeen += 1;
        if (missingPrice(p.input_price) || missingPrice(p.output_price)) {
          skipped += 1;
          debug({ event: "price_skipped", trace_id: traceID, provider: id, reason: "missing_token_price",
            billing_mode: mode, model: item.model, group: item.group,
            input_price_type: priceType(p.input_price), output_price_type: priceType(p.output_price) }, onDebug);
          continue;
        }
        if (!usableNumber(p.input_price) || !usableNumber(p.output_price)) {
          skipped += 1;
          debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "model_plaza_token_price",
            billing_mode: mode, model: item.model, group: item.group,
            input_price_type: priceType(p.input_price), input_price_valid: usableNumber(p.input_price),
            output_price_type: priceType(p.output_price), output_price_valid: usableNumber(p.output_price) }, onDebug);
          continue;
        }
        item.input_price = rounded(numericValue(p.input_price) * numericRate * numericPeak * 1e6);
        item.output_price = rounded(numericValue(p.output_price) * numericRate * numericPeak * 1e6);
      } else if (mode === "per_request" || (mode === "image" && config.allow_image)) {
        const intervalPrice = Array.isArray(p.intervals) &&
          p.intervals.find(iv => !missingPrice(iv?.per_request_price))?.per_request_price;
        const price = mode === "image" ?
          p.per_request_price || p.image_output_price || p.image_input_price || p.intervals?.[0]?.per_request_price :
          p.per_request_price || intervalPrice;
        pricesSeen += 1;
        if (missingPrice(price) || !usableNumber(price)) {
          skipped += 1;
          debug({ event: "price_validation_failed", trace_id: traceID, provider: id, stage: "model_plaza_per_request_price",
            billing_mode: mode, model: item.model, group: item.group,
            per_request_price_type: priceType(price), per_request_price_valid: usableNumber(price) }, onDebug);
          continue;
        }
        item.per_request_price = rounded(numericValue(price) * effectiveRate);
      } else {
        skipped += 1;
        continue;
      }
      const key = `${id}\0${item.group}\0${item.platform}\0${item.model}\0${item.billing_mode}`;
      if (seen.has(key)) { skipped += 1; continue; }
      seen.add(key);
      items.push(item);
    }
  }
  debug({ event: "model_plaza_parse_completed", trace_id: traceID, provider: id,
    groups, models_seen: modelsSeen, priced_models: pricesSeen, skipped_models: skipped, items: items.length,
    directory_mode: "plaza" }, onDebug);
  return items;
}

function mergeSub2APIDirectories(available, plaza) {
  // The plaza is the current channel-price view. It must replace an older
  // available-channel quote for the same relation, not merely fill gaps.
  const baseIdentity = item => `${item.provider}\0${item.group}\0${item.model}\0${item.billing_mode}`;
  const platformOf = item => String(item.platform || "").trim().toLowerCase();
  const plazaRelations = new Set(plaza.map(item => `${baseIdentity(item)}\0${platformOf(item)}`));
  const fallback = available.filter(item => {
    const key = baseIdentity(item);
    return !plazaRelations.has(`${key}\0${platformOf(item)}`) && !plazaRelations.has(`${key}\0`);
  });
  const seen = new Set();
  const merged = plaza.filter(item => {
    const key = `${baseIdentity(item)}\0${platformOf(item)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...merged, ...fallback];
}

function parseSub2APIGroupCatalog(payload) {
  if (!payload || typeof payload !== "object" || (payload.code !== undefined && payload.code !== 0) ||
      !Array.isArray(payload.data)) return null;
  const groups = new Map();
  for (const group of payload.data) {
    if (!group || typeof group !== "object") continue;
    const name = String(group.name || "").trim();
    if (!name) continue;
    const baseRate = group.rate_multiplier ?? 1;
    groups.set(name, { name, platform: String(group.platform || "").trim(),
      rate_multiplier: baseRate, effective_rate_multiplier: group.user_rate_multiplier ?? baseRate });
  }
  return groups;
}

function applyManualGroups(config, items, catalog, traceID, onDebug) {
  const declarations = normalizeHiddenGroups(config.hidden_groups).map(value => {
    const [name, rateMultiplier, sourceGroup, billingMode = ""] = value.split("|");
    return { name, rate_multiplier: numericValue(rateMultiplier), source_group: sourceGroup, billing_mode: billingMode };
  });
  if (!declarations.length) return items;
  const targetGroups = new Set(declarations.map(group => group.name));
  const result = items.filter(item => !targetGroups.has(item.group));
  let applied = 0, skipped = 0;
  for (const declaration of declarations) {
    const metadata = catalog?.get(declaration.name);
    if (catalog && !metadata) {
      debug({ event: "manual_group_catalog_target_missing", trace_id: traceID, provider: config.id,
        target_group: declaration.name, source_group: declaration.source_group }, onDebug);
    }
    if (metadata && usableNumber(metadata.effective_rate_multiplier) &&
        Math.abs(numericValue(metadata.effective_rate_multiplier) - declaration.rate_multiplier) > 1e-12) {
      debug({ event: "manual_group_catalog_rate_mismatch", trace_id: traceID, provider: config.id,
        target_group: declaration.name, declared_rate: declaration.rate_multiplier,
        catalog_rate: numericValue(metadata.effective_rate_multiplier) }, onDebug);
    }
    const sourceItems = items.filter(item => item.group === declaration.source_group &&
      (!declaration.billing_mode || item.billing_mode === declaration.billing_mode) &&
      item.group !== declaration.name);
    if (!sourceItems.length) {
      skipped += 1;
      debug({ event: "manual_group_source_missing", trace_id: traceID, provider: config.id,
        stage: "collection", target_group: declaration.name, source_group: declaration.source_group }, onDebug);
      continue;
    }
    const seen = new Set();
    let copied = 0;
    for (const source of sourceItems) {
      const sourceRate = numericValue(source.effective_rate_multiplier);
      if (!Number.isFinite(sourceRate) || sourceRate <= 0) {
        skipped += 1;
        debug({ event: "manual_group_rate_invalid", trace_id: traceID, provider: config.id,
          target_group: declaration.name, source_group: declaration.source_group,
          model: source.model, billing_mode: source.billing_mode }, onDebug);
        continue;
      }
      const ratio = declaration.rate_multiplier / sourceRate;
      const item = { ...source, group: declaration.name, rate_multiplier: declaration.rate_multiplier,
        base_rate_multiplier: declaration.rate_multiplier, user_rate_multiplier: declaration.rate_multiplier,
        effective_rate_multiplier: declaration.rate_multiplier, peak_enabled: false, peak_multiplier: "0",
        peak_start: "", peak_end: "" };
      for (const field of ["input_price", "output_price", "per_request_price"]) {
        item[field] = source[field] === null || source[field] === undefined ? source[field] :
          rounded(numericValue(source[field]) * ratio);
      }
      const key = `${item.group}\0${item.channel}\0${item.platform}\0${item.model}\0${item.billing_mode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
      copied += 1;
    }
    applied += copied;
    debug({ event: "manual_group_applied", trace_id: traceID, provider: config.id,
      target_group: declaration.name, source_group: declaration.source_group,
      source_rate: numericValue(sourceItems[0]?.effective_rate_multiplier), target_rate: declaration.rate_multiplier,
      items: copied, catalog_target_found: Boolean(metadata), catalog_platform: metadata?.platform || "" }, onDebug);
  }
  debug({ event: "manual_groups_completed", trace_id: traceID, provider: config.id,
    declarations: declarations.length, items: applied, skipped: skipped }, onDebug);
  return result;
}

function directoryFailure(error) {
  const status = Number(error?.status || 0);
  const match = /HTTP (\d{3})/.exec(error?.message || "");
  return match || status ? { reason: "http_error", http_status: Number(match?.[1] || status) } :
    { reason: "source_invalid" };
}

export function parseNewAPI(id, pricing, groups, allowedModels) {
  if (!pricing.success || !Array.isArray(pricing.data) || !groups || typeof groups !== "object" || Array.isArray(groups)) {
    throw new Error("New API 定价或分组结构无效");
  }
  if (allowedModels !== undefined && !Array.isArray(allowedModels)) throw new Error("New API 模型列表无效");
  const allowed = allowedModels === undefined ? null : new Set(allowedModels.map(String));
  const items = [];
  for (const model of pricing.data) {
    const name = String(model.model_name || "").trim();
    if (!name || (allowed && !allowed.has(name))) continue;
    const enabledGroups = model.enable_groups === undefined ? model.enable_group : model.enable_groups;
    if (enabledGroups === undefined) continue;
    if (!Array.isArray(enabledGroups)) throw new Error("New API 模型分组关系无效");
    if (!enabledGroups.length) continue;
    for (const [group, value] of Object.entries(groups)) {
      if (!enabledGroups.includes("all") && !enabledGroups.includes(group)) continue;
      const rate = Number(value?.ratio ?? pricing.group_ratio?.[group]);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      const item = {
        provider: id, channel: id, group, model: name, rate_multiplier: rate,
        base_rate_multiplier: 1, effective_rate_multiplier: rate, peak_multiplier: "1",
        input_price: null, output_price: null, per_request_price: null, peak_enabled: false, intervals: 0
      };
      if (model.quota_type === 1 || model.model_price > 0) {
        if (!usableNumber(model.model_price)) throw new Error("New API 按次价格无效");
        item.billing_mode = "per_request"; item.per_request_price = rounded(model.model_price * rate);
      } else {
        if (!usableNumber(model.model_ratio) || !usableNumber(model.completion_ratio ?? 1)) throw new Error("New API Token 倍率无效");
        item.billing_mode = "token"; item.input_price = rounded(model.model_ratio * 2 * rate);
        item.output_price = rounded(model.model_ratio * 2 * (model.completion_ratio || 1) * rate);
      }
      items.push(item);
    }
  }
  return items;
}

export function governanceSeries(value) {
  const name = String(value || "").replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim().toLowerCase().replace(/[\s_\-\u2010-\u2015\u2212]+/g, "-");
  const gpt = name.match(/^gpt-?(\d+)(?:[.-](\d+))?-(luna|terra|sol|astra)(?:-|$)/);
  return gpt ? `gpt-${gpt[1]}${gpt[2] ? "." + gpt[2] : ""}-${gpt[3]}` :
    name.replace(/-(thinking|reasoning|reason|coder|coding|code|chat|instruct|preview|latest|fast|flash|pro|plus|mini|small|large|medium|turbo|sol|terra|astra)$/, "");
}

export function applyGovernance(current, previous = []) {
  const key = item => JSON.stringify([governanceSeries(item.model), String(item.group || "").trim().toLowerCase(),
    item.provider_model ?? ""]);
  const old = new Map(previous.map(item => [key(item), item]));
  const seen = new Set(current.map(key));
  const currentSeries = new Set(current.map(item => governanceSeries(item.model)));
  const result = current.map(item => ({
    ...item, ignored: Boolean(old.get(key(item))?.ignored), missing_successes: 0, suspected_expired: false
  }));
  for (const [id, item] of old) {
    if (seen.has(id)) continue;
    const count = (item.missing_successes || 0) + 1;
    const expired = currentSeries.has(governanceSeries(item.model)) || count >= 3;
    result.push({ ...item, missing_successes: count, suspected_expired: expired });
  }
  return result;
}

// Never include upstream response bodies or supplied credentials in errors.
async function readJSON(response) {
  if (!response.ok || response.headers.get("cf-mitigated") === "challenge") {
    await response.body?.cancel();
    const challenged = response.headers.get("cf-mitigated") === "challenge";
    if (challenged) {
      throw Object.assign(new Error("供应商要求人工验证，请处理后重新录入 Cookie"), {
        code: "human_verification", status: 403
      });
    }
    const reason = response.status === 401 ? "认证失败（401，凭据无效或已过期）" :
      response.status === 403 ? "访问被拒绝（403，账号权限不足）" :
      response.status === 404 ? "接口地址不存在（404，请检查 API 路径）" :
      response.status >= 500 ? "供应商服务器异常" : "请求被上游拒绝";
    throw authError(response.status, `${reason}，HTTP ${response.status}`);
  }
  if (!response.body) throw new Error("响应格式异常：上游返回空响应，未提供 JSON 数据");
  const reader = response.body.getReader();
  const chunks = []; let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 4 * 1024 * 1024) { await reader.cancel(); throw new Error("响应格式异常：上游响应超过 4 MB"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("响应格式异常：上游未返回有效 JSON"); }
}

function authError(status, message) {
  return Object.assign(new Error(message), { status });
}

function mergeCookieHeader(current, response, target) {
  const setCookies = response.headers.getSetCookie?.() ?? response.headers.getAll?.("Set-Cookie") ?? [];
  if (!setCookies.length) return current || "";
  const url = new URL(target);
  const merged = new Map((current || "").split(/;\s*/).filter(Boolean).map(pair => {
    const index = pair.indexOf("="); return [pair.slice(0, index), pair.slice(index + 1)];
  }));
  for (const cookie of setCookies) {
    const pair = cookie.split(";", 1)[0], index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index), value = pair.slice(index + 1);
    if (isVerificationCookie(name) || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) continue;
    const attributes = new Map(cookie.split(";").slice(1).map(part => {
      const [key, ...valueParts] = part.trim().split("=");
      return [key.toLowerCase(), valueParts.join("=")];
    }));
    const domain = attributes.get("domain")?.replace(/^\./, "").toLowerCase();
    if (domain && domain !== url.hostname && !url.hostname.endsWith(`.${domain}`)) continue;
    // A pasted header has no path metadata. Only merge origin-wide updates into it.
    if ((attributes.get("path") || url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/") !== "/") continue;
    const maxAge = attributes.get("max-age");
    const expired = maxAge !== undefined && /^-?\d+$/.test(maxAge)
      ? Number(maxAge) <= 0 : Date.parse(attributes.get("expires")) <= Date.now();
    if (expired) merged.delete(name);
    else merged.set(name, value);
  }
  const next = [...merged].map(([name, value]) => `${name}=${value}`).join("; ");
  return next.length <= 8192 ? next : current || "";
}

function challengeError(error) { return error?.code === "human_verification"; }
function sessionCookie(value) {
  return (value || "").split(/;\s*/).filter(Boolean).filter(pair => {
    const index = pair.indexOf("="); return index > 0 && !isVerificationCookie(pair.slice(0, index));
  }).join("; ");
}

// Checks only the explicitly configured, same-origin read-only session endpoint.
async function probeCookieSession(config, credentials, fetcher, onCredentials) {
  const cookie = sessionCookie(credentials.cookie);
  if (!cookie) return false;
  const base = config.base_url.replace(/\/$/, ""), target = new URL(config.cookie_check_path, `${base}/`);
  if (target.origin !== new URL(base).origin) {
    throw new Error("Cookie 检查路径必须是同源只读接口");
  }
  let response;
  try {
    const headers = new Headers({ ...config.headers, Accept: "*/*", Cookie: cookie });
    if (config.type === "newapi" && credentials.user_id) headers.set("New-Api-User", credentials.user_id);
    response = await fetcher(target.href, { method: "GET", headers,
      signal: AbortSignal.timeout(12000), redirect: "manual", cache: "no-store" });
  } catch { throw new Error("Cookie 会话检查连接失败或请求超时"); }
  if (!response.ok || response.headers.get("cf-mitigated") === "challenge") {
    try { await readJSON(response); }
    catch (error) {
      if (!challengeError(error) && (error.status === 401 || loginRedirect(response, target))) return false;
      throw error;
    }
  } else if (/\bjson\b/i.test(response.headers.get("Content-Type") || "")) {
    const payload = await readJSON(response);
    if (sessionExpired(payload)) return false;
    if (payload?.success === false) throw new Error("供应商未确认会话有效");
  } else {
    await response.body?.cancel();
  }
  const next = mergeCookieHeader(cookie, response, target);
  if (next !== credentials.cookie) {
    credentials.cookie = next;
    await onCredentials({ cookie: next });
  }
  return Boolean(next);
}

function sessionExpired(payload) {
  return Number(payload?.code) === 401 || Number(payload?.status) === 401;
}

function loginRedirect(response, target) {
  if (response.status < 300 || response.status >= 400) return false;
  const location = response.headers.get("Location");
  if (!location) return false;
  try {
    const url = new URL(location, target);
    return url.origin === target.origin && /^\/(?:login|user\/login|auth\/login|signin)\/?$/i.test(url.pathname);
  } catch { return false; }
}

async function collectWithSession(config, credentials, fetcher, onCredentials, onDebug, recovery = "") {
  const base = config.base_url.replace(/\/$/, "");
  const mode = authMode(config, credentials);
  const traceID = crypto.randomUUID();
  const headers = new Headers({ Accept: "application/json", ...config.headers });
  const cookieFirst = mode === "cookie";
  const legacyCookie = config.cookie_check_path === undefined && !recovery ? sessionCookie(credentials.cookie) : "";
  if (cookieFirst || legacyCookie) headers.set("Cookie", sessionCookie(credentials.cookie));
  const request = async (path, body) => {
    const target = new URL(base + path);
    if (target.origin !== new URL(base).origin) throw new Error("供应商接口必须与站点同源");
    const options = { headers, signal: AbortSignal.timeout(12000), redirect: "manual", cache: "no-store" };
    if (body) { options.method = "POST"; options.body = JSON.stringify(body); headers.set("Content-Type", "application/json"); }
    let response;
    try { response = await fetcher(target.href, options); }
    catch (error) {
      console.warn(JSON.stringify({ event: "upstream_fetch_failed", host: new URL(base).host }));
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      throw new Error(timedOut ? "请求超时：连接供应商超过 12 秒未响应" :
        "地址不可达：无法连接供应商，请检查域名、端口、网络或 TLS 配置");
    }
    let payload;
    try { payload = await readJSON(response); }
    catch (error) {
      if (cookieFirst && !challengeError(error) && loginRedirect(response, target)) {
        throw authError(401, "Cookie 会话已失效");
      }
      throw error;
    }
    if ((cookieFirst || mode === "jwt" || mode === "pat") && sessionExpired(payload)) {
      throw authError(401, "上游会话凭据已失效");
    }
    const updated = mergeCookieHeader(headers.get("Cookie"), response, target);
    if (updated) headers.set("Cookie", updated); else headers.delete("Cookie");
    if (cookieFirst && updated !== credentials.cookie) {
      credentials.cookie = updated;
      await onCredentials({ cookie: updated });
      if (!updated) throw authError(401, "Cookie 会话已失效");
    }
    return payload;
  };
  if (config.type === "sub2api") {
    const catalogMode = directoryMode(config);
    debug({ event: "collection_started", trace_id: traceID, provider: config.id, auth_mode: mode,
      directory_mode: catalogMode }, onDebug);
    const catalog = async (availablePayload, authRetry) => {
      const directoryRequest = async path => {
        const fetchDirectory = async () => {
          try { return await request(path); }
          catch (error) {
            if (headers.has("Cookie") || !authRetry || (!/HTTP 401/.test(error.message || "") && error.status !== 401)) throw error;
            await authRetry();
            headers.set("Authorization", `Bearer ${token}`);
            return request(path);
          }
        };
        return fetchDirectory();
      };
      let items;
      if (catalogMode === "plaza") {
        const body = await directoryRequest(modelPlazaPath(config));
        items = parseSub2APIModelPlaza(config.id, body, config, traceID, onDebug);
      } else {
        const available = parseSub2API(config.id, availablePayload || await request(availablePath(config)),
          config, new Date(), traceID, onDebug);
        items = available;
        if (catalogMode === "auto") try {
          const body = await directoryRequest(modelPlazaPath(config));
          try {
            const plaza = parseSub2APIModelPlaza(config.id, body, config, traceID, onDebug);
            items = mergeSub2APIDirectories(available, plaza);
          } catch (error) {
            debug({ event: "directory_source_invalid", trace_id: traceID, provider: config.id,
              directory_mode: catalogMode, source: "model_plaza", reason: "invalid_payload" }, onDebug);
          }
        } catch (error) {
          if (challengeError(error) || ((cookieFirst || mode === "jwt") && error.status === 401)) throw error;
          debug({ event: "directory_source_unavailable", trace_id: traceID, provider: config.id,
            directory_mode: catalogMode, source: "model_plaza", ...directoryFailure(error) }, onDebug);
        }
      }
      let groupCatalog = null;
      if (normalizeHiddenGroups(config.hidden_groups).length) try {
        const body = await directoryRequest(groupCatalogPath(config));
        groupCatalog = parseSub2APIGroupCatalog(body);
        if (!groupCatalog) {
          debug({ event: "group_catalog_invalid", trace_id: traceID, provider: config.id,
            reason: "invalid_payload" }, onDebug);
        }
      } catch (error) {
        if (challengeError(error) || ((cookieFirst || mode === "jwt") && error.status === 401)) throw error;
        debug({ event: "group_catalog_unavailable", trace_id: traceID, provider: config.id,
          ...directoryFailure(error) }, onDebug);
      }
      return applyManualGroups(config, items, groupCatalog, traceID, onDebug);
    };
    if (cookieFirst) return catalog();
    if (mode === "jwt") {
      if (!credentials.token) throw authError(401, "Sub2API 尚未配置访问 JWT");
      if (headers.has("Cookie")) headers.delete("Authorization");
      else headers.set("Authorization", `Bearer ${credentials.token}`);
      try {
        return await catalog();
      }
      catch (error) {
        if (!challengeError(error) && /HTTP 401/.test(error.message)) throw authError(401, "Sub2API 访问 JWT 已失效，请更新凭据");
        throw error;
      }
    }
    if (mode !== "password") throw authError(401, "Sub2API 尚未配置登录凭据");
    if (!credentials.email || !credentials.password) throw authError(401, "Sub2API 登录邮箱或密码未配置");
    let token = credentials.token, expiresAt = Number(credentials.expires_at || 0);
    headers.set("Origin", config.origin || base);
    headers.set("Referer", (config.origin || base) + "/login");
    const savePair = async pair => {
      const access = pair.access_token || pair.token || pair.data?.access_token || pair.data?.token;
      const refresh = pair.refresh_token || pair.data?.refresh_token;
      const expires = Number(pair.expires_in || pair.data?.expires_in || 0);
      if (!access) {
        debug({ event: "login_response_invalid", trace_id: traceID, provider: config.id, auth_mode: mode,
          token_received: false, refresh_token_received: Boolean(refresh) }, onDebug);
        throw authError(401, "Sub2API 登录未返回访问令牌");
      }
      const next = { token: access, refresh_token: refresh || credentials.refresh_token || "",
        expires_at: expires ? Date.now() + expires * 1000 : 0 };
      token = access;
      expiresAt = next.expires_at;
      // A fallback login must not replace the manually configured JWT.
      if (!recovery || !credentials.token) {
        Object.assign(credentials, next);
        await onCredentials(next);
      }
      return access;
    };
    const login = async () => {
      headers.delete("Authorization");
      const payload = await request("/api/v1/auth/login", { email: credentials.email, password: credentials.password });
      debug({ event: "login_response", trace_id: traceID, provider: config.id, auth_mode: mode, http_status: 200,
        token_received: Boolean(payload.access_token || payload.token || payload.data?.access_token || payload.data?.token),
        refresh_token_received: Boolean(payload.refresh_token || payload.data?.refresh_token),
        expires_in_present: payload.expires_in !== undefined || payload.data?.expires_in !== undefined }, onDebug);
      if (recovery && headers.has("Cookie") && !sessionExpired(payload) && payload.success !== false &&
          !(payload.access_token || payload.token || payload.data?.access_token || payload.data?.token)) return "";
      return savePair(payload);
    };
    const refresh = async () => {
      if (!credentials.refresh_token) return false;
      headers.delete("Authorization");
      try { await savePair(await request("/api/v1/auth/refresh", { refresh_token: credentials.refresh_token })); return true; }
      catch (error) {
        if (!challengeError(error) && /HTTP (400|401|403)/.test(error.message)) return false;
        throw error;
      }
    };
    if (recovery) {
      token = await login();
      if (headers.has("Cookie")) await onCredentials({ cookie: headers.get("Cookie") });
      if (recovery === "check") return;
    } else if (!token || (expiresAt && expiresAt <= Date.now() + 60000)) {
      if (!await refresh()) await login();
    }
    if (token) headers.set("Authorization", `Bearer ${token}`);
    let payload = null;
    try { payload = catalogMode === "plaza" ? null : await request(availablePath(config)); }
    catch (error) {
      if (recovery || challengeError(error) || !/HTTP 401/.test(error.message || "")) throw error;
      debug({ event: "auth_retry", trace_id: traceID, provider: config.id, auth_mode: mode, reason: "http_401" }, onDebug);
      if (!await refresh()) await login();
      if (headers.has("Cookie")) headers.delete("Authorization");
      else headers.set("Authorization", `Bearer ${token}`);
      payload = await request(availablePath(config));
    }
    const authRetry = async () => {
      debug({ event: "auth_retry", trace_id: traceID, provider: config.id, auth_mode: mode, reason: "http_401" }, onDebug);
      if (!await refresh()) await login();
      return token;
    };
    return catalog(payload, recovery ? undefined : authRetry);
  }
  if (mode === "pat" && !credentials.token) throw authError(401, "New API 个人访问令牌未配置");
  if (mode === "password" && (!credentials.username || !credentials.password)) throw authError(401, "New API 登录账号或密码未配置");
  if (!cookieFirst && !["pat", "password"].includes(mode)) throw authError(401, "New API 尚未配置认证凭据");
  let token = credentials.token, userID = credentials.user_id;
  const login = async () => {
    const payload = await request("/api/user/login", { username: credentials.username, password: credentials.password });
    if (!payload.success) throw authError(401, "New API 登录失败");
    token = payload.data?.access_token || payload.data?.token;
    userID = String(payload.data?.user?.id ?? payload.data?.id ?? userID ?? "");
    if (!token && !headers.has("Cookie")) throw new Error("New API 登录未返回访问令牌或 Cookie");
  };
  const fetchAuthenticated = async () => {
    if (cookieFirst || !token) headers.delete("Authorization");
    else headers.set("Authorization", `Bearer ${token}`);
    if (userID) headers.set("New-Api-User", userID);
    const groups = await request("/api/user/self/groups");
    const pricing = await request("/api/pricing");
    const models = await request("/api/user/models");
    if (!groups.success || !models.success) throw new Error("New API 分组或模型接口返回失败");
    return parseNewAPI(config.id, pricing, groups.data, models.data);
  };
  try {
    if (mode === "password") { token = ""; await login(); }
    if (recovery) {
      const cookie = headers.get("Cookie");
      if (cookie || userID !== (credentials.user_id || "")) await onCredentials({ ...(cookie ? { cookie } : {}), user_id: userID });
      if (recovery === "check") return;
    }
    return await fetchAuthenticated();
  } catch (error) {
    if (cookieFirst || challengeError(error) || error.status !== 401) throw error;
    if (mode === "pat") throw authError(401, "New API 个人访问令牌已失效或权限不足，请更新令牌");
    throw authError(401, "New API 账号密码认证失败，请检查账号或权限");
  }
}

async function recoverCookieSession(config, credentials, fetcher, onCredentials, onDebug, recovery) {
  const reauth = () => Object.assign(new Error("Cookie 会话已失效，请重新录入 Cookie"), { status: 401, code: "cookie_reauth" });
  if (!credentials.password || !(config.type === "newapi" ? credentials.username : credentials.email)) throw reauth();
  try {
    return await collectWithSession({ ...config, auth_mode: "password" }, credentials, fetcher, onCredentials, onDebug, recovery);
  } catch (error) {
    if (challengeError(error) || ![400, 401, 403].includes(error.status)) throw error;
    throw reauth();
  }
}

export async function checkCookieSession(config, credentials, fetcher = fetch, onCredentials = async () => {}) {
  if (await probeCookieSession(config, credentials, fetcher, onCredentials)) return true;
  // Collection can try a saved token without starting a password login during keepalive.
  if (credentials.token) return false;
  await recoverCookieSession(config, credentials, fetcher, onCredentials, undefined, "check");
  return true;
}

export async function collect(config, credentials, fetcher = fetch, onCredentials = async () => {}, onDebug) {
  const items = await collectWithAuth(config, credentials, fetcher, onCredentials, onDebug);
  return applyModelMappings(items, config.model_mappings);
}

async function collectWithAuth(config, credentials, fetcher, onCredentials, onDebug) {
  const mode = authMode(config, credentials);
  if (!["auto", "cookie"].includes(mode)) return collectWithSession(config, credentials, fetcher, onCredentials, onDebug);
  const modes = authModes(config, credentials);
  let rejected;
  for (const method of modes) {
    try {
      if (method === "cookie" && (!sessionCookie(credentials.cookie) ||
          (config.cookie_check_path && !await probeCookieSession(config, credentials, fetcher, onCredentials)))) {
        throw authError(401, "Cookie 会话已失效");
      }
      const recovery = method === "password" && modes.length > 1 ? "collect" : "";
      return await collectWithSession({ ...config, auth_mode: method, cookie_check_path: config.cookie_check_path || "" },
        credentials, fetcher, onCredentials, onDebug, recovery);
    } catch (error) {
      if (challengeError(error) || error.status !== 401) throw error;
      rejected = error;
    }
  }
  if (modes.includes("cookie") && rejected?.status === 401) {
    throw Object.assign(new Error(`Cookie 会话认证失败（${rejected.message}）；其他已配置认证方式也未通过，请检查 Cookie、JWT 或账号密码`),
      { status: 401, code: "cookie_reauth" });
  }
  throw rejected || authError(401, "尚未配置供应商凭据");
}
