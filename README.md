# model-price-collector

采集模型价格并生成 JSON 快照的 Go 项目。

## 目录

- `*.go`：采集器源码与 Go 测试。
- `cmd/`：构建脚本。
- `web/`：价格 JSON 查看器。
- `output/`：运行时生成的 JSON 快照（默认是 `output/current.json`）。
- `bin/`：本地或交叉编译生成的二进制文件。

## 常用命令

```powershell
go test ./...
go run . -output output
```

Windows 下也可以运行 `cmd\\build.cmd`，它会先格式化、测试，再将构建产物放入 `bin/`。

打开 `web/price-viewer.html` 可以查看 `output/current.json`；如果浏览器限制本地文件读取，使用页面右上角的 JSON 文件选择器。
