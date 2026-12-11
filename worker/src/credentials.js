const fields = ["email", "password", "token", "user_id", "username", "cookie", "refresh_token", "expires_at"];

export async function seal(value, secret) {
  if (!secret) throw new Error("凭据加密密钥尚未配置");
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value))));
  return JSON.stringify({ iv: btoa(String.fromCharCode(...iv)), data: btoa(Array.from(encrypted, c => String.fromCharCode(c)).join("")) });
}

export async function unseal(value, secret) {
  if (!value) return {};
  if (!secret) throw new Error("凭据加密密钥尚未配置");
  const envelope = JSON.parse(value);
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)), "AES-GCM", false, ["decrypt"]);
  const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(envelope.iv) }, key, decode(envelope.data));
  return JSON.parse(new TextDecoder().decode(data));
}

export function mergeCredentials(previous, incoming = {}) {
  const value = { ...previous };
  for (const field of fields) {
    if (incoming[field] !== undefined && typeof incoming[field] !== "string") throw new Error("凭据必须是文本");
    if (incoming[field]?.length > 8192) throw new Error("凭据内容过长");
    if (incoming[field]) value[field] = field === "cookie" ? normalizeCookie(incoming[field]) : incoming[field];
  }
  return value;
}

export function isVerificationCookie(name) {
  return /^(?:cf_clearance|__cf_bm|__cflb|_cfuvid|__cfwaitingroom|__cfseq|__cf_chl_.*|__cfruid|datadome|ak_bmsc|bm_sz|_abck)$/i.test(name);
}

function normalizeCookie(value) {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("Cookie 请求头必须是单行文本");
  const pairs = value.trim().replace(/^Cookie: */i, "").split(";").map(pair => pair.trim());
  if (pairs.at(-1) === "") pairs.pop();
  if (!pairs.length || pairs.some(pair => !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+=(?:"[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*"|[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*)$/.test(pair))) {
    throw new Error("请输入完整的 Cookie 请求头");
  }
  const session = pairs.filter(pair => !isVerificationCookie(pair.split("=")[0]));
  if (!session.length) throw new Error("Cookie 请求头中没有可用的会话凭据");
  return session.join("; ");
}

export function authMode(config, credentials) {
  if (["password", "pat", "jwt", "cookie", "auto"].includes(config.auth_mode)) return config.auth_mode;
  if (config.type === "sub2api" && !credentials.cookie && credentials.email && credentials.password) return "password";
  return authModes(config, credentials)[0] || "none";
}

export function authModes(config, credentials) {
  const modes = [];
  if (credentials.cookie) modes.push("cookie");
  if (credentials.token) modes.push(config.type === "newapi" ? "pat" : "jwt");
  if (credentials.password && (config.type === "newapi" ? credentials.username : credentials.email)) modes.push("password");
  return modes;
}
