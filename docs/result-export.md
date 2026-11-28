# 结果导出格式

`exportVersion: 1` 标识导出格式，`ruleVersion` 记录模拟规则版本，`schemaVersion` 记录输入快照格式版本。`query` 保存运行的请求，`resources` 保存资源结论，`operation` 保存操作结论和步骤。选择「查看 LF 有效权限」时，`operation` 为 `null`。

状态值为 `allow`、`deny`、`unknown`、`notApplicable`。权限的 `grantable.scopes` 保留各路径的状态、列和行条件、受让人范围及待检查的 IAM。证据用 `code` 和 `params` 表达原因，界面按所选语言显示。列默认继承 `lfTags`，`columnLfTags` 只记录该列显式覆盖的键。

共享对象在第一次出现处保存，其他位置用 `null` 占位。顶层 `references` 用 JSON Pointer 把每个占位位置指向原对象。没有出现在 `references` 中的 `null` 是原值。

## 完整示例

下方是可以复制给 JSON 读取工具的完整导出文件。模拟器的输入入口接收[快照](snapshot.md)和[操作请求](operations.md)。

要在模拟器中生成这个结果，从快照示例保留 `schemaVersion` 和 `principals`，把 `resources` 和 `grants` 设为空数组并省略其他字段。应用后选择 `Analyst` 和「全部区域」，将「操作」设为「其它 API（JSON）」。在请求面板清空「引用列」，把 `{"operation":{"type":"GetTable","targetId":"orders"},"context":{}}` 粘贴到「额外操作参数与上下文（JSON）」，运行并导出。目标表未采集，操作结论为 `unknown`，步骤中的证据通过 JSON Pointer 指向操作级的同一条证据。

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
