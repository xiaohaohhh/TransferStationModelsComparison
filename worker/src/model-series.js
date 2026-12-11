const SUFFIX = /-(?:thinking|reasoning|reason|coder|coding|code|chat|instruct|preview|latest|fast|flash|pro|plus|mini|small|large|medium|turbo|sol|terra|astra)$/i;

// Rule labels come from upstream sites, where the same visible name can contain
// full-width punctuation, non-breaking spaces, zero-width characters or repeated
// whitespace. Match exactly after visual normalization instead of using a
// substring match that could exclude a different group containing the same words.
export function normalizeRuleText(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\uffa0]/gu, "")
    .toLowerCase()
    .replace(/[\s\u2010-\u2015\u2212_\-·•・.,，。:：;；/\\|()[\]{}<>【】〔〕《》「」]+/gu, "");
}

export function normalizeModelName(model) {
  let name = String(model || "").replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim().toLowerCase().replace(/[\s_\-\u2010-\u2015\u2212]+/g, "-");
  const prefix = /^(?:\[[a-z][a-z0-9-]*\]|\([a-z][a-z0-9-]*\)|[a-z][a-z0-9-]*[:/-])[-:/]*/;
  const family = /^(?:gpt|o[1-9]|chatgpt|dall-e|whisper|text-embedding|claude|anthropic|gemini|gemma|genimi|deepseek|qwen|qwq|qvq|通义|glm|chatglm|cogview|grok|xai|mimo|mi-|hunyuan|混元|ernie|文心|doubao|豆包|kimi|moonshot|yi-|零一)/;
  while (prefix.test(name)) {
    const stripped = name.replace(prefix, "");
    if (!family.test(stripped)) break;
    name = stripped;
  }
  return name;
}

export function modelSeries(model) {
  const name = normalizeModelName(model).replace(/^([a-z][a-z0-9]*)-v(?=\d)/, "$1-");
  const gpt = name.match(/^gpt-?(\d+)(?:[.-](\d+))?-(luna|terra|sol|astra)(?:-|$)/);
  if (gpt) return `gpt-${gpt[1]}${gpt[2] ? "." + gpt[2] : ""}-${gpt[3]}`;
  const match = name.match(/^((?:[a-z][a-z0-9]*-)*[a-z][a-z0-9]*)-v?(\d+)(?:[.-](\d+))?(.*)$/i);
  if (match) {
    const suffix = match[4] || "";
    return `${match[1]}-${match[2]}${match[3] ? "." + match[3] : ""}${suffix}`;
  }
  return name.replace(SUFFIX, "") || name;
}

export function modelMaker(model) {
  const name = normalizeModelName(model);
  if (/^(gpt|o[1-9]|chatgpt|dall-e|whisper|text-embedding)/.test(name)) return "OpenAI";
  if (/^(claude|anthropic)/.test(name)) return "Anthropic";
  if (/^(gemini|gemma|genimi)/.test(name)) return "Google";
  if (/^deepseek/.test(name)) return "DeepSeek";
  if (/^(qwen|qwq|qvq|通义)/.test(name)) return "Qwen";
  if (/^(glm|chatglm|cogview)/.test(name)) return "智谱 GLM";
  if (/^(grok|xai)/.test(name)) return "xAI";
  if (/^(mimo|mi-)/.test(name)) return "小米";
  if (/^(hunyuan|混元)/.test(name)) return "腾讯混元";
  if (/^(ernie|文心)/.test(name)) return "百度文心";
  if (/^(doubao|豆包)/.test(name)) return "字节豆包";
  if (/^(kimi|moonshot)/.test(name)) return "月之暗面";
  if (/^(yi-|零一)/.test(name)) return "零一万物";
  return "其他";
}

// Ignore rules use the looser series form kept by the viewer: version numbers
// stay intact, but trailing capability words are dropped.
export function ignoreRuleSeries(model) {
  const name = normalizeModelName(model);
  if (/^gpt-?\d+(?:[.-]\d+)?-(?:luna|terra|sol|astra)(?:-|$)/.test(name)) return modelSeries(name);
  return name.replace(SUFFIX, "");
}
