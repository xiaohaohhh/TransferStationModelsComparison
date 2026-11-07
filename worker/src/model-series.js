const SUFFIX = /-(?:thinking|reasoning|reason|coder|coding|code|chat|instruct|preview|latest|fast|flash|pro|plus|mini|small|large|medium|turbo|sol|terra|astra)$/i;

export function normalizeModelName(model) {
  return String(model || "").replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim().toLowerCase().replace(/[\s_\-\u2010-\u2015\u2212]+/g, "-");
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
