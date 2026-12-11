# model-price-collector

采集模型价格并生成 JSON 快照的 Go 项目。

## 云端版本 v2

日常运行已迁移到 Cloudflare Worker + D1。页面、供应商配置、加密凭据、
价格结果、配置历史与采集日志均由 Worker 管理；Pages 保留原域名并代理至 Worker。

- 在页面的“供应商管理”中添加 Sub2API / New API 站点，测试连接后保存并采集。
- 同协议站点不再需要修改 Go 文件、GitHub Secrets 或重新部署。
- 默认每 6 小时采集；Cron 每 15 分钟检查到期供应商，每次最多处理 4 家。
- 编辑供应商配置立即保存；启用、禁用、删除与推荐设置通过“保存并发布”统一提交。
- 采集失败保留上次成功价格；连续三次成功采集缺失的模型标记为疑似过期。
- 凭据以 AES-GCM 加密保存于 D1，`CREDENTIALS_KEY` 为独立 Worker Secret。
  不要轮换或删除该密钥，除非先解密迁移现有凭据。
- 原有 Go 采集器保留为本地备用工具，GitHub 定时采集工作流已停用。

## 公开比价接口

`GET /api/cheapest` 按已发布配置返回当前最便宜的供应商报价，只读且无需鉴权。
默认按精确模型名分组，价格取 `input_price + output_price`（token）或
`per_request_price`（按次/图片）；不同计费方式分开比较。

```text
GET /api/cheapest                              全部模型的最低价，默认前 100 条
GET /api/cheapest?model=claude-fable-5         指定模型（忽略大小写与空格差异）
GET /api/cheapest?q=claude                     按模型名、系列或厂家包含匹配
GET /api/cheapest?aggregate=1                  按“厂家 | 计费方式 | 系列”聚合
GET /api/cheapest?billing_mode=per_request     切换计费方式：token、per_request、image
GET /api/cheapest?limit=20&offset=0            分页，limit 最大 500
GET /api/cheapest?include_expired=1            包含疑似过期报价
GET /api/cheapest?include_ignored=1            包含手动忽略的报价
```

默认排除已禁用/删除的供应商和 `ignored`、`suspected_expired` 报价；聚合模式还会
应用页面的推荐忽略规则。单条记录包含 `price`、`price_basis`、原始计费字段、
`data_fetched_at`、`stale` 和 `provider_status`。同一最低价有多个供应商时，
`candidates` 给出全部并列记录；聚合结果额外包含 `series`、`maker` 和 `models`。
响应缓存 60 秒。

```powershell
cd worker
npm test
npx wrangler d1 migrations apply model-price-collector --remote
npx wrangler deploy
```

首次部署必须设置随机的 32 字节 base64 `CREDENTIALS_KEY` Secret。
要在供应商编辑框中回填已保存的凭据，或清除某个供应商的全部报价，请在 Worker 中另外设置 `PROVIDER_ADMIN_KEY` Secret。
使用独立随机密钥，在工作台的供应商管理验证框中输入同一个值。
供应商支持手动录入 `Cookie` 请求头，凭据会加密保存在 D1 中。
填入供应商允许自动访问的、需登录的同源只读接口或页面路径后，Worker 会每 30 分钟检查会话并保存有效的 Cookie 更新。
确认会话过期后，Worker 会尝试已保存的账号密码。登录失败或供应商要求再次验证时，界面会提示重新录入。

`worker/scripts/seed.mjs <临时 SQL 路径>` 可导入旧快照（不含凭据）；
一次性工作流 `Migrate suppliers to Cloudflare` 从现有 GitHub Secrets 迁入凭据，
迁移完成后无需再次运行。

日志界面冒烟测试需要先启动本地 Worker，并安装 Playwright：

```powershell
cd worker
npx wrangler dev --port 8799 --local
# 另一个终端
npm install --no-save playwright
node scripts/log-ui-smoke.mjs
```

如果 Playwright 不在当前 Node 的项目依赖中，可通过 `PLAYWRIGHT_MODULE` 指定其模块目录。

## 目录

- `*.go`：采集器源码与 Go 测试。
- `cmd/`：构建脚本。
- `configs/providers/`：各中转站配置文件；新增中转站时在这里增加一个 JSON 文件。
- `web/`：价格 JSON 查看器。
- `site/`：Cloudflare Pages 发布目录，由 GitHub Actions 自动生成。
- `output/`：运行时生成的 JSON 快照（默认是 `output/current.json`）。
- `bin/`：本地或交叉编译生成的二进制文件。

## 常用命令

```powershell
go test ./...
go run . -output output
```

中转站账号、密码和 Token 通过环境变量注入，例如 `AICAT_EMAIL`、`AICAT_PASSWORD`、`AICODELINK_PERSONAL_TOKEN`、`TUOYUAN_EMAIL`。也可以使用 `-config-dir` 指定另一套配置目录：

```powershell
go run . -config-dir configs/providers -output output
```

不要把真实凭据提交到 Git；本地覆盖配置可放在 `configs/providers/*.local.json`。

模型映射统一放在全局配置的 `model_mappings` 字段中，所有供应商共用：

```json
{
  "model_mappings": [
    { "pattern": "deepseek-4.1-flash-*", "official_name": "deepseek-4.1-flash" }
  ]
}
```

云端工作台在供应商列表中通过「全局模型映射」编辑并保存该字段；全局设置接口为 `/api/settings`，保存后所有供应商在下次成功采集时应用。本地 Go 采集器通过 `-settings-url` 读取相同的公开设置。
模式区分大小写并匹配整个供应商模型名。`*` 可匹配零个或多个字符，其他字符按原样匹配。
精确名称优先，多个通配规则同时命中时使用最先填写的一条。
报价按官方模型名归组，详情和快照仍可查看供应商原名。

迁移旧配置时，打开全局映射编辑器会合并并预填旧 D1 供应商规则；若多家供应商对同一 `pattern` 指向不同官方名称，界面会列出冲突，保存前需将该模式统一为一个目标。全局规则不支持供应商间的同模式差异。旧 D1 供应商记录仍会保留映射作为兼容回退：只有历史全局设置缺少 `model_mappings` 字段时才使用旧规则；全局字段设为 `[]` 表示明确关闭，不会回退。保存全局映射后，迁移即完成；之后可从旧供应商记录移除同名字段。本地 Go 采集器在全局字段缺失时也回退至供应商文件中的旧规则。

## Cloudflare 部署

1. 在 GitHub 仓库的 `Settings → Secrets and variables → Actions` 中添加各中转站凭据，名称与 `configs/providers/*.json` 中的环境变量一致。
2. 添加 `CLOUDFLARE_API_TOKEN`（需要 Pages 编辑权限）和 `CLOUDFLARE_ACCOUNT_ID`（当前账户 ID：`cbd1ed0d2f3a559db5b726f18a0f9765`）。
3. 在 Cloudflare `Workers & Pages` 中创建的项目名称为 `transfer-station-models-comparison`，工作流会直接部署到该项目。
4. 在 Actions 中手动运行一次 `Update model prices`，确认采集、部署均成功。

工作流默认每 6 小时运行一次，也支持在 GitHub Actions 页面手动触发。定时采集和 Cloudflare Pages 发布都由 GitHub Actions 完成。

Windows 下也可以运行 `cmd\\build.cmd`，它会先格式化、测试，再将构建产物放入 `bin/`。

打开 `web/price-viewer.html` 可以查看 `output/current.json`；如果浏览器限制本地文件读取，使用页面右上角的 JSON 文件选择器。
