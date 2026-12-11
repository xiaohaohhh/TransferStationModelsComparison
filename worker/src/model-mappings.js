export function validateModelMappings(value = []) {
  if (!Array.isArray(value)) throw new Error("model_mappings 必须是数组");
  const patterns = new Set();
  return value.map(rule => {
    const pattern = typeof rule?.pattern === "string" ? rule.pattern.trim() : "";
    const officialName = typeof rule?.official_name === "string" ? rule.official_name.trim() : "";
    if (!pattern || !officialName || officialName.includes("*")) {
      throw new Error("每条模型映射必须填写匹配模式和官方名称，官方名称不能包含 *");
    }
    if (patterns.has(pattern)) throw new Error(`模型映射模式重复：${pattern}`);
    patterns.add(pattern);
    return { pattern, official_name: officialName };
  });
}
function matches(name, parts) {
  const prefix = parts[0], suffix = parts.at(-1);
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return false;
  let offset = prefix.length;
  const end = name.length - suffix.length;
  for (const part of parts.slice(1, -1)) {
    const index = name.indexOf(part, offset);
    if (index < 0) return false;
    offset = index + part.length;
    if (offset > end) return false;
  }
  return offset <= end;
}
function mappingName(name) {
  return String(name).replace(/^[a-z0-9_-]+:/i, "").replace(/-sg$/i, "");
}

export function applyModelMappings(items, rules = []) {
  const exact = new Map(), wildcards = [];
  for (const { pattern, official_name } of rules) {
    if (pattern.includes("*")) wildcards.push({ parts: pattern.split("*"), name: official_name });
    else exact.set(pattern, official_name);
  }
  return items.map(item => {
    const { provider_model: original, ...quote } = item;
    const raw = original ?? quote.model;
  const candidates = [...new Set([raw, mappingName(raw)])];
    const mapped = candidates.map(candidate => exact.get(candidate) ??
      wildcards.find(rule => matches(candidate, rule.parts))?.name).find(Boolean);
    const model = mapped ?? raw;
    if (model !== raw) return { ...quote, model, provider_model: raw };
    return original === undefined ? item : { ...quote, model };
  });
}
