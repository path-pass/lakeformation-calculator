# 场景格式

右上角 ⋯ 菜单的「以 JSON 编辑整个场景」载入当前完整结构；场景页各分类也可切到 JSON 单独编辑。仓库内置的合成场景和查询见 [site/demo.mjs](../site/demo.mjs)。

导入要求 UTF-8 JSON，顶层包含 `schemaVersion: 1`、`resources`、`principals` 和 `grants`。记录 `id` 在整份场景的各集合中唯一。同名重建的对象分配新 ID。资源 `parentId` 和 `catalogId` 关联同区同账号内的对象。悬空链接可用 `rawTarget`、`targetId` 和 `targetStatus` 分别记录原引用、解析到的 ID 和状态。直接从 AWS 导出的结果需要先转换并标明采集范围。

自定义资源和身份的名称可通过 `lang` 指定字形，例如 `zh-CN` 或 `ja`。

导入最多 2 MiB。模拟限制全部样本合计 10,000 个单元格、上游授权链最多 32 层，并限制样本与适用授权路径的组合。超过上限时会提示减少行、列或授权，当前可用场景和结果会保留。参与比较的 IAM、样本和路径字符串最多 4,096 字符，Glue 列类型最多 512 字符、16 层。

| 数据 | 常用字段 |
| --- | --- |
| `resources` | `type`、`name`、`account`、`region`、`parentId`、`catalogId`、`columns`、`tags`、`parameters`、`registration`、`encryption`。列含 `name`、Glue `type`、可选 `partitionKey`、`path`、`tags`。 |
| `principals`、`accounts` | 身份的 `type`、`account`、`arn`、`roleArn`、`groups`、`memberships`、`admin`、`appointedAt`、`integration` 与 `identityMapped`。账号可带 `crossAccountVersion`。 |
| `lfTags`、`expressions` | LF-Tag 词表的账号、区域、名称和值。表达式正文 `expression` 用 `{"department":["sales"],"area":["us","ca"]}`，同键 OR、不同键 AND。 |
| `grants`、`filters` | `principalId`、`permissions`、`grantable`、`selector`、`filterId`、`condition`、`upstreamId`、`shareId`。可用 `effective`、`revoked`、`order`、`grantedAt` 保存生效事实及顺序。过滤器用 `tableId`、`columns.include` 或 `columns.exclude`、`predicate`。 |
| `shares`、`optIns`、`locations` | 共享双方、建立时版本、`mechanism`、`status` 与先决条件。Opt-in 用 `principalId`、`selector`、`account` 或属性 `condition`。位置用 `prefix`、`registrationCatalogId`、`mode`、`ownerRegistered`、`registrationRoleId`、`roleTrust`、密钥证据。 |
| `rlsPolicies`、`rlsAttachments` | 策略的 `status`、`predicate`、`attachmentColumns`、`referenceTableIds`。附件用 `policyId`、建立方 `account`、`selector` 和 `scope`（`type: default/account/group/principal`、适用时带 `id`），可带 `condition`、`shareId`。 |
| `iam` | 当前请求的 `principalId`、`action`、`resource` ARN，必要时加 `resourceAccount`、`scope`、`context`。填写观察到的 `status` 或本地求值的 `policies`。策略和请求上下文见 [操作请求与证据](operations.md)。 |
| `samples`、`completeness` | `samples` 按表 ID 保存合成对象行。各数据集的完整性为 `complete`、`partial` 或 `unknown`，也可按资源 ID、Catalog 或账号填写。 |

存储注册由表的 `locationId`、S3 主位置和最近的适用注册前缀解析。位置记录的 `mode` 与表上的 `registration` 如有冲突，相关路径显示不确定。共享范围用 `resourceId` 或 `resourceIds` 表示，已有精确授予也可通过 `grant.shareId` 关联该共享。LF-Tag 对象和列赋值使用字符串或字符串数组，保存表达式正文始终使用非空的键值列表。

常见的 `selector` 如下。

- `{"type":"named","resourceId":"orders"}`
- `{"type":"allTables","databaseId":"retail"}`
- `{"type":"anyTable","catalogId":"catalog"}`
- `{"type":"tagPolicy","catalogId":"catalog","resourceType":"table","expressionId":"public-sales"}`

`BIGINT`、`DECIMAL` 和 `NUMERIC` 样本非空值使用十进制 JSON 字符串。JSON `null` 表示 SQL NULL，省略字段表示未采集。详情中的样本状态表示逐单元格的访问资格。

## 完整示例

把下方 JSON 粘贴到 ⋯ 菜单的「以 JSON 编辑整个场景」并应用。在提问页选「能看到哪些数据」，身份选 `Analyst`、表选 `orders`，点「看结论」。网格里可对照 US 和 JP 样本中 `total` 的访问资格。

```json
{
  "schemaVersion": 1,
  "resources": [
    {
      "id": "catalog", "name": "AwsDataCatalog", "type": "catalog",
      "account": "111122223333", "region": "ap-northeast-1"
    },
    {
      "id": "retail", "name": "retail", "type": "database", "parentId": "catalog",
      "account": "111122223333", "region": "ap-northeast-1"
    },
    {
      "id": "orders", "name": "orders", "type": "table",
      "parentId": "retail", "catalogId": "catalog",
      "account": "111122223333", "region": "ap-northeast-1",
      "columns": [
        {"name": "region", "type": "string"},
        {"name": "total", "type": "decimal(10,2)"}
      ]
    }
  ],
  "principals": [
    {"id": "analyst", "name": "Analyst", "type": "iamRole", "account": "111122223333"}
  ],
  "grants": [
    {
      "id": "read-us-totals", "principalId": "analyst", "permissions": ["SELECT"],
      "selector": {"type": "named", "resourceId": "orders"},
      "filterId": "us-totals"
    }
  ],
  "filters": [
    {
      "id": "us-totals", "tableId": "orders", "columns": {"include": ["total"]},
      "predicate": "region = 'US'"
    }
  ],
  "samples": {
    "orders": [
      {"region": "US", "total": "154.00"},
      {"region": "JP", "total": "82.35"}
    ]
  },
  "completeness": {"grants": "complete", "rlsAttachments": "complete"}
}
```
