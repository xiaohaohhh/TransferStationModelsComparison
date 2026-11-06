# Sub2API 与 New API 直接采集及认证调研

核查日期：2026-11-06。范围仅为上游代码可行性，不代表已验证每个供应商实际部署的版本或分支，也没有修改线上配置、创建令牌或发起付费模型调用。

## 结论

两套架构均提供 JSON 接口，不需要从网页 DOM 抓取价格。面板登录也可以通过 HTTP 登录接口完成，不能把“需要登录认证”理解成“必须使用浏览器”。但是面板访问凭据与模型调用 API Key 不是同一类凭据，不能把任意 `sk-` 密钥填入价格采集认证栏。[S1][S2][S4][N1][N2][N4]

推荐按协议区分表单与认证：New API 优先使用面板个人访问令牌（PAT）；Sub2API 使用登录后得到的 JWT，并管理有效期和刷新。公开价格接口可作为能力探测或明确选择的模式，但不能把匿名价格视为个人实际价格，因为用户可访问分组及专属倍率可能不同。[S1][S3][S5][N2][N3][N5]

## Sub2API

核查提交：`Wei-Shaw/sub2api@0eee80ba87aa4f3aff7282bf1695aa6dc0471c36`。

| 接口 | 认证与用途 | 采集注意 |
| --- | --- | --- |
| `POST /api/v1/auth/login` | 面板登录；认证响应含 `access_token`、可选 `refresh_token`、`expires_in` | 是 HTTP API，不需要网页自动化；站点可能启用 2FA/验证码 |
| `POST /api/v1/auth/refresh` | JSON 请求 `refresh_token`，返回新的访问令牌、刷新令牌和有效期 | 刷新成功后应保存返回的新令牌，不能永久复用旧访问令牌 |
| `GET /api/v1/channels/available` | `JWTAuth` 保护的用户侧渠道与模型定价接口 | 需要站点开启 available-channels；关闭时认证成功也会返回空数组 |
| `GET /api/v1/groups/available` | `JWTAuth`，用户可访问分组 | 与可见渠道组合使用 |
| `GET /api/v1/groups/rates` | `JWTAuth`，用户专属分组倍率 | 不应只用分组默认倍率代表个人价格 |
| `GET /api/v1/model-plaza` | 可选 JWT，受站点 enabled / require_auth 控制 | 新上游可返回模型价格、官方参考价和用户倍率；不保证旧版或供应商分支存在 |
| `GET /v1/models` | 网关 `APIKeyAuth` | 模型发现接口，不是 JWT 面板渠道价格接口的替代品 |

来源：登录与刷新路由及响应结构见 [S1][S2]；用户路由与 JWT 验证见 [S3][S4]；渠道过滤、价格字段、开关及个人倍率说明见 [S5]；模型广场见 [S6][S7]；网关路由见 [S8]。

可用渠道响应包含 `platforms[].groups` 和 `supported_models[].pricing`，定价字段覆盖输入、输出、缓存读写、图片、按次计费及区间；只返回当前用户可见渠道与分组。[S5] 模型广场的官方参考价不能和渠道实际价格混淆，而且其官方参考价明确按 USD per token 定义；采集器必须依据各字段定义统一单位，不能只看字段名推断。[S7]

当前核查的普通面板用户路由没有把网关 API Key 作为 JWT 的替代认证方式。因此，建议表单写“面板访问 JWT”，而不是泛称“API 令牌”；只有填模型调用密钥时，不能承诺可以采集渠道价格。[S3][S4][S8]

## New API

核查提交：`QuantumNous/new-api@e03439033238722c0b8d4437a052445f3aeeed83`。

| 接口 | 认证与用途 | 采集注意 |
| --- | --- | --- |
| `GET /api/pricing` | 根据 HeaderNavModules 决定公开、需认证或禁用；合法 scoped PAT 可访问 | 返回价格模型、分组倍率、可用分组、支持端点等；登录身份会影响可见分组和倍率 |
| `GET /api/user/self/groups` | 面板认证；PAT 需要 `profile:read` | 查询当前用户分组 |
| `GET /api/user/self` | 面板认证；PAT 需要 `profile:read` | 识别身份与所属分组 |
| `GET /api/user/models` | 面板认证；PAT 需要 `profile:read` | 用户模型信息 |
| `GET /api/models` | 面板认证；PAT 需要 `profile:read` | 面板模型目录，不同于 `/api/models/` 管理接口 |
| `GET /v1/models` | 模型调用密钥 `TokenAuth` | 模型发现，不能替代价格与个人分组接口 |

