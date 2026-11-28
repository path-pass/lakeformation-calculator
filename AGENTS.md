# 编码约定

- 保持运行时零依赖、无构建步骤。HTML、CSS 和 ES modules 放在 `site/`。
- 计算模块使用纯函数，通过消息键和参数返回诊断与证据。界面文案放在消息表，修改消息键时保持三语键集一致。
- 测试只使用合成数据。测试需要写文件时使用独立临时目录，需要 HTTP 服务时只使用测试自己启动的回环服务。

## 开发命令

`mise.toml` 固定 Node 24.16.0。在仓库根目录运行以下命令。

```sh
mise exec -- node scripts/smoke.mjs --serve
mise exec -- node --test
mise exec -- node scripts/smoke.mjs
```

第一条命令打印本地站点 URL。冒烟测试启动独立回环服务，检查 GitHub Pages 项目子路径的直访、刷新和资源加载。

## 改动与发布

在分支上改动，通过 PR 合并。`main` 受 ruleset 保护。GitHub Actions 在 PR 上运行测试和冒烟检查。合并后的 `main` 通过检查后，Actions 上传 `site/`，由使用 GitHub Actions 作为发布源的 `github-pages` 环境部署。
