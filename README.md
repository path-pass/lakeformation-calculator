# Lake Formation 权限模拟器

在浏览器内编辑 AWS 配置快照，查看某个主体的 Lake Formation 权限、可转授范围、可见元数据和操作执行结论。每项结论保留规则编号、输入记录和依据。仓库包含合成示例，可直接运行 Athena 单表查询模拟，再对照仅允许 US 行读取的 `orders.total`。

页面加载后可离线计算。快照和结果留在页面内存，可导出 JSON。添加数据前可用「导出快照」保存现有输入。

界面支持简体中文、英文和日文。首次使用时按浏览器语言偏好选择，未匹配时使用英文。此后只在本地保存手动选择的语言。自定义资源和主体的名称可通过 `lang` 指定字形，例如 `zh-CN` 或 `ja`。AWS 文档引用保留英文原文。

## 本地运行

项目通过 `mise.toml` 固定 Node 24.16.0。HTML、CSS 和 ES modules 均位于 `site/`。

```sh
mise exec -- node scripts/smoke.mjs --serve
mise exec -- node --test
mise exec -- node scripts/smoke.mjs
```

第一条命令打印本地站点 URL。冒烟测试会启动独立的回环服务，验证 GitHub Pages 项目子路径的直访、刷新和资源加载。GitHub Actions 在 PR 执行这些检查，在 `main` 更新并通过检查后上传 `site/`，由配置了 GitHub Actions 源的 `github-pages` 环境发布。

## 快照格式

界面的「编辑完整 JSON」载入当前完整结构。合成输入和查询见 [site/demo.mjs](site/demo.mjs)。导入要求 UTF-8 JSON、`schemaVersion: 1`、`resources`、`principals` 和 `grants`。记录 `id` 在整份快照的各集合中唯一。同名重建的对象分配新 ID。资源 `parentId` 和 `catalogId` 关联同区同账号内的对象。悬空链接可用 `rawTarget`、`targetId` 和 `targetStatus` 分别记录原引用、解析到的 ID 和状态。直接从 AWS 导出的结果需要先转换并标明采集范围。

导入最多 2 MiB。模拟限制全部样本合计 10,000 个单元格、上游授权链最多 32 层，并限制样本与适用授权路径的组合。超过上限时会提示减少行、列或授权，当前可用快照和结果会保留。参与比较的 IAM、样本和路径字符串最多 4,096 字符，Glue 列类型最多 512 字符、16 层。

| 数据 | 常用字段 |
| --- | --- |
| `resources` | `type`、`name`、`account`、`region`、`parentId`、`catalogId`、`columns`、`tags`、`parameters`、`registration`、`encryption`。列含 `name`、Glue `type`、可选 `partitionKey`、`path`、`tags`。 |
| `principals`、`accounts` | 主体的 `type`、`account`、`arn`、`roleArn`、`groups`、`memberships`、`admin`、`appointedAt`、`integration` 与 `identityMapped`。账号可带 `crossAccountVersion`。 |
| `lfTags`、`expressions` | LF-Tag 词表的账号、区域、名称和值。表达式正文 `expression` 用 `{"department":["sales"],"area":["us","ca"]}`，同键 OR、不同键 AND。 |
| `grants`、`filters` | `principalId`、`permissions`、`grantable`、`selector`、`filterId`、`condition`、`upstreamId`、`shareId`。可用 `effective`、`revoked`、`order`、`grantedAt` 保存生效事实及顺序。过滤器用 `tableId`、`columns.include` 或 `columns.exclude`、`predicate`。 |
| `shares`、`optIns`、`locations` | 共享双方、建立时版本、`mechanism`、`status` 与先决条件。Opt-in 用 `principalId`、`selector`、`account` 或属性 `condition`。位置用 `prefix`、`registrationCatalogId`、`mode`、`ownerRegistered`、`registrationRoleId`、`roleTrust`、密钥证据。 |
| `rlsPolicies`、`rlsAttachments` | 策略的 `status`、`predicate`、`attachmentColumns`、`referenceTableIds`。附件用 `policyId`、建立方 `account`、`selector` 和 `scope`（`type: default/account/group/principal`、适用时带 `id`），可带 `condition`、`shareId`。 |
| `iam` | 当前请求的 `principalId`、`action`、`resource` ARN，必要时加 `resourceAccount`、`scope`、`context`。填写观察到的 `status` 或本地求值的 `policies`。 |
| `samples`、`completeness` | `samples` 按表 ID 保存合成对象行。各数据集的完整性为 `complete`、`partial` 或 `unknown`，也可按资源 ID、Catalog 或账号填写。 |

