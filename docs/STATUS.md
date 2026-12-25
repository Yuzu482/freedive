# Freedive · 项目进度与已知问题 / Project status

[简体中文](#zh) · [English](#en) · [Issues](https://github.com/Yuzu482/freedive/issues)

<a id="zh"></a>

## 当前进度

**仅限源码开发与测试，暂不提供 Release。** 可在 [NEXT 里安装 GitHub 源码](NEXT.md#zh)，也可从 [main 克隆并构建](../README.md#start)。已有干净工作树可在 main 执行 `git pull --ff-only`，按首页步骤重新构建。如果依赖锁文件有变化，先在项目目录执行 `npm ci --include=dev`。它会重建 node_modules。

| 范围 | 目前能做到什么 | 还缺哪些证据 |
| --- | --- | --- |
| NEXT 插件 | 已接入 Profile 启停、原生快捷键和配置热更新。macOS 隔离测试覆盖安装、停用、重新启用和卸载。 | 需要更多首次安装、工具链、权限和热键冲突反馈。 |
| macOS · Apple Silicon | 练习窗口、只读查询、逐步审批、按钮、复选框和空白输入框。操作后重新读取窗口。 | 需要不同应用和系统版本的人工操作反馈。 |
| 连续任务 | 模型可根据最新控件选择下一步。已试验窗口内菜单、弹窗返回、滚动、查找和跨应用传值。 | 两个应用的真实前台切换仍待验证。自绘界面可能没有可用的辅助功能控件。 |
| Windows · x64 | 已接入 WinForms 面板、UI Automation 状态转换及单窗口基础操作。 | Windows CI 已通过本地源码包在原版 NEXT 中的安装、自检与卸载，仍需交互式桌面验证。菜单、滚动、快捷键代按和跨应用传值尚未开放。 |
| 审批和停止 | 每次写入独立确认。窗口或控件校验失败时停止后续操作。 | 停止无法撤销已派发的动作。窗口变化也无法确认远端业务成功。 |

### 已知问题与验证范围

[固定布局复选框对照](live-ax-comparison.md)记录的是控件实际生效时间。下方 9 个样本采用其他任务和计时终点，二者不能直接比较。[视觉增量](visual-cadence.md)仍为[独立离线实验](../experiments/README.md#zh)，不参与正式插件的操作或审批。

- **首次操作仍有等待。** macOS 后台测试的 9 个正向样本中，从提交到首次调用写工具的中位数是 5.81 秒，整轮为 11.20 秒。审批由脚本应答。测试应用的前台切换由适配器模拟。
- **自主导航可能提前结束。** 调整提示后菜单和弹窗各成功一次。计入调试轮次合计完成 3/6，样本不足以推断日常成功率。焦点不符、审批拒绝或结果未达预期时，请先检查实际界面，避免重复操作。
- **安装兼容性有限。** 当前适配 DSH NEXT 2.0.29-next。[桌面 CI](https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml) 在 macOS ARM64 和 Windows x64 上从锁文件安装，检查类型、运行离线测试并构建原生组件。部分测试按平台跳过。真实桌面权限、审批与操作结果需另行验证。

### 恳请试用者反馈，欢迎加入开发

刚 clone 或 pull 了代码？哪怕只跑了自检，也请告诉我们在哪个系统、哪个应用上成功或卡住了。[提交试用反馈](https://github.com/Yuzu482/freedive/issues/new/choose) 时附上 `git rev-parse --short HEAD`、系统和 NEXT 版本、脱敏指令、预期与实际结果。请勿粘贴凭据、完整日志、私人窗口标题或原始会话。

| 想参与的方向 | 可以从这里开始 |
| --- | --- |
| Windows | 按 [Windows 指南](windows.md)完成首次构建，在练习窗口分别拒绝和批准一次勾选，记录回读是否一致。 |
| macOS | 在可撤销的练习任务中，审批前切换窗口或改动目标，记录旧操作是否停止。 |
| 测试和文档 | 从干净目录复现安装，指出第一条无法执行的命令，或为失败案例补一个离线测试。 |

可以先在 [Issues](https://github.com/Yuzu482/freedive/issues) 留言认领。提交 PR 时请说明改动解决的问题、验证方法和仍未覆盖的平台。Issue 是公开的，请先检查是否含有个人信息。

<a id="en"></a>

## Project status

**Source development and testing only. No releases are distributed.** [Install from GitHub in NEXT](NEXT.md#en) or [clone main and build locally](../README.en.md#start). To update a clean checkout on main, run `git pull --ff-only` and rebuild. If the lockfile changed, run `npm ci --include=dev` first. This replaces node_modules.

| Area | Implemented | Open questions |
| --- | --- | --- |
| NEXT plugin | The local profile manages the assistant and shortcut. Isolated macOS tests cover installation, toggles, live settings and removal. | Feedback on first use, compiler availability, permissions and shortcut conflicts is welcome. |
| Apple Silicon Mac | Practice window, read-only queries, per-action approvals, buttons, checkboxes, empty fields and readback. | More hands-on testing across apps and OS versions. |
| Multi-step tasks | The planner can use fresh controls. Experiments cover menus, dismissals, scrolling, Find and cross-app transfers. | Real foreground switching remains unverified. Custom canvases may expose no usable controls. |
| Windows x64 | WinForms panel, UI Automation mapping and basic single-window actions. | Windows CI built the native helper, installed the local source package in NEXT, ran startup checks and removed it. Interactive desktop testing is pending. Menu navigation, scrolling, key dispatch and transfers are disabled. |
| Approvals and cancellation | Each write requires approval. Failed identity checks halt subsequent actions. | Stopping cannot undo dispatched actions. A UI change cannot prove remote success. |

### Known issues and evidence

The [fixed-layout checkbox benchmark](live-ax-comparison.md) timed actual control changes. The nine cases below used different tasks and timing boundaries. The [visual replay](visual-cadence.md) remains an [offline experiment](../experiments/README.md) outside the plugin and approval flow.

- **Latency.** Across nine positive Mac background cases, median time to the first write-tool call was 5.81 seconds. Median end-to-end time was 11.20 seconds. Approvals were scripted and foreground switching was simulated.
- **Planning can stop early.** One menu and one dialog run passed after tuning. Including debugging attempts, 3 of 6 autonomous navigation runs completed. Check the app before retrying an unconfirmed action.
- **Compatibility.** The integration targets DSH NEXT 2.0.29-next. [Desktop CI](https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml) installs from the lockfile, checks types, runs offline tests and builds native components on macOS ARM64 and Windows x64. Some tests skip by platform. Live permissions, approvals and action results require separate checks.

### Please share feedback or contribute

Even a startup check helps. [Open an issue](https://github.com/Yuzu482/freedive/issues/new/choose) with your short commit ID (`git rev-parse --short HEAD`), OS, NEXT version, redacted steps, expected outcome and actual result. Leave out credentials, raw sessions, personal window titles and full logs.

We especially welcome help with the first Windows build and checkbox approval tests, Mac focus changes during approval, clean setup instructions, and offline regression tests. Comment on an [existing issue](https://github.com/Yuzu482/freedive/issues) to coordinate. In a PR, describe the problem, how you tested it and any untested platforms. Issues are public. Review your report for personal information before posting.
