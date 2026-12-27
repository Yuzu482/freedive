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

## 操作真实窗口

1. 选「切换应用」或进入应用选择页。选择应用后再确认读取该进程的窗口标题。系统没有授予辅助功能访问时，macOS 需要你自行在系统设置中为受信任的本地构建授权。应用不会擅自请求或更改权限。
2. 选择一个标题可区分的普通窗口并授权读取控件，包含普通输入框内容。避免选择含敏感信息的窗口。此时只执行一次读取。窗口和进程身份、控件引用及预期值会在后续步骤中重新核对。
3. 按界面实际名称输入指令。支持复选框、填空白文本框、带可读结果标志的按钮和最多九步的分组任务。所有目标需要在首次观察时存在。当前不支持开放式跨应用规划、代按任意按键或画布坐标操作。
4. 审批卡展示操作、参数、窗口和原始指令。核对后再允许。模型和用户都同意后，宿主仍要重新读取控件并在派发前写入审计。每次回执后再次回读，最后确认完成时再核对所有目标。审计和窗口回读无法证明远端业务结果。
5. 「停止」撤回当前任务。按 Esc、收起或切换应用会撤销窗口授权。已经派发的动作仍可能生效。出现未核验状态时，请先手动检查窗口，再重新选择，宿主不会自动补做。

## 模型与数据

执行与复核分别配置。默认本地解析、不开启复核。可选 Ollama、DeepSeek、OpenAI、Anthropic 和 OpenAI 兼容接口。填写模型 ID 和服务要求的密钥。兼容服务填写 HTTPS 接口前缀，包含实际需要的路径，如 `https://example.com/v1`。本机回环地址可使用 HTTP。切换服务或修改兼容地址会清空相应密钥。设置仅在本次进程内保留，可以手动清除。

启用模型后，提交真实任务就可能产生费用。模型会收到任务的动作摘要、候选操作名称及核验历史，控件名本身也可能含有私人信息。原始指令、待填内容、窗口标题、其他字段值和原生引用均不作为独立字段发送。模型只在本地列出的选项中做选择。开启复核后两端必须一致，任何模型都不能代替用户审批。

原生面板通过私有标准流连接随包宿主。真实会话在用户目录 `.freedive/audit/` 同步写入匿名事件、随机编号、时序和计数。不会记录原始任务、标题、输入值、模型密钥或控件名称。请勿公开私人截图、密钥、用户目录或完整日志。

## 离线与原生验收

| 方式 | 能验证的范围 |
| --- | --- |
| `npm run test:gui` | 图形协议、撤销、过期审批、授权切换、模拟服务流、失败回退和脱敏 |
| `npm run test:sdk` | 隔离打包、无安装脚本、外部 Agent 及禁用子进程的练习自检 |
| `npm run build:gui` | 目标平台原生编译、签名或图标、子进程通信、练习拒绝后零派发 |
| `npm run test:gui:ax` | 仅 macOS，要求已有辅助功能权限。用测试程序代替面板发送指令及审批，真实驱动只访问本次生成的不可激活透明测试窗口，核对应用侧变化、读回结果与审计 |

可在 macOS 对应用包内的 `Contents/MacOS/Freedive` 传入 `--render-preview 输出目录`，用固定数据离屏渲染选择、练习、模型及审批面板。构建自检不注册真实快捷键。Windows 原生构建、人工快捷键交互、在线模型及各类日常应用仍需单独验收。

<a id="en"></a>

## Standalone graphical app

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

For real work, select the application, permit listing its window titles, then
grant access to one unambiguous window and its ordinary text fields. macOS
requires Accessibility permission. Use [explicit commands](desktop-host.md#en).
The initial set must include every target and verification control. Review
each write and the final check separately. Stop cancels a task. Hiding the
panel or changing targets revokes the window grant. Inspect any uncertain
effects yourself before retrying.

The local selector is the default. Each optional provider receives public action
summaries, eligible choices and verified history. Labels can be sensitive.
Calls may incur costs. Configure trusted endpoints only. Keys remain in process
memory. Real sessions write event metadata and counters under
`~/.freedive/audit/`. Approval and independent readback remain mandatory.

Use `npm run test:gui` for offline protocol tests, `npm run test:sdk` for an
isolated package consumer, and `npm run test:gui:ax` for an opt-in isolated
macOS driver run with scripted decisions. Native Windows validation, live
model calls and interactive system-wide shortcuts require separate testing.
