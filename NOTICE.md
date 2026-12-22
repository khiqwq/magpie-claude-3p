# 许可范围与第三方说明

[简体中文首页](README.md) · [English](README.en.md) · [MIT 原文](LICENSE)

## MIT 授权涵盖什么？

本仓库中由项目作者和贡献者有权授权的插件源码、脚本、测试和文档采用 **MIT** 许可证。允许使用、修改、商用和再分发这些内容。分发该软件的副本或实质性部分时，须保留版权声明和许可声明。完整条款与免责声明以 [LICENSE](LICENSE) 为准。

## 哪些内容不在这份授权内？

- **Claude Desktop 和 Claude Code**：本项目不提供应用安装包、账号或服务权限。工具读取用户已有安装，在本机生成独立副本。原版程序、代码片段、商标、图标、语言资源及其他第三方材料的权利仍归各自权利人。MIT 不授予重新分发这些材料或生成的客户端的权利。
- **Magpie 与模型服务**：项目只使用插件接口和用户配置的网关，不代表 Magpie、Anthropic 或任何模型提供商。使用相关产品和服务时，仍应遵守各自的条款、组织政策和授权范围。
- **用户数据**：本机配置、个人补译、模型目录、会话、凭据和备份不属于源码发行包。不要将这些文件作为示例、诊断附件或贡献提交。

## 构建工具与依赖

构建时按 [依赖锁文件](edition-deps.lock.json) 获取以下包。它们不是由本项目重新授权的。表中标识取自当前锁文件，具体以各版本附带的许可和版权声明为准。

| 组件 | 用途 | 许可证 |
| --- | --- | --- |
| [opencc-js](https://github.com/nk2028/opencc-js) | 简繁体转换 | MIT AND Apache-2.0 |
| [pngjs](https://www.npmjs.com/package/pngjs) | 本地 PNG 图标处理 | MIT |
| [resedit](https://www.npmjs.com/package/resedit) | Windows 程序资源读写 | MIT |
| [pe-library](https://www.npmjs.com/package/pe-library) | PE 文件处理，resedit 的依赖 | MIT |
| [@electron/fuses](https://www.npmjs.com/package/@electron/fuses) | 核对 Electron 安全选项 | MIT |

Windows 构建还会单独获取并验证 [Electron 发行包](https://github.com/electron/electron/releases)。Electron 及其随附组件适用各自的许可和第三方声明。开发测试可选用 [Playwright](https://playwright.dev/python/)，安装插件无需安装浏览器测试工具。

## English summary

The [MIT License](LICENSE) covers the original plugin code and documentation that the authors and contributors are entitled to license. It does **not** grant rights to redistribute Claude Desktop, Claude Code, third-party assets, trademarks, or the locally generated app. Third-party components remain under their respective licenses. This project is independent of Anthropic and Magpie and provides no accounts, models, subscriptions or service entitlements.
