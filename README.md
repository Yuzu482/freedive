<p align="center"><img src="artwork/freedive.png" width="460" alt="Freedive"></p>
<h1 align="center">Freedive · Standalone</h1>
<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/desktop-gui.md#zh">图形应用</a> · <a href="packages/core/README.md">SDK</a> · <a href="https://github.com/Yuzu482/freedive/tree/main">NEXT 插件</a></p>

这是 Freedive 的独立桌面应用与 Agent SDK。选中一个窗口，输入中英文指令，逐步确认操作。每次写入后，Freedive 会重新读取控件状态，核对结果。

**当前仅提供源码预览。** 无需安装 DSH NEXT 或登录模型服务。插件版继续在 [`main`](https://github.com/Yuzu482/freedive/tree/main) 维护。

<p align="center"><img src="docs/standalone-approval.png" width="570" alt="macOS 离线练习中，Freedive 正在请求单次勾选网格的许可"><br><sub>macOS 原生面板离屏渲染，使用模拟文档。</sub></p>

## 构建和启动

准备 Git 和 Node.js 24.24.0。构建时只需从 npm 安装已锁定的 TypeScript 编译器。

```sh
git clone --single-branch --branch standalone https://github.com/Yuzu482/freedive.git freedive-standalone
cd freedive-standalone
npm ci --ignore-scripts
npm run build:gui
```

| 平台 | 额外要求 | 双击启动 | 全局快捷键 |
| --- | --- | --- | --- |
| macOS · Apple Silicon | macOS 13.5 起，Swift 6 和 macOS SDK | `.build/freedive-gui/Freedive.app` | ⌥ 空格 |
| Windows · x64，实验性 | .NET Framework 4.8、WPF 和 UI Automation | `.build/freedive-gui/Freedive/Freedive.exe` | Ctrl + Alt + Shift + F |

默认构建会引用本机 Node 的绝对路径。需要内置运行时，可用 `npm run build:gui -- ./desktop-app --bundle-node`。每次构建选择新目录。Mac 应用为本地签名，未经 Apple 公证。Windows 原生编译和交互仍待验证。

## 先做一次离线练习

进入练习后填入示例，尝试批准第一步、拒绝第二步，再提交相同的任务。

> 先勾选网格和标尺，然后在标题中输入“海风”，再点击预览

练习只使用内存里的模拟控件。真实操作需要先选择应用，确认读取窗口标题，再授权一个窗口。当前支持复选框、空白普通文本框和有独立结果标志的按钮。一条任务最多九步，目标控件须在首次观察时存在。按 Esc 收起面板并撤销授权。已经派发的动作仍可能生效，结果不明时请先检查窗口。

默认在本地解析指令。也可以分别设置执行和复核模型，支持 Ollama、DeepSeek、OpenAI、Anthropic 及兼容接口。启用服务后，真实任务的动作摘要、候选名称和核验历史会发送到所选服务，可能产生费用。密钥仅保存在本次进程中。

## 开发和反馈

- `npm test` 运行内核、图形协议和独立 SDK 的离线测试。
- `npm run build:sdk` 后运行 `npm run desktop -- --practice` 可以从终端练习。
- `npm run pack:sdk` 生成本地 SDK 包，供[其他 Agent](examples/sdk-agent/README.md#zh) 调用。
- [图形应用](docs/desktop-gui.md#zh) · [指令与审批](docs/desktop-host.md#zh) · [原生驱动](docs/desktop-driver.md#zh) · [贡献指南](CONTRIBUTING.md) · [MIT](LICENSE)

欢迎[提交试用反馈](https://github.com/Yuzu482/freedive/issues/new)，尤其是 Windows 构建和控件识别问题。请注明分支、提交号、系统和复现步骤，隐去私人内容。接受 AI 辅助贡献，请披露使用的工具和辅助范围。
