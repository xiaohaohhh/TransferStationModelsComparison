import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateModelMappings } from "../src/model-mappings.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const snapshot = JSON.parse(fs.readFileSync(path.join(root, "output/current.json"), "utf8"));
const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
const statements = [];
for (const [id, result] of Object.entries(snapshot.providers)) {
  const source = JSON.parse(fs.readFileSync(path.join(root, "configs/providers", id + ".json"), "utf8"));
  const config = {
    id, name: id === "tuoyuan" ? "拓元" : id, type: id === "aicodelink" ? "newapi" : "sub2api",
    base_url: source.base_url.startsWith("${") ? "https://pending.invalid" : source.base_url,
    available_path: source.available_path || "/api/v1/channels/available?timezone=Asia%2FShanghai",
    allow_image: id === "wanju", interval_minutes: 360,
    model_mappings: validateModelMappings(source.model_mappings),
    headers: id === "wanju" ? { "X-User-UI-Request": "1", Referer: "https://wanjckn.xyz/available-channels" } : {},
    origin: id === "aicat" ? "https://aicat.sumnece.com" : ""
  };
  const stamp = new Date().toISOString(), text = JSON.stringify(result);
  statements.push(`INSERT OR IGNORE INTO providers (id, config, result, updated_at, next_run) VALUES (${quote(id)}, ${quote(JSON.stringify(config))}, '', ${quote(stamp)}, ${Date.now() + 86400000});`);
  for (let offset = 0; offset < text.length; offset += 8000) {
    statements.push(`UPDATE providers SET result = result || ${quote(text.slice(offset, offset + 8000))} WHERE id = ${quote(id)} AND updated_at = ${quote(stamp)} AND credentials IS NULL;`);
  }
}
if (!process.argv[2]) throw new Error("Pass a temporary output SQL path");
fs.writeFileSync(process.argv[2], statements.join("\n"));
console.log(`Generated snapshot import SQL; no credentials included`);
