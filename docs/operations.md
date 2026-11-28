# 操作请求与证据

顶部操作可选择目标和执行角色。「执行角色与请求上下文」接受包含 `operation` 和 `context` 的 JSON 对象。选择「其它 API（JSON）」后可在 `operation.type` 填入 API 名称。例如 `GrantPermissions` 的 `operation.grant` 使用与[快照](snapshot.md)相同的授权格式。

Glue 的列表可填写 `resourceShareType`。Athena 可填写 `workgroupArn`、`workgroupMode`、`resultMode`、`defaultDatabaseId`、`engineVersion` 和引用列信息。`defaultDatabaseId` 指向查询账号、区域及 Catalog 中名为 `default` 的库。普通共享表可用 `linkId` 指定表链接或库链接。EMR 文件路径插件要求 `engineVersion` 至少为 `7.13.0`。

`operation.evidence` 可按操作步骤 ID 提供已解析的非 IAM 决定。引擎、身份集成、KMS、端点、RAM 和存储状态也可由输入证据补全。

IAM 快照每条记录对应一个具体步骤。预设的专用 `scope` 可在决定性证据中定位，例如 Athena 的 `startQuery`、`getDataAccess`、`queryPlanning`、`registrationStorage` 和 `resultStorage`。本地策略输入用 `identity`、`resource`、`boundary`、`session` 和适用的 `scp`、`rcp`。组织 `levels` 从根经 OU 到账号，每层是该层的策略集合。策略未采集全时用 `complete: false`。IAM 上下文键可通过 `context.iam` 提供，缺失值用 `null` 表示。

RLS 动态变量从 `context.attributes` 取值，例如 `{"context.iam.department":"sales"}`。`null` 表示已知不存在，省略表示未采集。超出内置 RLS 求值范围的子查询或函数可使用带 `id`、`principalId`、`resourceId`、`mode`、`predicate`、`sampleIndex` 与 `status` 的 `context.predicateResults` 请求级证据。

## 完整示例

打开预载合成示例，保留顶部默认的查询主体、区域、Athena 操作、目标和引用列。展开「执行角色与请求上下文」，把下方 JSON 粘贴到「额外操作参数与上下文（JSON）」后运行。`resultConfiguration` 为托管结果配置提供一条允许的观察记录。

```json
{
  "operation": {
    "engineVersion": 3,
    "workgroupMode": "iam",
    "workgroupArn": "arn:aws:athena:ap-northeast-1:111122223333:workgroup/synthetic",
    "resultMode": "managed",
    "defaultDatabaseId": "default",
    "evidence": {
      "resultConfiguration": {"id": "observed-results", "status": "allow"}
    }
  },
  "context": {}
}
```

输出字段见[结果导出](result-export.md)。
