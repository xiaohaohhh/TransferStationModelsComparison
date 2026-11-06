const fields = ["email", "password", "token", "user_id", "username", "cookie", "refresh_token", "expires_at"];

export async function seal(value, secret) {
  if (!secret) throw new Error("凭据加密密钥尚未配置");
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value))));
  return JSON.stringify({ iv: btoa(String.fromCharCode(...iv)), data: btoa(String.fromCharCode(...encrypted)) });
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
    if (incoming[field]) value[field] = incoming[field];
  }
  return value;
}

export function authMode(config, credentials) {
  if (["password", "pat", "jwt"].includes(config.auth_mode)) return config.auth_mode;
  if (config.type === "sub2api") {
    if (credentials.email && credentials.password) return "password";
    return credentials.token ? "jwt" : "none";
  }
  if (config.type === "newapi") {
    if (credentials.token) return "pat";
    return credentials.username && credentials.password ? "password" : "none";
  }
  return "none";
}
