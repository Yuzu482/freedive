# Freedive · Standalone desktop driver

[中文](#zh) · [English](#en) · [SDK example](../packages/core/README.md#standalone-desktop-preview)

<a id="zh"></a>

## 独立桌面驱动预览

直接输入任务可使用[独立宿主](desktop-host.md#zh)。本页介绍手动声明操作结果的底层接口。两种入口复用同一条审批、派发与核验流程。

使用 `@freedive/core/desktop` 的 Agent 可以直接访问一个授权窗口。macOS 使用 AX，Windows 采用 UI Automation。安装包只附带原生源码，安装和导入不会启动后台进程。DSH NEXT 插件继续走原来的工具、审批与回执链路。

### 从离线示例开始

在已准备好 TypeScript 6.0.3 的源码目录运行 `npm run test:sdk`。测试会在临时目录打包、离线安装并运行[双模型示例](../examples/sdk-agent/desktop.mjs)，无需桌面权限、NEXT 或 API 密钥。它能检查模型输出、审批、派发、回读和取消之间的关系。设备和两个模型的响应均由测试提供。

要使用系统控件，在目标机器上显式编译驱动。源码目录与已安装 SDK 的 Agent 目录任选一处。

| 所在目录 | 命令 |
| --- | --- |
| Freedive 源码根目录 | `npm run build:driver` |
| 已安装 SDK 的 Agent 项目 | `node node_modules/@freedive/core/native/build.mjs` |

默认输出为 `.build/freedive-driver/FreediveDriver`，Windows 多一个 `.exe` 后缀。构建需要 macOS Swift 编译器或 Windows x64 的 .NET Framework 编译器和 UI Automation 程序集。构建时会执行无界面自检并通过真实管道检查两条未绑定命令。macOS 下可运行 `.build/freedive-driver/FreediveDriver --check-access` 查看现有辅助功能授权，不弹窗。

### 一条指令如何完成

1. 宿主先确认允许读取目标进程的窗口标题，然后用进程号和可信驱动的绝对路径调用 `openDesktop`。只从该会话的 `session.windows` 选择窗口。同名窗口各有自己的临时编号，无法区分时应停止并请用户选择。
2. 调用 `session.inspect(window, authorize)` 可查看角色、名称、启用、勾选和空白状态。首次选择后会话锁定窗口。应用重启、窗口被替换或标题改变，旧身份失效。一个 SDK 实例对同一进程只开一个原生会话，跨进程、跨 Worker 互斥由宿主负责。
3. 宿主将一至九个必需的结果交给 `createDesktopKernel`。每轮按最新控件树生成候选。模型只从公开选项中选择顺序。若顺序属于安全条件，宿主应把依赖步骤拆成单独任务。
4. `authorize` 必须同步确认当前窗口仍有授权。用户通过 `approve` 对本次操作单独确认，`audit` 同步记录审计事件。操作详情包含窗口身份和实际输入值，仅在可信本地界面按纯文本呈现。审批后重新采集，原生驱动再核对窗口、控件身份、状态和一次性版本号。
5. 派发后立即读取新快照。如果原目标仍保持原状态，最多再等待 35 毫秒和 85 毫秒各读一次。独立核验成功才更新进度。模型提出完成后，所有结果都需满足，宿主确认并再读一次才能结束。

| 宿主声明 | 允许操作的条件 | 核验依据 |
| --- | --- | --- |
| `check` | 同角色、同名称的控件唯一，当前可用且状态相反 | 原复选框达到指定布尔值 |
| `fill` | 有明确名称、可写、非密码且当前为空的普通文本框 | 原控件的值与本地草稿完全一致 |
| `press` | 普通按钮和指定的结果复选框都唯一，结果尚未达到 | 同一个结果复选框变为期望状态 |

控件标签精确匹配。规范化后重名、弹层拦截、旧引用和不完整的读取都不能放行写入。面向宿主的检查结果省略原生引用和文本值，模型只接收目标、公开候选和已核验历史。请在提交前删除目标和标签中的隐私信息。驱动与可信宿主之间的本地管道仍会传输普通输入框的内容。

### 停止与恢复

`replace` 仅替换当前目标文字，仍在同一组已绑定结果内工作。修改输入值或允许的动作要先关闭内核再创建新内核。撤回任务授权可触发 `invalidated`。会话 `signal` 或 `session.close()` 会使整个会话失效，撤销在途读取，并等待已派发的写入返回或超时。每次管道请求默认上限为 5 秒。

已经发出的动作可能生效。遇到 `dispatched > verified` 应暂停并核对现场。未核验的写入会阻止此会话再次操作，直到人工确认后由宿主新建会话并重新授权。程序不会自动重放。原生 API 的最终检查与实际操作之间仍有时间差，结果只证明控件状态，不证明远端业务成功。

### 验收范围

`npm run test:sdk:ax` 是显式启动的 macOS 隔离测试，需要已有的辅助功能授权。脚本只运行自己创建的 AppKit 子进程，窗口透明、不可激活、忽略鼠标。测试应用显式设置普通窗口的 AX 子角色，另留一个对话框对照。模型和审批由脚本模拟。控件操作、回执、回读和应用状态回调均来自实际进程。

| 场景 | 应观察到的结果 |
| --- | --- |
| 普通窗口内按钮、复选框、填入中英文 | 三次应用回调，三份回执，三次核验 |
| 对话框或逐次审批被拒绝 | 零操作 |
| 按钮无效果或文本被应用改写 | 已收到回执，核验失败，停止 |
| 第二次审批期间控件同名替换、有人先填写或弹层出现 | 第一步保留，第二步不派发 |

Windows 版本已提供 UIA 源码和构建自检入口，仍需在 Windows 编译并做真实交互验收。当前版本没有全桌面发现、跨窗口连做、菜单和弹窗导航、坐标点击、快捷键或截图回退。

<a id="en"></a>

## Use the driver without NEXT

For a terminal or a goal-based API, start with the [desktop host](desktop-host.md#en).
This page documents the lower-level interface for explicitly bound effects.

The optional Node entry `@freedive/core/desktop` binds a single process and window.
The package ships Swift AX and C# UI Automation sources, with no installation hook.
The NEXT plugin continues to use its own driver and approval flow.

- Run `npm run test:sdk` with TypeScript 6.0.3 for an isolated package build and
  a [desktop simulation](../examples/sdk-agent/desktop.mjs). Both provider streams,
  the device and per-action decisions are scripted.
- On the target platform run `npm run build:driver` in the checkout or
  `node node_modules/@freedive/core/native/build.mjs` in an installed consumer.
  Use the Swift compiler on macOS or the x64 .NET Framework compiler with UIA on
  Windows. The binary in `.build/freedive-driver` runs a self-test and rejects
  unbound pipe commands. No user windows are required for these tests.
- Follow the [host example](../packages/core/README.md#standalone-desktop-preview).
  Authorize reading the PID's window titles before opening the connection. Keep the
  executable path and device transport trusted. Explicitly choose a session-local
  window token. Coordinate separate workers and processes in the host.
- Supply one to nine required final effects. Each step offers only eligible,
  uniquely named controls. Gate dependencies in the host when order matters.
  A `check` requires a known opposite value. A `fill` requires an empty writable
  non-password field. A `press` requires a separate checkbox as evidence.
- Review the exact local action and values, record a synchronous audit, reread
  the target, then dispatch once. The native helper checks its single-use revision
  and projected control state immediately before the write. Inspection hides text
  values and handles. The local channel still carries ordinary field values.
  Redact public labels and goals before model selection.
- Read back immediately. Only an unchanged target is eligible for two further
  reads after delays of 35 and 85 ms. Completion requires all effects to hold
  both before and after confirmation. The observation confirms UI state only.
- To change bound actions, close the current kernel before creating another.
  `replace` changes the goal within the same bindings. Revoking the session
  cancels pending reads and drains a sent write up to the request timeout
  (default 5 seconds). An unverified write blocks another attempt on that
  session. Investigate before opening a new one. Native calls cannot guarantee
  atomicity between the last check and dispatch.

On macOS with existing Accessibility permission, `npm run test:sdk:ax` uses
a transparent, nonactivating AppKit child. It declares the standard window
subrole for the positive cases and keeps a dialog as a negative control.
The test checks actual AX operations against callbacks and final app state.
It includes refusal, ineffective presses, altered text, replacement controls,
user edits and a new sheet. The test uses no real model or human approvals.
Windows compilation and live UIA validation remain pending. This preview does
not switch windows, navigate menus, send keys or use screen coordinates.
