export async function settingsStore(env) {
  if (!env.DB) return env.SETTINGS;
  let previous = null;
  return {
    async get() {
      let row = await env.DB.prepare("SELECT value FROM app_settings WHERE id = 1").first();
      if (!row) {
        const legacy = await env.SETTINGS?.get("published", "json") || {
          version: 0, hiddenModels: [], group: "maker", ignoreRules: [], disabledProviders: [], deletedProviders: [], history: []
        };
        await env.DB.prepare("INSERT OR IGNORE INTO app_settings (id, version, value) VALUES (1, ?, ?)")
          .bind(legacy.version || 0, JSON.stringify(legacy)).run();
        row = await env.DB.prepare("SELECT value FROM app_settings WHERE id = 1").first();
      }
      previous = row.value;
      return JSON.parse(previous);
    },
    async put(_key, text) {
      const data = JSON.parse(text);
      const result = await env.DB.prepare("UPDATE app_settings SET version = ?, value = ? WHERE id = 1 AND value = ?")
        .bind(data.version, text, previous).run();
      if (result.meta.changes !== 1) throw Object.assign(new Error("配置已被其他设备修改，请刷新后重试"), { status: 409 });
      previous = text;
    }
  };
}

export async function readSettings(env) {
  return (await settingsStore(env)).get("published", "json");
}

export function policies(settings, id) {
  const listed = values => (values || []).some(value => String(value).trim().toLowerCase() === id.toLowerCase());
  return { deleted: listed(settings.deletedProviders), disabled: listed(settings.disabledProviders) };
}
