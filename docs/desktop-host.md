# Freedive · 独立桌面宿主

[中文](#zh) · [English](#en) · [SDK](../packages/core/README.md#standalone-desktop-host) · [Driver](desktop-driver.md)

<a id="zh"></a>

## 先试一句话

独立宿主提供[原生图形应用](desktop-gui.md#zh)、终端入口和 Node.js 接口。默认在本地解析明确的中英文命令，也可以让执行模型与复核模型共同选择下一步。无需安装 DSH NEXT。下文介绍终端和编程接口。

在已有 TypeScript 6.0.3 的源码根目录运行以下命令。只开发 SDK 时，可以先单独为 `packages/core` 安装编译器。

```sh
npm run build:sdk
npm run desktop -- --demo
npm run desktop -- --practice
```

`--demo` 自动演示四次模拟写入。`--practice` 在内存里创建练习窗口，逐步询问是否允许。两种模式均不读取真实桌面、不调用模型服务、不写审计文件。练习时选择窗口 1，再输入屏幕上本次显示的四位数字。试试这条指令。

> 先勾选网格和标尺，然后在标题中输入“海风”，再点击预览

在第二步按回车拒绝，再输入 `:view`，可以看到第一步已经生效，第二步没有执行。练习模式每次启动都会重置。

## 连接实际窗口

需要 [Swift 或 .NET Framework 编译环境及相应的桌面权限](desktop-driver.md#zh)。只传你信任的驱动绝对路径和目标进程号。请将示例的 1234 替换为你选定的 PID，先用可丢弃的测试文档。

```sh
npm run build:driver
npm run desktop -- --pid 1234 --driver "$PWD/.build/freedive-driver/FreediveDriver"
```

Windows x64 使用 PowerShell，原生 UIA 仍待 Windows 实机验收。

```powershell
npm run build:driver
npm run desktop -- --pid 1234 --driver "$PWD\.build\freedive-driver\FreediveDriver.exe"
```

在已安装 SDK 的外部项目，使用 `node node_modules/@freedive/core/native/build.mjs` 编译，用 `node node_modules/@freedive/core/bin/freedive-desktop.mjs` 替换上述 `npm run desktop --`。也可在 npm 脚本中直接执行 `freedive-desktop`。

1. 先确认允许列出该 PID 的窗口标题，再选择一个窗口并确认可读取其控件。终端遇到同名窗口会停止。
2. 用 `:view` 核对名称和状态。文本框只显示是否为空。驱动读取的普通字段值经过本地管道，留在可信进程内。
3. 直接输入指令。每次写入都会显示窗口、实际动作及参数，输入本次的四位数字才允许。敏感字段、受限制的操作、多个候选解释或缺少结果标志会阻止执行。请核对具体后果，名称过滤无法判断所有业务风险。
4. 回车拒绝当前提问。`:quit` 在空闲时退出。Ctrl+C 撤回本会话授权并关闭。在途写入仍可能生效。若已派发次数多于已核验次数，先手动核实，宿主不会自动补做。
5. 真实会话将事件按行写入 `~/.freedive/audit/*.jsonl`，同步落盘失败时停止。记录包含事件、匿名运行及审批编号、时序和计数，省略原始任务、输入内容、标题和控件名。终端显示仍可能保存在滚动记录里。

## 指令边界

| 目标 | 可用示例 | 宿主行为 |
| --- | --- | --- |
| 多选 | 请把网格和标尺都勾上 | 按完整名称和类型匹配，不会选中“网格颜色” |
| 取消 | Uncheck Grid | 已经取消时跳过写入 |
| 填写 | 在标题中输入“海风” | 仅填空白普通文本框，保留引号内原文 |
| 按钮 | 点击预览并核验预览状态已勾选 | 按另一个复选框的独立回读判断是否生效 |
| 连续操作 | Click Outline, then check Reviewed, then type "Blue" into Caption | 前一组达到目标后才开放后一组 |

未明确按钮结果时，宿主只接受同名加 ` active`、` enabled`、` 已启用` 或前缀 `已启用` 的唯一复选框。找不到时请明确给出结果控件。按钮核验只表明窗口状态达到预期，无法证明外部业务已经成功。

一条任务最多九步，每组最多三个并列复选框。所有目标和证据控件都需在初次观察时存在。后续分组的控件可暂时禁用。每轮重新解析当前窗口，保留原生身份与已核验进度。重排可以继续，目标替换、弹层、已验证状态回退或新歧义会停止。当前范围是单进程单窗口，尚未覆盖任意开放式目标、跨应用导航、菜单、快捷键和自绘画布。

## 可选的执行模型与复核模型

启动时可追加 `--model ollama:模型名` 或 `--model ollama:模型名 --reviewer deepseek:模型名`。也支持 `openai`、`anthropic` 和 `compatible`。模型名由使用者指定。只使用本地选择时省略两个参数。

| 配置 | 执行端 | 复核端 |
| --- | --- | --- |
| 提供商要求的密钥 | `FREEDIVE_MODEL_KEY` | `FREEDIVE_REVIEWER_KEY` |
| compatible 接口前缀 | `FREEDIVE_MODEL_BASE_URL` | `FREEDIVE_REVIEWER_BASE_URL` |

请从可信环境提供密钥，不要把密钥写进指令。模型只收到根据任务生成的公开动作描述、当前可选项和核验历史。请确认控件名适合发送。启用远端服务可能产生费用。两个模型都必须给出完整且一致的选择。模型无法新增控件、改写输入值或自行批准。

## 接入其他 Agent

调用 [`createDesktopHost`](../packages/core/README.md#standalone-desktop-host) 时传入已选择的会话、窗口、实时授权函数、逐次审批和同步审计。无需预设 `actions`。可用 `submit` 提交任务，`replace` 撤销旧意图并从新指令和最新观察重建任务，`stop` 停止，最后分别关闭宿主与会话。使用 `onIssue` 获取本地匹配失败原因。下层 `createDesktopKernel` 仍适用于开发者显式声明结果的工作流。

## 复测

- `npm run test:sdk` 会在独立目录打包、离线安装并运行[宿主用例](../examples/sdk-agent/host.test.mjs)，不需要桌面权限。
- `npm run test:host:ax` 仅用于已获辅助功能权限的 macOS。测试只读写本次创建的透明、不可激活 AppKit 子窗口。覆盖本地中文指令、模拟双引擎英文指令、对话框、拒绝、无效果点击、错误文本、控件替换、用户先行输入和插入弹层。普通窗口角色由测试程序明确声明。真实 AX 回执和应用状态独立核对。模型响应与审批决定均由测试提供。

<a id="en"></a>

## Standalone desktop host

For the clickable app, see the [native GUI guide](desktop-gui.md#en). The commands below use the terminal.

Build with `npm run build:sdk`. Run `npm run desktop -- --demo` for a scripted
four-action task or use `--practice` to try the terminal prompts on an in-memory
document. Both run offline with no real desktop access. The practice labels are
in Chinese. Try `Check 网格 and 标尺, then type "Sample" into 标题, then click 预览`.

For a real application, build the [native helper](desktop-driver.md#en) and pass
`--pid NUMBER --driver ABSOLUTE_PATH` in an interactive terminal. Consent to
listing titles, choose one window, authorize inspection, then review each
action and completion. Enter the displayed four digits to allow once. Return
declines a prompt. Use `:view` to inspect labels and states, `:quit` to exit,
or Ctrl+C to revoke the session. Verify uncertain writes before retrying.
A private session file under `~/.freedive/audit` contains event phases, random
correlation IDs, timestamps and counters. Keep terminal scrollback private.

The default local selector accepts explicit English and Chinese commands.
Name all targets in full. Each group can contain up to three checkboxes.
Use `then` to order groups. Text arguments must be quoted and the field must
be empty. For buttons, supply a separate result as in
`Click Preview and verify Applied is checked`. The host can also recognize a
unique checkbox labeled with the button name followed by ` active` or ` enabled`.
All targets must exist initially. The host rereads the supported controls
before dispatch, keeps verified progress, and stops on ambiguity, identity
changes, rollback or a modal panel.

Optional `--model provider:id` and `--reviewer provider:id` accept the
[SDK providers](../packages/core/README.md#streaming-providers). Supply keys in
`FREEDIVE_MODEL_KEY` and `FREEDIVE_REVIEWER_KEY` only as needed. For compatible
servers set the corresponding `FREEDIVE_MODEL_BASE_URL` or
`FREEDIVE_REVIEWER_BASE_URL`. The provider sees public effect labels, eligible
choices and verified history. Check that these are safe to send. Remote calls
can incur fees. Providers cannot supply new write arguments or approval.

Embed [createDesktopHost](../packages/core/README.md#standalone-desktop-host)
for a cancellable agent session. Run `npm run test:sdk` for offline tests or
`npm run test:host:ax` for an opt-in macOS test against an isolated,
nonactivating AppKit fixture with scripted decisions. Windows native testing is pending.
