# Freedive · 独立图形应用

[简体中文](#zh) · [English](#en) · [终端与 SDK](desktop-host.md) · [原生驱动](desktop-driver.md)

<a id="zh"></a>

## 从桌面启动

独立应用使用本地交互内核。双击启动后不需要终端、DSH NEXT、模型账号或常驻服务。默认由本地规则匹配控件。图形宿主只允许当前选中的一个窗口，指令范围见[操作示例](desktop-host.md#指令边界)。

| 平台 | 本机构建条件 | 默认入口 | 唤起与收起 |
| --- | --- | --- | --- |
| macOS · Apple Silicon | macOS 13.5 起，Swift 6 和 macOS SDK | `.build/freedive-gui/Freedive.app` | ⌥ 空格，或菜单栏波浪图标 |
| Windows · x64，待实机验证 | .NET Framework 4.8、WPF、UI Automation | `.build/freedive-gui/Freedive/Freedive.exe` | Ctrl + Alt + Shift + F |

从源码构建时使用 Node.js 24.24.0 和 TypeScript 6.0.3。已有项目开发依赖时可跳过第一条命令。构建只在目标系统执行，无需安装 NEXT。

```sh
npm ci --ignore-scripts
npm run build:gui -- --bundle-node
```

已有独立 SDK 的项目可用 `node node_modules/@freedive/core/gui/build.mjs ./desktop-app --bundle-node`。如果直接解开了 SDK 压缩包，可在它的 `package` 目录中执行 `node gui/build.mjs ./desktop-app --bundle-node`。

- `--bundle-node` 会复制当前机器的独立 Node 运行时及许可证。需要相邻的原版 LICENSE 和不依赖外部 Node 共享库的发行版。省略该参数会记录本机 Node 绝对路径，移动或卸载该运行时后需要重新构建。
- 已有成品会被保留。再次构建可用 `npm run build:gui -- ./another-folder --bundle-node`。请整体移动应用包或 Windows 文件夹。
- macOS 使用本机临时签名，未经 Apple 公证。支持系统玻璃材质的版本会启用原生玻璃，早期系统使用系统模糊材质。透明度和动画受辅助功能设置影响。
- macOS 依次尝试 ⌥ 空格、⌃⌥ 空格、⌥⇧ 空格，显示当前实际注册结果。Windows 注册失败时可从任务栏恢复面板。退出会释放快捷键。

## 第一次练习

Mac 首次打开会进入离线练习，点「填入示例」。Windows 可从选择页进入练习。也可以手动输入以下指令。

> 先勾选网格和标尺，然后在标题中输入“海风”，再点击预览

点「开始」。每次确认只允许当前一步，最终还会询问能否结束任务。试试批准第一步、拒绝第二步，再提交同一指令。已满足的状态会跳过。重新进入练习可恢复空白模拟文档。练习不枚举真实窗口标题，不调用模型，也不写磁盘审计。

在重开的练习中输入 `必须点击「应用布局」并核验「网格」已勾选且「标尺」已勾选`。一次点击后两项都应改变。原样再试，宿主会说明条件已经满足并阻止重复点击。去掉“必须”再试，可以零写入确认完成。

再试试 `点击高级，然后勾选注释，然后在说明中输入“海风”`。「高级」的审批卡会提示有两个控件尚未出现。批准展开、拒绝勾选，再提交原指令。若展开状态和控件仍在，下一次会从「注释」开始。每次允许只对当前这一步有效。

重新进入练习，输入 **目标：注释已勾选**。审批卡会把「高级」标为推断的展开步骤，并显示用来核验它的独立标志。你可以拒绝这一步。批准后，只有看到注释控件稳定出现，才会收到勾选审批。再次提交同一目标时，如果注释仍已勾选，只需确认结束。支持的表达、路径学习和改道条件见[目标模式](desktop-host.md#goals-zh)。

在新的练习窗口输入 **目标：注释已勾选；在说明中输入“海风”**。第一次审批会显示有两个后续控件等待出现。展开只需一次，勾选和填字分别审批。试着拒绝填字，再提交相同目标。若注释仍已勾选，宿主只会提议填字。完成后再次提交，只需确认结束。

另开一次离线练习。先分别提交 `勾选标尺` 和 `取消勾选标尺`，观察「边距」保持禁用。再交替提交 `勾选自定义` 和 `取消勾选自定义`，各完成两次。试试 `目标：标尺已勾选；在边距中输入“12”；自定义已勾选`。审批卡会解释为何先请求勾选「自定义」。拒绝这一步会停止任务，释放窗口会清除[本次授权内学到的关联](desktop-host.md#unlock-zh)。

卡片上的百分比表示提出这一步时的证据强度。等待审批时数字保持不变，发送前会重新检查证据。若提示已过期，请核对界面并重新提交需要的目标。旧审批无法用于其他步骤。

<a id="order-zh"></a>

## 试用顺序建议

默认关闭。进入离线练习，在任务框提交 `:memory on`，按以下方式试用。

1. 输入 `先勾选标尺，然后勾选网格`，分别批准两步并确认结束。重新进入练习，在空白文档里完整重复一次。
2. 再次进入练习，提交 `目标：网格已勾选；标尺已勾选`。这次没有指定先后，首张审批卡应建议先勾选标尺。卡片显示示范次数和按时间衰减的证据强度。
3. 点「拒绝」只会停止本次任务。重新提交，点「拒绝并纠正」可撤回这条顺序建议。再提交同一目标，首项应恢复为网格。纠正不会自动教会相反的偏好。

仅在 2 至 6 个目标都是可见、可用、尚未满足的独立复选框，且界面与任务相符时，才可能调整第一项。明确顺序优先。旧偏好可能过时，每个操作仍需单独确认和回读。

| 在空闲时提交 | 作用 |
| --- | --- |
| `:memory off` | 关闭并清除当前范围的顺序经验 |
| `:forget` | 清除当前范围的顺序经验及本次窗口授权的路线、依赖与操作经验 |
| `:forget-all` | 清除本次启动以来所有范围的经验，保留开关设置 |

练习与真实窗口分开。真实应用只在同一进程的存活期内共享顺序经验，使用进程号和启动时间区分，缺少可靠时间时限于当前授权。一个进程可能承载多个文档或账号，需要分隔时请关闭此功能或通过 SDK 指定更细的范围。再次打开窗口仍须重新授权。退出 Freedive 清空内存，清除经验不会删除已有审计。命令单独提交，不能放进跨窗指令。

<a id="workflow-zh"></a>

## 跨窗口接续

在练习中提交 `跨窗：勾选网格 → 勾选标尺`。完成第一段的动作和结束审批，再选一次「进入练习」。第二个练习窗口的控件从初态开始，面板显示下一段草稿。点击开始后才会请求新审批。最后一张结果卡汇总已完成段数和已核验操作数。

真实任务也按此顺序操作。用 `→` 分隔 2 至 16 段，总长不超过 800 个 UTF-16 单元。引号中的箭头属于输入值。每段都要写出完整目标。每次接续由你在两分钟内选择应用，再授权一个可区分的窗口。返回原窗口也会重新读取控件。修改预填目标后提交会开始新任务。收起、取消或切换练习与真实模式会清除接续资格。

等待模型和审批时，宿主在已授权窗口中定期复查。弹层、控件替换或状态变化会使提议失效。普通系统焦点变化不会把权限转给新应用。只在本地保留待办指令与进度，前一窗口的控件、正文和审批不会传到下一窗口。已完成段表示当时核验成立，窗口关闭后的变化需要重新检查。

## 操作真实窗口

1. 选「切换应用」或进入应用选择页。选择应用后再确认读取该进程的窗口标题。系统没有授予辅助功能访问时，macOS 需要你自行在系统设置中为受信任的本地构建授权。应用不会擅自请求或更改权限。
2. 选择一个标题可区分的普通窗口并授权读取控件，包含普通输入框内容。避免选择含敏感信息的窗口。绑定时只读一次。macOS 上明确要求[筛选或核验区域](desktop-host.md#zh)时，还会在本地读取列表、表格和静态文本。每步都重新核对身份和结果。
3. 按界面实际名称输入指令。支持复选框、填空白文本框、带可读结果标志的按钮和最多九步的分组任务。宿主可以等待按钮展开后才出现的控件。按钮本身须有独立核验依据，具体条件见[指令边界](desktop-host.md#zh)。当前不支持开放式跨应用规划、代按任意按键或画布坐标操作。
4. 审批卡展示操作、参数、窗口和原始指令。核对后再允许。模型和用户都同意后，宿主仍要重新读取控件并在派发前写入审计。每次回执后再次回读，最后确认完成时再核对所有目标。审计和窗口回读无法证明远端业务结果。
5. 「停止」撤回当前任务。按 Esc、收起或切换应用会撤销窗口授权并清除本次窗口的入口经验。已经派发的动作仍可能生效。出现未核验状态时，请先手动检查窗口，再重新选择，宿主不会自动补做。

## 模型与数据

执行与复核分别配置。默认本地解析、不开启复核。可选 Ollama、DeepSeek、OpenAI、Anthropic 和 OpenAI 兼容接口。填写模型 ID 和服务要求的密钥。兼容服务填写 HTTPS 接口前缀，包含实际需要的路径，如 `https://example.com/v1`。本机回环地址可使用 HTTP。切换服务或修改兼容地址会清空相应密钥。设置仅在本次进程内保留，可以手动清除。

启用模型后，提交真实任务就可能产生费用。模型会收到任务的动作摘要、候选操作名称及核验历史，控件名本身也可能含有私人信息。原始指令、待填内容、窗口标题、其他字段值和原生引用均不作为独立字段发送。模型只在本地列出的选项中做选择。开启复核后两端必须一致，任何模型都不能代替用户审批。

在「模型设置」里先配置执行模型，再选择「后续规划」。离线练习始终跳过模型调用。

| 设置 | 首步获准并通过当前复核后 |
| --- | --- |
| 关闭（默认） | 按原流程执行。没有后续规划请求 |
| 串行对照 | 先等一条后续建议，再复查并执行当前操作 |
| 并行（实验） | 等待建议时即可复查并执行当前操作 |

若窗口里有两个可用的同名目标会停止。若「行号」和「自动换行」各有一个可读复选框，可试 `打开行号和自动换行`。两种实验设置每次最多向执行服务多请求一条建议，可能增加费用。建议只用于已经明确、能在当前窗口识别的目标。菜单、未出现的目标和推断的导航沿用原流程。

第一步回读通过后，宿主会重新读取控件，再选第二步。复核模型独立判断，下一步需要单独批准。建议超时（默认 5 秒）、被截断或目标变化时，重新按当前状态选择。停止或撤权会取消未执行的工作。投递结果不明时请先检查应用。

原生面板通过私有标准流连接随包宿主。真实会话在用户目录 `.freedive/audit/` 同步写入匿名事件、随机编号、时序和计数。不会记录原始任务、标题、输入值、模型密钥或控件名称。请勿公开私人截图、密钥、用户目录或完整日志。

## 离线与原生验收

| 方式 | 能验证的范围 |
| --- | --- |
| `npm run test:gui` | 图形协议、撤销、过期审批、授权切换、模拟服务流、失败回退和脱敏 |
| `npm run test:sdk` | 隔离打包、无安装脚本、外部 Agent 及禁用子进程的练习自检 |
| `npm run build:gui` | 目标平台原生编译、签名或图标、子进程通信、练习拒绝后零派发 |
| `npm run test:gui:ax` | 仅 macOS，要求已有辅助功能权限。用测试程序代替面板发送指令及审批，真实驱动只访问本次生成的不可激活透明测试窗口，核对应用侧变化、读回结果与审计 |
| `npm run test:p6:ax` | 仅 macOS，沿用上述隔离条件。分别经 SDK 和图形宿主运行默认、串行和并行三组。脚本控制建议流与审批，只验证顺序和行为，不能据此推算在线提速 |

可在 macOS 对应用包内的 `Contents/MacOS/Freedive` 传入 `--render-preview 输出目录`，用固定数据离屏渲染选择、练习、模型及审批面板。构建自检不注册真实快捷键。Windows 原生构建、人工快捷键交互、在线模型及各类日常应用仍需单独验收。

<a id="en"></a>

## Standalone graphical app

<a id="order-en"></a>

### Try order suggestions

Enter `:memory on` in practice. Approve `Check 标尺 then check 网格` and confirm completion. Reopen practice and repeat on a fresh document. Reopen a third time and ask for `Goals: Check 网格; Check 标尺`. The first approval should offer 标尺. The ordinary reject button stops the task. The separate **拒绝并纠正** button rejects and retracts the suggestion. Resubmit to see the listed order again.

This opt-in affects only the first choice among 2–6 ready, unmet checkboxes. It never changes an explicit sequence. Practice has its own scope. Real windows share suggestions only for the same process and start time. If the latter is missing, only the current grant can use them. For multiple accounts in one process, leave this off or partition them with the SDK.

Submit `:memory off` to disable and erase order evidence for this scope. Use `:forget` to clear this scope as well as the current grant's routes, prerequisites and effects, or `:forget-all` to clear all scopes. Both keep the opt-in settings. Exiting discards memory. Audit logs remain. Local commands must be submitted separately.

<a id="workflow-en"></a>

### Continue in another window

Try `Workflow: Check 网格 → Check 标尺` in practice. Approve the first change and confirm completion. Enter practice again to open a fresh document. The second instruction appears as an editable draft. Submit it to request new approvals. Editing the draft starts a separate task.

Use 2–16 complete instructions within 800 UTF-16 units. Put literal arrows inside quotes. For real work, choose the next app within two minutes and authorize a distinct window on every visit. Hiding or cancelling the panel or switching between practice and real apps discards the continuation. A change of system focus never grants access. The host checks the authorized window while waiting for a provider or an approval. A changed control or dialog invalidates the proposal. Progress records earlier verified effects. It cannot establish that a closed window still holds the same state.

Use Node.js 24.24.0 and TypeScript 6.0.3 to build from source. Install the
pinned compiler with `npm ci --ignore-scripts` if needed.
Run `npm run build:gui -- --bundle-node` on the target system. An existing SDK
consumer can use `node node_modules/@freedive/core/gui/build.mjs ./desktop-app --bundle-node`.
Supply a new output folder for subsequent builds. The optional runtime copy
requires a standalone Node distribution with its original license. Omit the
option for a smaller local build tied to the absolute path of the current Node.

| Target | Requirements | Default output | Toggle |
| --- | --- | --- | --- |
| Apple Silicon | macOS 13.5+, Swift 6, macOS SDK | `.build/freedive-gui/Freedive.app` | Option + Space or the menu bar wave |
| Windows x64, experimental | .NET Framework 4.8, WPF, UI Automation | `.build/freedive-gui/Freedive/Freedive.exe` | Ctrl + Alt + Shift + F |

Keep the app or Windows output folder intact. The Mac build is signed locally
without notarization. If the first hotkey is unavailable, macOS tries Control
+ Option + Space and Option + Shift + Space. Windows can use the taskbar.

Double-click the app. The panel is in Chinese. Start with 离线练习 (practice)
and 填入示例 (fill example), then 开始 (start). Try approving the first
change and denying the next. Practice uses an in-memory document, with no
real window request, provider access or disk audit. No NEXT login is needed.

In a fresh practice document, try `Must click 应用布局 and verify 网格 is checked and 标尺 is checked`.
One button changes both indicators. Repeating the same instruction blocks a
redundant click. Remove `Must` to accept the existing state without a write.

Try `Click 高级, then check 注释, then type "Sea breeze" into 说明`.
The first approval mentions two controls that will appear after expansion.
Allow that step and decline the next one. Resubmitting starts at 注释 if
the section is still open and its controls remain available.

In a new practice document, submit **`Goal: 注释 is checked`**. The approval
marks the first press as inferred and shows its independent indicator.
Decline it to stop. If you approve it, the checkbox still needs a separate
decision. [Goal mode](desktop-host.md#goals-en) can reuse a completed
demonstration until you release this window grant.

Try **`Goals: Check 注释; Type "Sea breeze" into 说明`** in a fresh practice
document. The first approval mentions two pending controls. Allow the one
shared press and the checkbox edit, then decline the text entry. Submit the
same goals again. If the checkbox still holds, only the text entry and
final confirmation remain. Submit once more to see a zero-write result.

In a fresh practice window, run `Check 标尺` and `Uncheck 标尺` as separate
tasks. 边距 stays disabled. Next run `Check 自定义` and `Uncheck 自定义` twice
each. Then submit `Goals: Check 标尺; Type "12" into 边距; Check 自定义`.
The first approval explains why 自定义 takes priority. Decline it to stop.
Releasing the grant clears [the learned association](desktop-host.md#unlock-en).

The percentage on the card measures evidence at proposal time. The number
stays fixed while you decide. The host checks freshness again before sending
the edit. If it expires, review the window and submit the goals again.
The old approval cannot authorize a different step.

For real work, select the application, permit listing its window titles, then
grant access to one unambiguous window and its ordinary text fields. macOS
requires Accessibility permission. Use [explicit commands](desktop-host.md#en).
On macOS an explicit result check can also read lists, tables and static text
locally. The approval includes the requested check. A partial or uncertain
effect stops further writes and releases the window.
The button and its own evidence must be visible before the press. Later
controls can appear after the press in the same window. Review each write
and the final check separately. Stop cancels a task. Hiding the
panel or changing targets revokes the window grant. Inspect any uncertain
effects yourself before retrying.

The local selector is the default. Each optional provider receives public action
summaries, eligible choices and verified history. Labels can be sensitive.
Calls may incur costs. Configure trusted endpoints only. Keys remain in process
memory. Real sessions write event metadata and counters under
`~/.freedive/audit/`. Approval and independent readback remain mandatory.

With an executor configured, choose **后续规划** in model settings. The default
**关闭** makes no additional calls. **串行对照** waits for one advisory response
before preflight. **并行（实验）** allows an independently approved step to
proceed during that response. Both experiments use the executor service
and may increase costs. A fresh selection, any configured independent
review and a new approval still follow verified readback. Practice stays
offline. On macOS, `npm run test:p6:ax` checks ordering with scripted
streams and decisions on a background AppKit fixture.

Use `npm run test:gui` for offline protocol tests, `npm run test:sdk` for an
isolated package consumer, and `npm run test:gui:ax` for an opt-in isolated
macOS driver run with scripted decisions. Native Windows validation, live
model calls and interactive system-wide shortcuts require separate testing.
