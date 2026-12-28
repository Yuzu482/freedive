<p align="center"><img src="artwork/freedive.png" width="460" alt="Freedive"></p>
<h1 align="center">Freedive · Standalone</h1>
<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/desktop-gui.md#zh">图形应用</a> · <a href="packages/core/README.md">SDK</a> · <a href="https://github.com/Yuzu482/freedive/tree/main">NEXT 插件</a></p>

这是 Freedive 的独立桌面应用与 Agent SDK。选中一个窗口，输入中英文指令，逐步确认操作。每次写入后，Freedive 会重新读取控件状态，核对结果。

**当前仅提供源码预览。** 无需安装 DSH NEXT 或登录模型服务。插件版继续在 [`main`](https://github.com/Yuzu482/freedive/tree/main) 维护。

<p align="center"><img src="docs/standalone-approval.png" width="570" alt="macOS 离线练习中，Freedive 正在请求单次勾选网格的许可"><br><sub>macOS 原生面板离屏渲染，使用模拟文档。</sub></p>

**跨窗口接续**　在图形面板的离线练习中输入 `跨窗：勾选网格 → 勾选标尺`。第一段核验后再次进入练习，核对并提交预填的第二段。真实应用也需要逐窗授权。[操作说明](docs/desktop-gui.md#workflow-zh) · [终端与 SDK](docs/desktop-host.md#workflow-zh)

**可选的顺序建议**　在离线练习里输入 `:memory on`。两次明确示范并核验后，Freedive 可先提议你常用的复选框。每一步仍需批准，也可以点「拒绝并纠正」。[练习与清除方法](docs/desktop-gui.md#order-zh)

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

也可以在新练习里说「我想显示网格和标尺，再把标题设为“海风”」。完成后再输入 `Turn on the grid and rulers, then set the title to "海风"`。只要三项都保持原样，就只需确认结束。遇到多个匹配项时，按[控件全名](docs/desktop-host.md#p7-zh)重新提交。

在新练习中试试 **「目标：注释已勾选；在说明中输入“海风”」**。两个目标共用「高级」，Freedive 只会提议展开一次。批准展开和勾选，拒绝填字，再提交相同目标。界面保持不变时，只需审批填字和确认结束。

知道具体路径时，可以直接输入「点击高级，然后勾选注释，然后在说明中输入“海风”」。[目标模式](docs/desktop-host.md#goals-zh)还能复用本次窗口授权内已核验的展开示范。普通指令不会自行增加点击。

想知道它如何[判断哪个选项会让输入框可用](docs/desktop-host.md#unlock-zh)？在练习里分别勾选再取消「标尺」一次、「自定义」两次。前者没有影响「边距」，后者两次都让它变为可用。单独要求填写「边距」时，Freedive 会解释观察结果，仍由你决定是否勾选。

审批卡会显示提案时的证据强度。Freedive 在每份应用授权内分别学习。稳定的控件关系能保留更久，遇到反例时会撤回建议，缩短新记录的半衰期。没有可见征兆的改版仍可能让它排错顺序。

练习只使用内存里的模拟控件。真实操作需要先选择应用，确认读取窗口标题，再授权一个窗口。每条任务最多九步，支持复选框、空白文本框和有独立结果标志的按钮。macOS 还支持[多行输入、单选、标签页、部分下拉框及核验指定文本出现](docs/desktop-host.md#p2-zh)。也可明确指定[菜单路径或插入文本并核验筛选](docs/desktop-host.md#p3-zh)。[后续控件的识别条件](docs/desktop-host.md#zh)适用于同一窗口。按 Esc 收起面板并撤销授权。已经派发的动作仍可能生效，结果不明时请先检查窗口。

默认在本地解析指令。也可以分别设置执行和复核模型，支持 Ollama、DeepSeek、OpenAI、Anthropic 及兼容接口。启用服务后，真实任务的动作摘要、候选名称和核验历史会发送到所选服务，可能产生费用。密钥仅保存在本次进程中。

可在[模型设置](docs/desktop-gui.md#zh)中开启「后续规划 → 并行（实验）」。它在当前操作获准后，同时请求下一步建议。每一步仍需重新定位、审批和回读。默认关闭，开启后会增加模型请求。

## 开发和反馈

[共享内核与两端能力清单](docs/interaction-baseline.md) · 用 `npm run core:check` 核对当前源码基线。

- `npm test` 运行内核、图形协议和独立 SDK 的离线测试。
- `npm run build:sdk` 后运行 `npm run desktop -- --practice` 可以从终端练习。
- `npm run pack:sdk` 生成本地 SDK 包，供[其他 Agent](examples/sdk-agent/README.md#zh) 调用。
- [图形应用](docs/desktop-gui.md#zh) · [指令与审批](docs/desktop-host.md#zh) · [原生驱动](docs/desktop-driver.md#zh) · [贡献指南](CONTRIBUTING.md) · [MIT](LICENSE)

欢迎[提交试用反馈](https://github.com/Yuzu482/freedive/issues/new)，尤其是 Windows 构建和控件识别问题。请注明分支、提交号、系统和复现步骤，隐去私人内容。接受 AI 辅助贡献，请披露使用的工具和辅助范围。
