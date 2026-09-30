# model-price-collector

采集模型价格并生成 JSON 快照的 Go 项目。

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

中转站账号、密码和 Token 通过环境变量注入，例如 `AICAT_EMAIL`、`AICAT_PASSWORD`、`AICODELINK_PERSONAL_TOKEN`。也可以使用 `-config-dir` 指定另一套配置目录：

```powershell
go run . -config-dir configs/providers -output output
```

不要把真实凭据提交到 Git；本地覆盖配置可放在 `configs/providers/*.local.json`。

## Cloudflare 部署

1. 在 GitHub 仓库的 `Settings → Secrets and variables → Actions` 中添加各中转站凭据，名称与 `configs/providers/*.json` 中的环境变量一致。
2. 添加 `CLOUDFLARE_API_TOKEN`（需要 Pages 编辑权限）和 `CLOUDFLARE_ACCOUNT_ID`（当前账户 ID：`cbd1ed0d2f3a559db5b726f18a0f9765`）。
3. 在 Cloudflare `Workers & Pages` 中创建的项目名称为 `transfer-station-models-comparison`，工作流会直接部署到该项目。
4. 在 Actions 中手动运行一次 `Update model prices`，确认采集、部署均成功。

工作流默认每 6 小时运行一次，也支持在 GitHub Actions 页面手动触发。定时采集和 Cloudflare Pages 发布都由 GitHub Actions 完成。

Windows 下也可以运行 `cmd\\build.cmd`，它会先格式化、测试，再将构建产物放入 `bin/`。

打开 `web/price-viewer.html` 可以查看 `output/current.json`；如果浏览器限制本地文件读取，使用页面右上角的 JSON 文件选择器。
