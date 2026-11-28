# 结果导出格式

`exportVersion: 1` 标识导出格式，`ruleVersion` 记录模拟规则版本，`schemaVersion` 记录输入场景格式版本。`query` 保存运行的请求，`resources` 保存资源结论，`operation` 保存操作结论和步骤。问「能看到哪些数据」或「有哪些权限」时，请求不带操作，`operation` 为 `null`。

状态值为 `allow`、`deny`、`unknown`、`notApplicable`。权限的 `grantable.scopes` 保留各路径的状态、列和行条件、受让人范围及待检查的 IAM。证据用 `code` 和 `params` 表达原因，界面按所选语言显示。列默认继承 `lfTags`，`columnLfTags` 只记录该列显式覆盖的键。

每列的 `rows.columns[*]` 除 `status`、`predicate` 和 `evidence` 外还有 `rowRange`：`known` 表示可见的行已经确定；`uncertain` 表示生效的路径里有无法确定的部分，例如授权未完整采集、RLS 策略状态未采集，或条件含子查询等需要逐行外部观察才能求值的写法，或条件依赖请求里没有给出的请求级事实（`CURRENT_DATE` 需要的请求时间、动态属性）。是否有样本不影响 `rowRange`。已撤销或被合并吸收的路径不计入。`predicate` 只是条件文本：即使它是 `TRUE`，`rowRange` 为 `uncertain` 时也不表示整张表可见。

查询操作（`AthenaSelect`、`GlueSparkSelect`、`SpectrumSelect`、`EngineSelect`）的 `operation.sourcePrincipal` 记录读取源表时实际使用的身份：`id` 是身份 ID；无法确定时 `id` 为 `null`，`reason` 用 `code` 和 `params` 说明原因。`operation.targetId` 是跟随 Resource Link 后实际检查的对象；目标未能解析（例如链接目标缺失）时省略 `targetId`，原因见步骤证据。解析出目标和身份时，`operation.sourceAccess` 说明源表这次按什么检查：`lakeFormation` 表示按 Lake Formation 授权，`iam` 表示按 IAM 权限：表的位置未注册到 Lake Formation，或处于混合访问模式而身份未加入，具体原因见该表的注册证据（`fact.registrationUnregistered`、`fact.registrationHybrid`），`unknown` 表示无法确定。

共享对象在第一次出现处保存，其他位置用 `null` 占位。顶层 `references` 用 JSON Pointer 把每个占位位置指向原对象。没有出现在 `references` 中的 `null` 是原值。

## 完整示例

下方是可以复制给 JSON 读取工具的完整导出文件。模拟器的输入入口接收[场景](snapshot.md)和[操作请求](operations.md)。

要在模拟器中生成这个结果，从场景示例保留 `schemaVersion` 和 `principals`，把 `resources` 和 `grants` 设为空数组并省略其他字段，用右上角 ⋯ 菜单的「以 JSON 编辑整个场景」应用。在提问页选「操作能否成功」，身份选 `Analyst`，操作选「其它 API（JSON）」，把 `{"operation":{"type":"GetTable","targetId":"orders"},"context":{}}` 粘贴到「更多请求参数（可选）」的请求 JSON，点「看结论」后用 ⋯ 菜单的「导出结论 JSON」导出。目标表未采集，操作结论为 `unknown`，步骤中的证据通过 JSON Pointer 指向操作级的同一条证据。

```json
{
  "ruleVersion": "1.2.0",
  "schemaVersion": 1,
  "query": {
    "principalId": "analyst",
    "context": {},
    "operation": {"type": "GetTable", "targetId": "orders"}
  },
  "resources": [],
  "operation": {
    "status": "unknown",
    "evidence": [
      {
        "id": "GetTable|[[\"orders\"],\"R8\",\"unknown\",\"operation.requestObjectMissing\",{},\"https://docs.aws.amazon.com/lake-formation/latest/dg/resource-links-glue-apis.html\",null]",
        "rule": "R8",
        "code": "operation.requestObjectMissing",
        "params": {},
        "records": ["orders"],
        "sources": [
          {"url": "https://docs.aws.amazon.com/lake-formation/latest/dg/resource-links-glue-apis.html"}
        ],
        "kind": "missingEvidence"
      }
    ],
    "steps": [
      {"status": "unknown", "evidence": [null], "id": "glue"}
    ]
  },
  "exportVersion": 1,
  "references": {
    "/operation/steps/0/evidence/0": "/operation/evidence/0"
  }
}
```
