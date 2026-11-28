# 编码约定

- 计算模块保持零运行时依赖、无构建步骤、纯函数：`site/` 下除 `messages-*.mjs` 外的 ES modules（`simulator`、`grants`、`rows`、`operations`、`iam`、`snapshot` 等）和计算线程 `browser-worker.mjs`。它们通过消息键和参数返回诊断与证据，可直接用 Node 运行和测试。
- 界面在 `src/`，用 React + Mantine，由 Vite 构建到 `dist/`。界面只组装输入、通过 `site/browser-work.mjs` 调用计算线程、呈现输出，不自行推算权限结论。依赖固定版本并提交 `package-lock.json`。
- 文案放在消息表 `site/messages-*.mjs`（界面文案在 `messages-app.mjs`），修改消息键时保持三语键集一致。用词：身份（不用“主体”）、场景（不用“快照”）。
- 页面 CSP 固定在 `scripts/csp.mjs`，由构建写入 `dist/index.html`，不得放宽。冒烟测试另行写死同一条策略作为期望值，改动策略时两处必须一起改。Mantine 的主题变量和断点类在构建时生成静态 CSS（`scripts/mantine-static-css.mjs`），`MantineProvider` 关闭运行时 `<style>` 注入；抽屉和弹窗用 `lockScroll={false}` 加 `useScrollLock`，不要用会注入 `<style>` 的写法（例如响应式 style props）。
- 测试只使用合成数据。测试需要写文件时使用独立临时目录，需要 HTTP 服务时只使用测试自己启动的回环服务。

## 开发命令

`mise.toml` 固定 Node 24.16.0。在仓库根目录运行以下命令。

```sh
mise exec -- npm ci
mise exec -- node --test
mise exec -- npm run build
mise exec -- node scripts/smoke.mjs
mise exec -- node scripts/browser-check.mjs
mise exec -- node scripts/smoke.mjs --serve
mise exec -- npm run dev
```

`node --test` 覆盖计算模块和界面层的纯逻辑（`src/model/`）。`npm run build` 生成 `dist/`。冒烟测试启动独立回环服务，在 GitHub Pages 项目子路径下用 HTTP 检查 `dist/` 的直访、刷新、CSP meta 标签、相对资源和计算线程文件；它不运行页面。浏览器检查在同样的回环服务上用无头 Chrome（临时配置，只能访问回环地址；`CHROME_PATH` 可指定 Chrome）以 360 px 宽度从 React 入口操作页面、使用真实计算线程，检查已修复的交互，并要求 CSP 违规、未捕获异常和控制台错误都为 0。冒烟测试加 `--serve` 时只打印本地 URL，用于手动查看构建结果。`npm run dev` 启动 Vite 开发服务器，开发页面不带 CSP。

## 改动与发布

在分支上改动，通过 PR 合并。`main` 受 ruleset 保护。GitHub Actions 在 PR 上安装依赖、运行测试、构建并跑冒烟检查和浏览器检查。合并后的 `main` 上，同一个 job 把通过这些检查的 `dist/` 直接上传为 Pages 产物（不重新构建），由使用 GitHub Actions 作为发布源的 `github-pages` 环境部署。Action 固定到完整提交 SHA。
