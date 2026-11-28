# Lake Formation 权限模拟器

[打开在线模拟器](https://lakeformation.pathpass.ai/)

如需在本地使用，请在仓库根目录运行 `mise exec -- node scripts/smoke.mjs --serve`，然后在浏览器里打开命令打印的 URL。

在浏览器里根据 AWS Data Catalog、LF-Tags 和授权快照，查看某个主体对库、表、列和行的权限、可转授范围、可见元数据和操作执行结论。结论附有规则编号、输入记录和依据。

1. 用预载的合成示例运行 Athena 单表查询，查看 `orders.total` 如何只允许读取 US 行。
2. 换成自己的数据前可点「导出快照」保存当前输入，再用「导入 JSON」或「编辑完整 JSON」载入快照。
3. 选择查询主体、区域和操作，按需填写目标与上下文，再点「运行模拟」。展开操作步骤可查看决定性证据和不确定原因，也可用「导出结果」保存 JSON。

页面加载后可离线计算，快照和结果留在页面内存。界面支持简体中文、英文和日文，首次按浏览器语言偏好选择，未匹配时使用英文。只有手动选择的语言会存到本地。AWS 文档引用保留英文原文。

规则以 AWS 文档为依据，尚未在真实 AWS 环境实测。AWS 文档互相冲突时，相应结论显示「不确定」。

格式参考与 JSON 示例见 [快照](docs/snapshot.md)、[操作请求与证据](docs/operations.md)和[结果导出](docs/result-export.md)。
