# sub2api 隐藏分组与手动配置调研

访问日期：2026-11-23。审查版本：`v0.2.24`，commit `5c2982a81b46e2142d0143d2f83c1ce9c4da1d24`；`main` 当前 commit `328db26f450edbdf9f8d4344a3ea903ac6396842`，仅比 `v0.2.24` 多一个同步 `VERSION` 的提交。所有示例字段均为源码结构示意，不是生产请求或响应；文中不含真实凭据。

1. 结论

1. 在审查的 `v0.2.24` 路由、前端与 service 源码中，未找到“创建 API Key 时专门枚举隐藏分组”的另一官方端点；创建弹窗初始化仍调用 `GET /api/v1/groups/available`，创建请求只提交已知 `group_id`。【issue/仓库中实际存在】来源：[KeysView.vue@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/frontend/src/views/user/KeysView.vue#L1660-L1665)、[api_key_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/api_key_handler.go#L33-L47)（2026-11-23）。
2. 分组准入由 active 状态、`allowed_groups`、有效订阅及用户级 `restrict_public_groups` 控制；未发现独立的 `hidden` 字段，因此“只在创建 Key 时可见”更像 UI 选择性展示、账号权限、认证方式或部署版本差异。【issue/仓库中实际存在】来源：[api_key_service.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/api_key_service.go#L1046-L1094)、[user.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/user.go#L82-L100)（2026-11-23）。
3. 手工配置只有名称和 `0.01` 不足：至少还要平台、倍率、模型来源，以及按模型记录的价格/计费模式；`0.01` 只是分组倍率，不等同于最终价格。【issue/仓库中实际存在】来源：[group schema@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/ent/schema/group.go)、[channel_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/admin/channel_handler.go#L60-L92)（2026-11-23）。

2. 证据

| 可信度 | 证据与原文关键句 | 来源（访问日期） |
|---|---|---|
| 【issue/仓库中实际存在】 | 用户路由挂普通用户 JWT，并注册 `/groups/available`、`/groups/rates`、`/keys`；原文：`groups.GET("/available", h.APIKey.GetAvailableGroups)`、`groups.GET("/rates", ...)`。 | [routes/user.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/server/routes/user.go#L82-L103)（2026-11-23） |
| 【issue/仓库中实际存在】 | Key 创建请求只携带目标组 ID 等配置，原文结构含 `GroupID *int64 json:"group_id"`；没有“发现隐藏组”参数。 | [api_key_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/api_key_handler.go#L33-L47)（2026-11-23） |
| 【issue/仓库中实际存在】 | 创建时只验证用户提交的组：`if req.GroupID != nil` 后查组并执行 `canUserBindGroup`；失败返回 `ErrGroupNotAllowed`，不会另外返回组清单。 | [api_key_service.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/api_key_service.go#L519-L530)（2026-11-23） |
| 【issue/仓库中实际存在】 | 订阅组必须有有效订阅；标准公开组默认人人可绑定，但用户开启 `RestrictPublicGroups` 后必须在 `AllowedGroups`；专属组也必须在 `AllowedGroups`。原文：`if !isExclusive && !u.RestrictPublicGroups { return true }`。 | [user.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/user.go#L82-L100)（2026-11-23） |
| 【issue/仓库中实际存在】 | `GetAvailableGroups` 先 `ListActive`，再按标准组或有效订阅过滤；因此停用组不会进入该列表。 | [api_key_service.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/api_key_service.go#L1046-L1094)（2026-11-23） |
| 【issue/仓库中实际存在】 | 前端创建弹窗的组下拉来自同一个可用组接口；原文：`groups.value = await userGroupsAPI.getAvailable()`，且 API 实现是 `apiClient.get<Group[]>('/groups/available')`。 | [KeysView.vue@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/frontend/src/views/user/KeysView.vue#L1660-L1665)；[groups.ts@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/frontend/src/api/groups.ts#L16-L27)（2026-11-23） |
| 【issue/仓库中实际存在】 | `/groups/available` 返回普通 `dto.Group`；该 DTO 有 `id/name/platform/rate_multiplier/is_exclusive/status`，但没有 `model_allowlist` 或 `model_pricing`。 | [dto/types.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/dto/types.go#L93-L168)；[api_key_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/api_key_handler.go#L320-L340)（2026-11-23） |
| 【issue/仓库中实际存在】 | Group schema 明确有 `is_exclusive`、`status`、`subscription_type`、`model_allowlist`；本次审查未发现独立 `hidden` 字段。关键原文：`field.Bool("is_exclusive").Default(false)`。 | [group schema@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/ent/schema/group.go)（2026-11-23） |
| 【issue/仓库中实际存在】 | 分组模型白名单结构就是 `enabled` 与 `models`；原文：`type GroupModelAllowlist struct { Enabled bool; Models []string }`，启用时模型不能为空。 | [group_model_allowlist.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/group_model_allowlist.go#L14-L19)（2026-11-23） |
| 【issue/仓库中实际存在】 | 管理员渠道 DTO 的 `model_pricing` 至少覆盖 `platform/models/billing_mode`、输入、输出、缓存读写、图片、按次请求、`intervals/time_pricing`。 | [channel_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/admin/channel_handler.go#L60-L92)（2026-11-23） |
| 【issue/仓库中实际存在】 | 普通管理 API 成功响应统一包成 `{code,message,data}`；原文 `Response{Code: 0, Message: "success", Data: data}`。 | [response.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/pkg/response/response.go#L15-L40)（2026-11-23） |
| 【官方文档明确】 | 管理员 scoped key 的 `groups.list.read` 只含所选分组的 ID、名称、平台与状态，“不含费率或模型配置”；`groups.models.read` 只提供组标识与模型白名单；完整分组配置需要全站 `groups.read`。 | [admin-api-keys.md@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/docs/admin-api-keys.md#L31-L44)；[admin-api-keys.md#L68-L74](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/docs/admin-api-keys.md#L68-L74)（2026-11-23） |
| 【issue/仓库中实际存在】 | scoped `groups.models.read` 的返回白名单原文为 `{"id","name","platform","status","model_allowlist"}`；`groups.read` 才复用完整管理组 DTO，其中含 `model_pricing`。 | [custom_admin_key_group_models.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/admin/custom_admin_key_group_models.go#L20-L38)；[adminaccess/catalog.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/pkg/adminaccess/catalog.go#L32-L57)（2026-11-23） |
| 【issue/仓库中实际存在】 | `/v1/models` 路由先挂 `apiKeyAuth`；handler 从认证上下文读取 `apiKey.Group`，再按该 Key 的 group/platform 和白名单生成模型列表。 | [routes/gateway.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/server/routes/gateway.go#L198-L229)；[gateway_handler.go@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/gateway_handler.go#L1158-L1218)（2026-11-23） |
| 【issue/仓库中实际存在】 | `v0.2.23` 的 `Models` 同样依赖 `apiKey.Group`；`v0.2.24` 增加了 Anthropic 长上下文模型展开及相关组逻辑，但没有改成无需用户 API Key 的发现接口，因此不改变本结论。 | [gateway_handler.go@v0.2.23](https://github.com/Wei-Shaw/sub2api/blob/5af9afb588c4b014b3df9db7d4073af1f8ae01b6/backend/internal/handler/gateway_handler.go#L1158-L1228)；[v0.2.23...v0.2.24 compare](https://github.com/Wei-Shaw/sub2api/compare/v0.2.23...v0.2.24)（2026-11-23） |
| 【issue/仓库中实际存在】 | `v0.2.24...main` 的 compare 只有一个提交，修改文件仅 `backend/cmd/server/VERSION`（`0.2.23` → `0.2.24`），因此 `main` 与 `v0.2.24` 在该结论上的源码等价。 | [compare v0.2.24...main](https://github.com/Wei-Shaw/sub2api/compare/v0.2.24...main)（2026-11-23） |
| 【官方文档明确】 | 官方 README 写的是 LGPL-3.0-or-later；原文：`GNU Lesser General Public License v3.0 (or later)`。本次仅引用事实与短关键句，不复制大段源码。 | [README.md@v0.2.24](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/README.md#L954-L956)（2026-11-23） |

3. 端点对照表

| 端点 | 认证 | 未创建 Key 时能否发现分组 | 能否给出模型/价格 | 条件与原因 |
|---|---|---|---|---|
| `GET /api/v1/groups/available` | 普通用户 JWT | 可以，但只限该 JWT 对应账号按权限可见且 active 的组 | 否 | 枚举 active 组后按 `allowed_groups`、专属组、有效订阅、`restrict_public_groups` 过滤；DTO 不含 allowlist/model pricing。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/api_key_service.go#L1046-L1094)（2026-11-23） |
| `GET /api/v1/groups/rates` | 普通用户 JWT | 否 | 仅用户专属组倍率覆盖 | 返回 `groupID -> rate_multiplier` 覆盖表；不能创造或枚举系统中尚未出现的组。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/api_key_handler.go#L342-L355)（2026-11-23） |
| `GET /api/v1/channels/available` | 普通用户 JWT | 仅当组同时出现在用户可用组与 active 渠道的 `GroupIDs` 交集 | 是 | 功能开关默认关闭；关闭返回空数组。只保留 active 渠道，按用户可用组交集过滤；模型来自渠道 mapping ∪ pricing，并可走全局价格回填。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/available_channel_handler.go#L41-L47)；[源码#L131-L185](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/available_channel_handler.go#L131-L185)（2026-11-23） |
| `GET /api/v1/model-plaza` | optional JWT；可匿名，可配置强制登录 | 可以；登录后账号专属组仅在授权/有效订阅时可见 | 是 | 功能需启用；匿名只看非专属组；登录用户还受 `allowed_groups`、订阅和 `restrict_public_groups` 过滤；无模型的组不输出。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/model_plaza_handler.go#L109-L186)（2026-11-23） |
| `GET /api/v1/keys` | 普通用户 JWT | 否 | 只显示已有 Key 所绑定的组 | 只能列当前账号已有 Key，不能用于证明未创建 Key 前存在隐藏组。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/server/routes/user.go#L82-L103)（2026-11-23） |
| `GET /v1/models` | 用户 API Key（Bearer、`x-api-key` 或 Gemini `x-goog-api-key`） | 否 | 是 | 必须已有有效 Key 和组；模型受该 Key 绑定 group/platform、账号映射、`model_allowlist` 与 fallback 影响。[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/server/middleware/api_key_auth.go#L39-L99)；[源码](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/gateway_handler.go#L1158-L1218)（2026-11-23） |
| `GET /api/v1/admin/groups` | 管理员 JWT 或管理员 Key | 可以（管理权限） | scoped `groups.models.read` 只给白名单；全站 `groups.read` 给完整组配置与 `model_pricing` | 普通用户不可用；scoped key 按精确路由/权限登记，scoped `groups.list.read` 明确不含费率或模型配置。[文档](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/docs/admin-api-keys.md#L31-L44)（2026-11-23） |
| `GET /api/v1/admin/channels` | 管理员 JWT；scoped key 精确支持情况未确认 | 可间接看到 `group_ids` | 是：`model_pricing`、mapping、features | 路由存在，DTO 返回渠道价与组 ID；但当前文档/权限目录未找到渠道的 scoped 权限登记，不能承诺 scoped key 可读。[路由](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/server/routes/admin.go#L788-L799)（2026-11-23） |

补充判断：如果同一普通账号 JWT 在创建弹窗看不到、却能通过另一条请求看到该组，应优先比较创建弹窗实际发出的 `/groups/available` 请求，而不是假定存在未文档化的隐藏组端点；这属于验证方法，不是已观测到的事实。【社区声称未验证】

4. 手动配置最小方案

以下是产品侧建议的最小数据模型，依据上面的源码字段设计，不是声称 sub2api 已提供某个“隐藏组导入 API”。

- 必填：显示名称、平台、分组倍率（`rate_multiplier`，例如 `0.01`）、一个明确的模型来源，以及该模型来源对应的价格依据。[Group schema](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/ent/schema/group.go)（2026-11-23）【issue/仓库中实际存在】
- 模型来源可采用：手工输入 `model_allowlist.models`；或由运营人员从当前账号可见组/管理员渠道录入模型 ID。白名单格式是 `{ "enabled": true, "models": ["<MODEL_ID>"] }`；没有模型清单时无法可靠推出可用模型。[GroupModelAllowlist](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/service/group_model_allowlist.go#L14-L19)（2026-11-23）【issue/仓库中实际存在】
- 每个模型至少保存：平台、模型 ID、`billing_mode`；再按模式保存输入/输出/缓存价格、图片价格、`per_request_price` 或分段 `intervals`。若采用时间价，还需 `time_pricing`。[channel pricing DTO](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/admin/channel_handler.go#L60-L92)（2026-11-23）【issue/仓库中实际存在】
- 价格必须标记口径：`price_basis=provider_base|effective_after_group_multiplier`。若保存的是渠道基准价，可与 `rate_multiplier` 分开；若保存最终实付价，必须保留推导依据，避免把 `0.01` 误当作单价。
- 建议为手工组保存稳定业务键（例如 `manual:<owner>:<name>`），不要只依赖无法自动获得的 group ID；UI 明确标记“手工配置、不可自动发现”，与 API 发现组分开。
- 若配置订阅组，再补 `subscription_type`、日/周/月额度、`peak`、图片/视频独立倍率；这些字段存在，但除名称和 `0.01` 外不能由现有可见信息唯一推导。[Group DTO](https://github.com/Wei-Shaw/sub2api/blob/5c2982a81b46e2142d0143d2f83c1ce9c4da1d24/backend/internal/handler/dto/types.go#L93-L168)（2026-11-23）【issue/仓库中实际存在】

最小结构示意（仅字段结构，不是可直接发送的生产请求）：

```json
{
  "name": "公益池0.01x",
  "platform": "<anthropic|openai|gemini|...>",
  "rate_multiplier": 0.01,
  "model_allowlist": {"enabled": true, "models": ["<MODEL_ID>"]},
  "model_pricing": [{
    "platform": "<PLATFORM>",
    "models": ["<MODEL_ID>"],
    "billing_mode": "token",
    "input_price": 0,
    "output_price": 0
  }],
  "price_basis": "effective_after_group_multiplier"
}
```

`price_basis` 是建议的产品元数据，不是本次确认的 sub2api 字段；真实提交到 sub2api 时应按目标版本的 group/channel 请求结构转换，且价格必须由可信来源或运营人员填入，不能从名称或 `0.01` 猜测。

5. 不确定性与缺口

- 未找到 scoped 管理员 Key 对 `/api/v1/admin/channels` 的精确权限名及返回裁剪规则；已确认路由和 DTO，但文档/权限目录中没有对应 channel 权限条目，因此不能断言 scoped key 可读。需要目标实例的权限目录响应或对应版本集成测试才能确认。
- 未验证任何具体生产 sub2api 实例的部署版本、当前前端资源、账号 JWT 权限和实际响应；本文确认的是 tag `v0.2.24` 的公开源码及 `main` 的版本同步差异。若生产不是 `v0.2.23`/`v0.2.24`，需要补充其精确版本源码。
- “未发现 `hidden` 字段”是本次对相关 route/schema/service/DTO 源码审查的结论，不是对所有分支、插件或未来提交的数学证明；本文没有发现可绕过上述账号权限规则的官方普通用户端点。
- 没有使用或验证生产凭据、生产请求或真实价格数据；示例中的 `input_price`、`output_price` 只是结构占位，不能作为模型价格事实。
- 未找到可靠的社区来源证明“隐藏组只在创建 Key 时出现”；因此该说法按【社区声称未验证】处理，不能替代同账号 `/groups/available` 的实际对比。