存储注册由表的 `locationId`、S3 主位置和最近的适用注册前缀解析。位置记录的 `mode` 与表上的 `registration` 如有冲突，相关路径显示不确定。共享范围用 `resourceId` 或 `resourceIds` 表示，已有精确授予也可通过 `grant.shareId` 关联该共享。LF-Tag 对象和列赋值使用字符串或字符串数组，保存表达式正文始终使用非空的键值列表。

`selector` 的常见形态如下：

```json
{ "type": "named", "resourceId": "orders" }
{ "type": "allTables", "databaseId": "retail" }
{ "type": "anyTable", "catalogId": "catalog" }
{ "type": "tagPolicy", "catalogId": "catalog", "resourceType": "table", "expressionId": "public-sales" }
```

`BIGINT`、`DECIMAL` 和 `NUMERIC` 样本非空值使用十进制 JSON 字符串。JSON `null` 表示 SQL NULL，省略字段表示未采集。详情中的样本状态表示逐单元格的访问资格。

## 操作与证据

顶部操作可选择目标和执行角色，也可在「执行角色与请求上下文」中填写 `{ "operation": {...}, "context": {...} }`。选择「其它 API（JSON）」后可在 `operation.type` 填入 API 名称。例如 `GrantPermissions` 的 `operation.grant` 使用与快照相同的授权格式。Glue 的列表可填写 `resourceShareType`，Athena 可填写 `workgroupArn`、`workgroupMode`、`resultMode`、`defaultDatabaseId`、`engineVersion` 和引用列信息。可用 `operation.evidence` 按操作步骤 ID 提供已解析的非 IAM 决定，例如 `{"resultConfiguration":{"id":"observed-results","status":"allow"}}`。

Athena 的 `defaultDatabaseId` 指向查询账号、区域及 Catalog 中名为 `default` 的库。普通共享表可用 `linkId` 指定表链接或库链接。EMR 文件路径插件要求 `engineVersion` 至少为 `7.13.0`。

IAM 快照每条记录对应一个具体步骤。预设的专用 `scope` 可在决定性证据中定位，例如 Athena 的 `startQuery`、`getDataAccess`、`queryPlanning`、`registrationStorage` 和 `resultStorage`。本地策略输入用 `identity`、`resource`、`boundary`、`session` 和适用的 `scp`、`rcp`。组织 `levels` 从根经 OU 到账号，每层是该层的策略集合。策略未采集全时用 `complete: false`。IAM 上下文键可通过 `context.iam` 提供，缺失值用 `null` 表示。

RLS 动态变量从 `context.attributes` 取值，例 `{"context.iam.department":"sales"}`。`null` 表示已知不存在，省略表示未采集。超出内置 RLS 求值范围的子查询或函数可使用带 `id`、`principalId`、`resourceId`、`mode`、`predicate`、`sampleIndex` 与 `status` 的 `context.predicateResults` 请求级证据。引擎、身份集成、KMS、端点、RAM 和存储状态也可由输入证据补全。

导出的结果用 `ruleVersion` 记录规则版本，状态值为 `allow`、`deny`、`unknown`、`notApplicable`。权限的 `grantable.scopes` 保留各路径的状态、列和行条件、受让人范围及待检查的 IAM。证据用 `code` 和 `params` 表达原因，界面按所选语言显示。展开操作步骤可查看决定性证据和不确定原因。

结果导出用 `exportVersion: 1` 标识格式。共享对象在第一次出现处保存，其他位置用 `null` 占位。顶层 `references` 用 JSON Pointer 把每个占位位置指向原对象。列默认继承 `lfTags`，`columnLfTags` 只记录该列显式覆盖的键。
