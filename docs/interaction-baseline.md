# Freedive · 交互内核基线与能力清单 / Interaction kernel baseline

[查看基线文件 · Manifest](../core.lock.json) · [复测 · Replay](#replay) · [功能 · Capabilities](#inventory)

## 一份实现，两个宿主 / One implementation, two hosts

`standalone` 的 `src/core` 是权威源码。NEXT 安装程序从插件自己的 `src` 剥离 TypeScript，禁止代码目录使用符号链接。因此插件保留可独立构建的固定副本。独立应用从同一套源码编译 `@freedive/core`，运行时无需 DSH。两个宿主都使用同一个任务生命周期实现，各自持有授权和设备。

The standalone branch owns the portable TypeScript source. NEXT loads a pinned copy from its own bundle. A checkout can build without a sibling repository. SDK consumers need no DSH runtime. Start both checkouts at the same [core baseline](../core.lock.json) when comparing hosts.

| 共享机制 / Shared mechanism | 代码与边界 / Code and boundary |
| --- | --- |
| 提交、停止和改口 / Admission and cancellation | `serial.ts` 统一忙碌拒绝、任务创建、超时、同步撤权、等待已派发操作收尾和关闭。Both controllers share one lifecycle implementation. They never share authorization or a live queue. |
| 观察、提议、执行、核验 / Interaction loop | `loop.ts` 负责步骤预算、去重、过期与已核验历史。NEXT 的阶段流程与 SDK 的 `createKernel` 共用此循环。A retired proposal may be reconsidered once only if its adapter explicitly requests it before dispatch. An uncertain write cannot be retried by the loop. |
| 审批 / Review | `approval.ts` 将一次回答与当前计划及复查绑定。NEXT 的并行复核与 SDK 使用这一机制。NEXT 的普通工具审批、Agent 作用域和工具审计仍归原生宿主管理。The plugin retains native PTC permission and audit instead of adding a second approval. |
| 指令与模型 / Language and model | `command-language.ts` 提供单步指令语法和安全过滤。两端保留专用任务语法。`model.ts` 共享计划行解析。NEXT may consume an eligible prefix. The SDK waits for a complete one-step selection. |

`src/core/index.ts` 给出 SDK 公共接口。内部队列和命令语法通过相对路径或包内映射使用。独立版的 `replanned` 审计阶段以及派发前撤回只用于支持它们的适配器。调度层不会用提前建议、预测或收到回执替代独立核验。

The public API is defined by `src/core/index.ts`. Host-specific bindings stay private. Audit consumers should account for the optional `replanned` phase. An already satisfied goal can finish with zero writes.

<a id="replay"></a>

## 可复测的版本 / Reproducible checks

使用 Node.js 24.24.0 和锁定的 TypeScript 6.0.3。基线工具仅需 Node 内置模块。完整测试使用各自锁文件中的开发依赖。每次记录分支、提交号、未提交改动和基线 ID。相同的产品版本号不足以判断源码相同。

Use Node.js 24.24.0 with the locked TypeScript 6.0.3 for the full suites. The baseline check itself only needs Node. Record the commit, any local changes and the full core ID for each checkout.

```sh
# Either checkout
git rev-parse HEAD
git status --short
npm run core:check

# Optional, from NEXT with the standalone checkout alongside it
npm run core:check -- ../freedive-standalone

# NEXT plugin, with locked dependencies present
npm run typecheck
npm run build
node --test --test-concurrency=1 "tests/*.test.mjs"

# Standalone, from its own directory with locked dependencies present
npm test
```

`core.lock.json` 记录工具、Node 和 TypeScript 指定版本、全部内核源码、共享测试与测试夹具的摘要，换行统一为 LF。两端常规离线测试都会检查本地基线。对照另一份源码时，先验证两边各自的文件，再比较 ID。跨目录对照需要显式给路径。此 ID 不覆盖原生驱动、适配器、UI 或依赖树，仍要分别运行宿主回归。

The lock covers normalized core sources, contract tests, fixtures, checker and configured toolchain versions. A local check detects edits against its own lock. Passing a second checkout verifies both locks and their equality. Run host tests separately for integration and platform coverage.

### 故意更新内核 / Updating the snapshot

1. 在独立版审阅源码与测试变更，运行 `npm run core:freeze`，复核锁文件差异后运行 `npm test`。Review source and tests in standalone, refresh the lock and rerun that suite.
2. 在插件目录确认本地改动已保全，运行 `npm run core:sync -- ../freedive-standalone`。它先检查两端，不自动删除文件或覆盖有漂移的副本。再执行上面的跨目录校验和插件测试。Sync only into a verified plugin checkout. Inspect the resulting diff and rerun both checks.
3. 校验工具、锁格式或工具链升级，以及移除或改名的文件需要同时评审两端。异常中断后先核对差异，从已保全的副本恢复相关文件并重新校验。Review checker changes, removals and renames together in both branches. After an interruption inspect the diff against the saved snapshot before resuming.

<a id="inventory"></a>

## 功能与验证范围 / Capability inventory

下表按两条分支的源码和运行入口区分能力。独立版一栏特指 standalone 分支。路径相对于对应分支。**接入**表示已有宿主调用，**可选**需要配置或开发者提供数据，**实验**表示仅有独立模块或回放。两端可以共享判断逻辑，各自保留窗口授权、模型接入、操作派发和核验责任。

Paths are relative to each checkout. **Wired** means reachable from a host. **Optional** requires configuration or a caller. **Lab** describes a separate experiment. Host coverage and test evidence are tracked separately.

### 已接入的能力 / Host paths

| 范围 / Area | NEXT 插件 / NEXT plugin | 独立应用与 SDK / Standalone app and SDK |
| --- | --- | --- |
| 启动 / Startup | Profile 管理启停、配置和原生面板。Profile-managed helper and hotkey. `plugin/index.mjs`, `plugin/worker.mjs` → `src/standalone/launcher.ts` | CLI、GUI、第三方 Agent，无需 NEXT。Local CLI, GUI and agent API. `packages/core/bin/freedive-desktop.mjs`, `packages/core/gui/coordinator.mjs` |
| 观察与绑定 / Scope | 绑定前台窗口，复用 NEXT/CUA 预读与作用域。Foreground grant and NEXT preflight. `src/standalone/target.ts`, `src/standalone/windows.ts`, `src/host/executor-session.ts` | 选择进程与窗口，授权不可跨窗继承。One process and one granted window. `packages/core/desktop/session.ts`, `packages/core/desktop/index.ts` |
| 操作 / Actions | 只读、勾选、普通按钮、空白单行字段。Read-only questions, toggles, button presses and empty fields. `src/standalone/matching.ts`, `src/standalone/policy.ts` | 中英文明确指令、勾选、空白字段、带指标的按钮，macOS 可按需核验列表、表格和文本。Bounded commands with result checks and optional macOS region reads. `packages/core/desktop/task.ts`, `packages/core/desktop/protocol.ts` |
| 多步任务 / Tasks | macOS 有限菜单、弹窗、滚动、指定快捷键与显式跨应用传值，真实切换待验。Constrained macOS workflows with explicit destinations. `src/standalone/workflow.ts`, `src/host/window-navigation.ts` | 单窗展开、多个目标、核验后保留进度和有限改道。Single-window goals, verified progress and bounded replanning. `packages/core/desktop/goal.ts`, `packages/core/desktop/routes.ts` |
| 模型 / Models | 明确勾选可在后续规划期间先执行。按钮、空白输入、限定弹窗可提前询问，写入前等完整核对。Eligible checkboxes can run during planning. Pinned single actions require review. `src/standalone/policy.ts`, `src/host/stream-execution.ts` | 默认本地解析。`lookahead` 可选实验允许在规划一个后继时执行已获准的当前动作。下一步仍需回读、重新选择和审批。Local by default. One optional forecast can overlap execution. A configured reviewer must agree on each fresh choice. `src/core/kernel.ts`, `packages/core/desktop/index.ts` |
| 审批与核验 / Controls | Agent 作用域、PTC 许可、回执及宿主回读。Scoped NEXT tools and PTC approvals. `src/host/light-ptc.ts`, `src/standalone/audit.ts` | 每次审批绑定一个动作，派发前再核验，写入后独立回读。One-time decision, preflight, receipt and readback. `src/core/kernel.ts`, `packages/core/desktop/index.ts` |

插件中的 `src/standalone/` 指 NEXT 的专用进程。独立应用使用 `packages/core/`。停止与替换只能阻止后续动作。统计时应分开记录目标原已满足、实际派发、收到回执和独立核验。

The plugin's `src/standalone/` hosts NEXT. The independent app lives in `packages/core/`. Cancellation cannot undo a prior write. Count already-satisfied goals, dispatches, receipts and verified changes separately.

### 学习与视觉 / Learning and vision

| 能力 / Feature | 范围与边界 / Scope and limits | 代码 / Evidence |
| --- | --- | --- |
| 入口与依赖 / Routes and prerequisites | **独立版接入**。记住已示范路径。按授权内的独立对照调整已请求目标的顺序。Wired in standalone. May reorder requested edits within a grant. | Standalone `packages/core/desktop/{routes,unlocks,decay}.ts` |
| 操作结果 / Effect prediction | **独立版采样，SDK 查询**。GUI 和 CLI 持有记忆句柄。预测不能增加权限或核验自身。Standalone records effects. SDK callers may query advisory predictions. | Standalone `packages/core/desktop/learning.ts`, `src/core/behavior.ts` |
| 序列、偏好、反馈与情境 / Sequences, preferences, feedback and activity | **可选**。需要宿主提供类别、可信上下文与反馈。NEXT 默认没有注入情境观察器。Optional SDK inputs. The default NEXT host supplies no activity observer. | `src/core/{experience,sequence-memory,activity-patterns}.ts`. NEXT `src/standalone/{host,driver}.ts` |
| 窗口视觉提示 / Window change hints | **可选**。PTC 需明确视觉授权。通用 SDK 的帧流需调用者提供帧。Optional PTC visual grant or caller-supplied SDK frames. Visual evidence cannot issue action references. | NEXT `src/host/{light-ptc,ptc-visual}.ts`. SDK `src/core/visual-stream.ts` |
| 图块追踪与变化回放 / Visual replay | **实验**。采样、运动补偿和历史证据实验未进入默认操作链。Lab only. Replay accuracy does not measure action success. | NEXT `experiments/README.md`, `docs/visual-cadence.md` |

### 验收边界 / Evidence limits

- NEXT 的 macOS 固定布局 AX 对照使用脚本审批。Windows 插件安装、自检和卸载有 CI 记录。真实应用间前台切换和 Windows 人工交互仍待验证。见 NEXT 的 `docs/STATUS.md`、`docs/live-ax-comparison.md`、`docs/windows.md`。
- 独立版的模拟练习、无窗口 Godot、透明 AppKit 夹具应分别记录。P1.5 锁屏拒绝通过，解锁后的跨进程 AX 正向录入与筛选、原版 Godot 窗口、Windows UIA、人机审批及在线模型整链仍待验证。见独立版的 `docs/desktop-driver.md`、`docs/desktop-host.md`。
- NEXT has historical fixed-layout macOS AX runs with scripted approvals and Windows lifecycle checks. Interactive Windows operation and real foreground transitions remain open. Standalone practice, headless Godot and AppKit fixtures cover different layers. Unlocked cross-process AX result checks, live Godot, Windows UIA and live model sessions with human approval remain separate acceptance tasks.

### 本轮未扩展的边界 / Remaining boundaries

- 依赖排序默认可用，稳定性衰减仍可能在应用无征兆改版后提前错误的一步。选择 `adaptive:false` 可保留固定半衰期。Optional SDK flags let callers use fixed decay. A hidden behavior change can invalidate a previously useful order.
- 模型只选择当前边界允许的动作。当前独立应用未开放任意菜单、自由画布或跨应用长任务。Open-ended desktop planning, arbitrary canvas interaction and full cross-app autonomy remain unverified.
- 离线回放与模拟计时仅用于回归。真实操作时延要从用户提交计到应用侧可核实的状态改变，另计审批等待和整轮完成时间。Measure live action latency at the application change. Report approval wait and end-to-end latency separately.
