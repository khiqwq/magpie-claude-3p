# 参与开发

[返回首页](README.md) · [使用指南](docs/guide.md) · [更新记录](CHANGELOG.md) · [许可范围](NOTICE.md)

欢迎提交可复现的问题和小范围改动。请从干净的 Git 工作树开始开发，**不要把日常使用的插件目录整个加入 Git**。本地构建会在源码目录旁生成客户端、图标和状态文件。

## 报告问题

先查阅[故障排查](docs/troubleshooting.md)。提交 [Issue](https://github.com/khiqwq/magpie-claude-3p/issues) 时，可复制下列模板：

```text
系统与架构：
Magpie / 插件 / 官方 Claude Desktop 版本：
安装来源：GitHub 当前版 / 固定版本源码包 / 本地开发目录
复现步骤：
预期与实际结果：
失败阶段或脱敏提示：
```

请使用模拟名称、路径和数据。不要粘贴密钥、请求头、设备标识、账号信息、网关配置、会话正文、原始日志或完整截图。涉及隐私或安全问题时，不要把敏感细节放进公开 Issue；先与维护者确认私下报告方式。

## 从哪里开始

| 目录或文件 | 负责内容 |
| --- | --- |
| [index.mjs](index.mjs)、[claude-3p.agent.js](claude-3p.agent.js) | 插件服务、只读状态工具、独立 Agent 的模型目录与设置 |
| [ui/](ui/) 与 [lib/service.mjs](lib/service.mjs) | 管理页、本机回环接口与页面请求校验 |
| [build.mjs](build.mjs)、[build-edition.mjs](build-edition.mjs)、[lib/mac.mjs](lib/mac.mjs) | 构建入口、Windows 和 macOS 适配 |
| [lib/context-window.mjs](lib/context-window.mjs)、[lib/stats-card.mjs](lib/stats-card.mjs) | 引擎窗口确认、欢迎页用量和日期逻辑 |
| [lib/translation.mjs](lib/translation.mjs)、[lib/zh-CN.json](lib/zh-CN.json) | 译文选择、任务控制、随包基础词条 |
| [test/](https://github.com/khiqwq/magpie-claude-3p/tree/main/test) | 单元、模拟、可选的原生资源与离线浏览器测试 |

## 测试

需要 Node.js 24+ 和 npm。在源码根目录执行：

```sh
npm test
```

默认测试不需要安装一个现成的 3P 副本。无匹配平台、客户端或固定测试资源时，部分集成测试会跳过。请在提交说明里区分 **通过、跳过、未实机验证**。不要为了让测试通过而取消摘要、权限、来源或版本校验。

| 可选检查 | 条件与入口 |
| --- | --- |
| Windows 原生主进程 | `MP_TEST_APP_ASAR` 指向同源构建的 `app.asar`。只有识别出相应的原版测试资源时才运行。 |
| 统计聚合 | `MP_TEST_ION_ASAR` 指向测试支持的 `ion-dist.asar`。执行原生片段前会核对固定摘要。 |
| Code 引擎 | 设置 `MP_TEST_CODE_EXE` 后单独运行 `node --test test/context-engine.mjs`。加上 `MP_TEST_DESKTOP=1` 会联测固定 Desktop 片段。仅使用隔离测试数据。 |
| 浏览器 | Python、Playwright 及可用的 Edge 或 Chromium。`test/menu_browser.py` 使用原版 `MP_TEST_ION_ASAR`；`test/welcome_browser.py` 接收已构建的 `ion-dist.asar` 作为第一个参数。不要用真实账号或会话做样例。 |

涉及实际客户端构建时，在独立的可写目录中按[构建说明](docs/guide.md#构建环境)操作。`npm run build` 会在校验完成后切换**该目录**的本地启动入口，不等同于普通测试。不要自动开启付费补译、麦克风或用户会话同步。

## 提交与发布检查

1. 一个改动解决一个问题。说明受影响的平台和原版版本，并添加失败路径测试。界面变化可附仅用模拟数据制作的示意图。
2. 保持不同电脑可用：路径从系统注册信息、用户目录或插件相对路径解析。不要写入个人模型别名、固定网关端口、测试机盘符或本地下载路径。版本兼容判断与完整性校验不是机器配置，不要删除。
3. 新增随包文件时，检查 [package.json](package.json) 的 `files` 和[源码发布白名单](https://github.com/khiqwq/magpie-claude-3p/blob/main/scripts/source-release.mjs)。在源码根目录运行 `npm run release:source`。如需指定输出位置，在命令末尾加 `--` 和一个已存在的绝对目录；脚本会在其中新建目录。
4. 在生成的目录里检查 `SOURCE.sha256` 和 `ui/local-icons.js`。两个图标值必须为空。逐项复核差异后再更新仓库中的清单；不要在日常使用目录里直接运行打包或递归提交。
5. 通过独立分支提交 Pull Request。请确认你有权提交这些内容，并同意项目自有部分按 [MIT](LICENSE) 发布。不要提交官方二进制文件、完整第三方资源、个人翻译缓存或生成的客户端。