来源：路由见 [N1][N4]；认证分类见 [N2]；价格计算上下文见 [N3]；权限规则见 [N5]；公开/认证开关见 [N6]。

应区分三种凭据：

1. **面板个人访问令牌（PAT）**：当前上游使用 `nap_` 前缀，具有权限范围和有效期；采集个人价格及分组建议授予最小的 `profile:read`，不需要管理或写入权限。[N2][N5][N7]
2. **旧版面板访问令牌**：部分站点仍用旧式访问令牌。已核查旧版 `v0.10.0` 的认证代码，认证请求要求匹配的 `New-Api-User` 头。当前上游已采用不同的面板认证实现，不能把旧版头部要求推广到全部版本。[N2][N8]
3. **模型调用密钥**：`sk-` 类型的中继 API Key 经 `TokenAuth` 验证；面板 PAT 经不同的认证路径验证。二者不能互换。[N2][N4]

`/api/pricing` 的 `model_ratio`、`completion_ratio`、缓存倍率与 `group_ratio` 等字段是结构化计费信息，不能将每个数值直接显示成“每百万 token 美元价”。此外上游已有按次计费和表达式计费等形式，适配器应保留或明确标记暂不支持的计费模式，避免输出看似有效的错误价格。[N3][N9]

## 对本项目的建议

- Sub2API 高级配置只展示 Sub2API JWT、刷新或登录相关项；New API 专属的面板令牌和 `New-Api-User` 不应出现在其表单中。协议字段应决定可见项与提交内容，不能仅改变标题。
- 保留协议适配器及 HTTP JSON 采集。New API 增加明确的“面板访问令牌”模式，不要求用户提供账号密码；旧版站点可选用户 ID。Sub2API 保留 HTTP 登录并增加 JWT 刷新能力。
- 测试连接需要实际验证价格与用户分组接口，而不只验证 `/v1/models`；分别报告认证失败、接口不支持、功能关闭、返回空价格，避免误判为站点不可用。
- 匿名模式必须明确标记，不能在个人认证失败时悄悄降级匿名并仍宣称“个人价格”。各站点版本与分支需要能力探测，不能仅凭产品名称假定接口全部可用。

以上是基于核查代码的实现建议，不是宣称本项目已经完成这些变更。

## 一手来源

- [S1: Sub2API auth routes](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/server/routes/auth.go)
- [S2: Sub2API auth handler](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/handler/auth_handler.go)
- [S3: Sub2API user routes](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/server/routes/user.go)
- [S4: Sub2API JWT middleware](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/server/middleware/jwt_auth.go)
- [S5: Sub2API available channel handler](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/handler/available_channel_handler.go)
- [S6: Sub2API model plaza routes](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/server/routes/model_plaza.go)
- [S7: Sub2API model plaza handler](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/handler/model_plaza_handler.go)
- [S8: Sub2API gateway routes](https://github.com/Wei-Shaw/sub2api/blob/0eee80ba87aa4f3aff7282bf1695aa6dc0471c36/backend/internal/server/routes/gateway.go)
- [N1: New API dashboard routes](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/router/api-router.go)
- [N2: New API authentication middleware](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/middleware/auth.go)
- [N3: New API pricing handler](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/controller/pricing.go)
- [N4: New API relay routes](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/router/relay-router.go)
- [N5: New API access token route scopes](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/middleware/access_token_routes.go)
- [N6: New API header navigation authentication](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/middleware/header_nav.go)
- [N7: New API PAT model](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/model/user_access_token.go)
- [N8: New API v0.10.0 authentication, pinned tag commit](https://github.com/QuantumNous/new-api/blob/ee53a7b6bf875778595b0437a5208d65e7e0905c/middleware/auth.go)
- [N9: New API pricing model](https://github.com/QuantumNous/new-api/blob/e03439033238722c0b8d4437a052445f3aeeed83/model/pricing.go)
