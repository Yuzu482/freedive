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

macOS 上用 `.build/freedive-driver/FreediveDriver --check-session` 单独查看会话状态、辅助功能授权和主显示器休眠状态。检查不读取窗口。会话信息缺失、控制台用户不匹配或收到明确锁屏提示时，驱动返回 `inactive`。锁屏提示是可选的系统信息，显示器休眠只用于诊断。`available` 仍需逐项验证窗口身份和权限。

出现终止性驱动错误后可查看 `session.failure`。关闭旧会话，恢复后重新选择窗口并授权。操作已派发但回读中断时，保留未核验结果，先核查实际状态，避免重复写入。

### 一条指令如何完成

1. 宿主先确认允许读取目标进程的窗口标题，然后用进程号和可信驱动的绝对路径调用 `openDesktop`。只从该会话的 `session.windows` 选择窗口。同名窗口各有自己的临时编号，无法区分时应停止并请用户选择。
2. 调用 `session.inspect(window, authorize)` 可查看角色、名称、启用、勾选和空白状态。首次选择后会话锁定窗口。应用重启、窗口被替换或标题改变，旧身份失效。一个 SDK 实例对同一进程只开一个原生会话，跨进程、跨 Worker 互斥由宿主负责。
3. 宿主将一至九个必需的结果交给 `createDesktopKernel`。每轮按最新控件树生成候选。模型只从公开选项中选择顺序。若顺序属于安全条件，宿主应把依赖步骤拆成单独任务。
4. `authorize` 必须同步确认当前窗口仍有授权。用户通过 `approve` 对本次操作单独确认，`audit` 同步记录审计事件。操作详情包含窗口身份和实际输入值，仅在可信本地界面按纯文本呈现。审批后重新采集，原生驱动再核对窗口、控件身份、状态和一次性版本号。
5. 派发后立即读取新快照。普通控件目标未变化时，最多再等待 35 毫秒和 85 毫秒各读一次。[区域核验](#result-zh)要求连续两次稳定匹配。独立核验成功才更新进度。模型提出完成后，所有结果都需满足，宿主确认并再读一次才能结束。

| 宿主声明 | 允许操作的条件 | 核验依据 |
| --- | --- | --- |
| `check` | 同角色、同名称的控件唯一，当前可用且状态相反 | 原复选框达到指定布尔值 |
| `fill` | 有明确名称、可写、非密码且当前为空的普通文本框 | 原控件的值与本地草稿完全一致 |
| `press` | 普通按钮和指定的结果复选框都唯一，结果尚未达到 | 同一个结果复选框变为期望状态 |
| `press` 指定 `expectAll` | 同一按钮绑定两到三个不同的结果复选框，至少一项尚未满足 | 同一批控件连续两次同时满足所有条件 |
| `press` 指定 `result` | 普通按钮唯一，已绑定完整的只读区域 | 同一区域连续两次满足指定条件 |
| `press` 指定 `test:'appears'` | 完整区域投影中尚无指定名称 | 新区域角色和名称精确对应，身份和内容连续两读相同 |
| `select` 指定 `radio` 或 `tab` | 角色、名称唯一，支持按下，当前未选 | 原控件连续两次报告已选 |
| `select` 指定 `popup` | 选项完整、可直接写值，指定值唯一 | 同一选项集合下，连续两次读取目标值 |

控件标签精确匹配。规范化后重名、弹层拦截、旧引用和不完整的读取都不能放行写入。面向宿主的检查结果省略原生引用和输入框正文，获授权的本地调用方可查看下拉框当前值与候选项，模型只接收目标、公开候选和已核验历史。请在提交前删除目标和标签中的隐私信息。驱动与可信宿主之间的本地管道仍会传输普通输入框的内容。

### macOS 扩展控件

多行 `AXTextArea` 需要独立名称。没有名称时使用 `Editor`，重名即停止。驱动只向空白、未保护、可写的控件填入内容。遇到缺失的 `AXEnabled` 时还需确认字符数为零且值为空。明确禁用始终阻止写入。已有正文只报告被占用。对于刚刚填入的文本，驱动只接受同一控件回读的精确匹配，最多保留九份核验记录。核验失效后不会重新填入。

标签页限 `AXRadioButton + AXTabButton`。普通单选和标签页需要实际选中状态。下拉框限 `AXPopUpButton`，需要可写的 `AXValue` 和完整的 `AXAllowedValues`，至多 64 项，支持字符串或整数。只提供展开菜单能力时保持只读。审批期间值、选项顺序或身份改变会撤销原操作。

`result: {role:'text',label:'Sidebar',test:'appears',value:''}` 要求新的同名静态文本。固定动作也可指定 `list` 或 `table`。缺少区域能力、区域不完整、同名冲突、旧区域改名都无法证明新区域出现。普通点击遇到初态已满足时会跳过，`requirePress:true` 会阻止任务。多行、选择和出现核验最多读取五次，至少需要两次连续稳定读数。

`createVisualFallback` 是供 SDK 宿主选择的只读接口。它需要宿主提供有授权的单窗 BGRA 帧和图样。只有目标缺失、没有弹层且会话空闲时才给出窗口像素坐标或局部变化提示。它不会自行截屏、发出动作引用或确认操作成功。使用方法见 [SDK](../packages/core/README.md#visual-fallback)。

<a id="p3-zh"></a>

### 菜单、文本事件与视觉操作

[指令示例](desktop-host.md#p3-zh)适用于独立版 macOS 驱动。SDK 和原生助手均需更新。

- `press.menu` 按请求读取指定路径。窗口菜单从收起的 `AXMenuButton` 或 `AXPopUpButton` 开始。应用菜单栏仅限已经在前台且焦点、主窗口都匹配的应用，排除系统 Apple 菜单。宿主只接收匹配的末项。驱动核对所有祖先、标识、启用状态、进程、窗口及布局通知代次，再对末项执行 `AXPress`。若 AppKit 复用同一个原生身份，收到 `AXLayoutChanged` 仍会作废旧引用。若应用静默替换且所有可见属性及身份完全相同，AX 无法保证区分。
- `fill` 的 `mode: 'insert'` 只适用于可写、未受保护的空单行框，要求 `AXSelectedText` 可写、选区为 `{0,0}`。该模式必须指定 `filter` 结果。普通 `fill` 仍写 `AXValue`。两者都不触发系统按键，也不互相重试。应用是否发送编辑事件取决于控件，核验以完整结果列表为准。
- [视觉按钮接口](../packages/core/README.md#visual-button)额外要求独立授权的图样和三张新帧。它只会按下与图样一致的具名 AX 按钮，成功依赖独立的复选框。普通宿主缺少 AX 目标时仍然只能观察。图形宿主没有自动截屏或像素点击功能。

运行 `npm run test:p3:ax` 可在已获 AX 授权的 macOS 会话验证透明自有窗口、真实 NSMenuItem、编辑通知及按钮表面像素。菜单栏仅测后台拒绝。`npm run test:p3:events` 使用 Godot 4.7.2 无窗口测试工程比较赋值、插入和进程内输入事件。测试通道不向操作系统发送按键，也不代表图形项目管理器支持事件插入。

### 自绘画布的受限操作

当应用拥有并接入自己的绘图视图时，独立 SDK 可使用 [`createCanvasKernel`](../packages/core/README.md#window-owned-canvas) 完成一次可逆操作。例如在画布上打开检查器，观察另一处指示灯从空闲变为预览。宿主预先绑定完整指令、三个不透明图样、互不重叠的搜索区域和采集代次。执行过程无需请求模型。

- macOS 驱动通过 AX 核对唯一窗口、可访问性树、标题、布局代次和前后台状态。匹配前后均需检查窗口。已有业务控件、弹层或无法解释的节点均会阻断。系统缩放按钮下有时会出现缺少窗口属性的装饰叶子。仅当父子链、进程、标题栏边界及无动作、无子项等条件都通过时才忽略这个叶子。
- 单窗 BGRA 图像需要连续两次匹配，获批后重新采样。审批展示目标、局部位置和预期变化。匹配器在整帧查找重复图样，检查两个局部图块和边缘。命中位置必须在各自的指定区域内。原生投影和图像各有 120 毫秒时限。遮挡、两帧间发生又撤回的变化仍可能漏检。
- 应用把 [CanvasSurface.swift](../packages/core/native/macos/CanvasSurface.swift) 编入自身，按每点一个像素提供整窗渲染。仅在原视图内投递一次，发送前再次检查授权、像素、窗口和落点。需要已经是键窗口的应用或无法成为键窗口、主窗口的后台视图。不能把坐标转发给进程或系统鼠标。
- 回执只证明送达。至多五次采样里，独立指示灯连续两次符合预期，且完成确认前后仍成立，任务才算成功。检查最终状态以及派发、回执、核验计数。丢帧、改口或结果撤回应停止。已经尝试投递而未完成时，原会话不能再写入，需先核对实际状态。

运行 `npm run test:p4:canvas` 可在已有辅助功能授权的 macOS 会话中验证透明测试窗口、随机位置的自绘按钮、应用回调和真实 AX 守卫。测试使用本地审批脚本和视图离屏渲染。没有采集桌面合成画面。原版 Blender、Zed 和游戏并未自动接入。Windows 原生助手、图形宿主和命令行没有开放此操作入口。

`npm run test:p4:engine` 使用验签的 Godot 4.7.2 无窗口临时工程。测试板在 CPU 上绘制 `Image`，通过 `SubViewport.push_input` 投递局部鼠标事件，独立检查 `Control._gui_input` 收到的按下、抬起和最终状态。该对照使用模拟窗口协议，不依赖系统 AX、系统输入或 GPU 渲染。

### 从外部操作自绘窗口

在 macOS 14 及以上，独立 SDK 增加了实验性 [`createExternalCanvasKernel`](../packages/core/README.md#external-canvas-on-macos)。目标应用无需集成接收器。宿主仍需提供已核对的按钮图样、操作前后的独立指示图样和搜索区域，不能直接提交坐标。窗口必须有可验证的 AX 窗口结构且没有业务控件。当前仅支持一次可逆左键点击。

- `npm run test:p5:apps` 只检查 Blender 和 Zed 的安装、签名、进程及隔离声明。退出码 2 表示不能开始专机验收。它不会启动应用、截图或授权点击。
- `npm run test:p5:external` 在已有系统权限的情况下启动自建测试进程。窗口在所有显示器之外，不会激活。SDK 通过 ScreenCaptureKit 单窗采集，再向测试进程定向投递。测试程序单独统计真实按下和抬起，SDK 只能看到画面。测试使用脚本审批。
- [专机验收](../tests/background/p5/README.md) 仅允许无用户数据的独立图形环境。前台应用可能改变焦点，不能在日常工作桌面上运行。外部画面回读只能证明预期图样出现，不能证明变更来源。系统已收下事件时，调用者仍应等待确认。

默认模式在投递前仍要求最后两帧完全一致。显式设置 `motion:true` 可容忍远离目标的光标闪烁和局部重绘。按钮与独立指示区外各 8 像素内仍受保护，整窗继续查重。最后一帧交回 SDK 复核，第三帧的 120 毫秒和末帧的 60 毫秒时限必须同时满足。只有操作后独立结果图样首次匹配时，才允许更大范围的重绘并建立一次新基准。遇到遮挡、位置变化、过期或撤回时停止。通过 `npm run test:p51:strict` 和 `npm run test:p51:motion` 对照屏幕外场景。进入派发队列不代表实际发生点击。

大范围重绘可另选 `motion:true` 加 `referenceFrames:{before,after}`，仅供能复现完整窗口的测试。此时要求 `scales:[1]`、双态按钮和两个相同位置的独立状态图样。宿主需提前核对两张可信的整窗 BGRA 图像。默认每次实读都必须逐字节等于对应参考画面，任何不一致都会停止，不能从待测结果自动生成参考。

在上述双参考模式上显式增加 `adaptive:true` 并重新构建匹配的 macOS 辅助程序，可启用自适应背景复核。审批文案会注明这一点。单次会话内只使用审批前两帧估计背景，审批后冻结，不从操作结果学习。

- 按钮、独立结果区和各自向外 8 像素必须同时匹配同一张参考图。只有投递后才能一起变到后态。单边改变、提前生效、回滚都停止。
- 背景始终对照原始参考图。变化最多占全窗像素的 1/16 和 16 × 16 网格的 1/4。透明度改变直接停止。任一颜色通道变化至少 32 级的像素，每格最多 64 个，整窗最多 `max(64, floor(像素数 / 1024))` 个。
- 初始两帧逐格记录最大色差。审批后，新格子的差异和超过原峰值 4 级以上的差异共用 `max(256, floor(像素数 / 512))` 个像素的限额。任何变化都要重查可能受影响的重复图样，原生端还会对临投递前的相邻帧独立复核。小面积远端变化仍可能有业务含义，不能据此宣称画面安全。
- 这里的数字是保守的实验门槛。没有改变审批、时限或核验要求。保留原生窗口和会话限制。没有预先核对过的双态图样时，不能用该模式自动点击。

显式指定窗口编号的自适应前台测试会将隐藏的零层辅助窗口单独登记。它们必须没有标题、不可见、与目标不相交，且窗口编号、所属进程和位置尺寸都保持不变。投递前在 AX 核对之后再查一次窗口列表。可见弹窗、重叠窗口、新增或消失的辅助窗口均阻止投递。应用仍须只有一个 AX 主窗并保持焦点。标题栏中只有紧邻原生标题、无子控件及动作、归属已核实的 18 点文档图标可随窗口结构一起核对。不会把它作为点击目标。

运行 `npm run test:p52:adaptive` 可在屏幕外测试双态匹配、审批拒绝、保护区变化、强遮罩和部分生效。测试进程会独立记录实际收下的按下和抬起，分别检查按钮与结果灯。该测试不启动用户的工作应用。

### 并行复核（macOS 实验选项）

只在上述双参考、自适应模式下，可额外指定 `staged:true` 并重新构建原生辅助程序。默认关闭。可用 `npm run test:p53:staged` 运行同样的五项屏幕外测试。旧版辅助程序不接受新协议，失败后不会降级重试。

同样的双参考配置可以试用 `staged:'paced'`。如果 AX 读取明显比窗口预查慢，SDK 会让 AX 先发出，最多提前 30 毫秒。读数提前到达就立即启动预查。首次投递后的回读单独考虑界面重绘。时序估计只存在于本次窗口绑定中，任何一帧都需要新的检查。原有 60 和 120 毫秒限制、单次审批、独立结果指示与回读不变。用 `npm run test:p54:paced` 做屏幕外对照。普通模式和同步启动的 `staged:true` 保持原有调度。

即使两帧单独有效，初始两次 AX 读数的间隔和两帧源时间戳的间隔也都必须在 120 毫秒内。`balanced` 会在已知超时后停止，避免继续请求无效的截图、像素和 AX 核验。检测到间隔超时不会缩短审批步骤或补发操作。

1. 窗口辅助程序预查窗口的同时，驱动读取当次 AX 控件树。两边均通过后才能截图。预查完成到图像时间戳最多 60 毫秒，从预查开始最多 120 毫秒。采集前仍要复查授权、进程、会话和窗口。
2. 辅助程序先返回帧号和原始纳秒时间戳，留存图像。驱动按预先核对的两个固定区域重新验证 AX 投影。辅助程序同时复核 AX 和窗口合成状态，通过后才交付像素。帧号、时间戳、区域以及实际图样必须全部一致。两张初始图的采集间隔、原生投影及图像的时限仍为 120 毫秒。
3. 第三帧是审批后的新采样。匹配后可在驱动进行第三帧 AX 核对期间预查第四帧。除下文的 `overlap` 外，只有第三帧完全通过且授权仍有效，才在串行派发队列里实际采集第四帧。投递前用本轮新句柄复查控件树和窗口，第三帧 120 毫秒、第四帧 60 毫秒的上限同时生效。超时或半途撤权都不能补发。

如首帧能返回，但后续 AX 校验经常过期，可试用 `staged:'balanced'`。首次预查根据热读耗时为截图和第二次 AX 扫描预留时间。此后根据同一次绑定内两路完成的时间差、源帧等待和 AX 剩余时间调整启动时机。收到合法的帧号和时间戳后，优先排入 AX 复核，再并行取像素。点击后的第一次回读可单独调整，不拿重绘突发耗时更新后续估算。原始读数、时限和核验次数不变。用 `npm run test:p55:balanced -- --timing` 查阅各阶段剩余时间。

若瓶颈是前两帧之间的重复检查，可在相同条件下试用 `staged:'paired'`。请同时重建 macOS 的两个辅助程序。第一帧拍摄后完整核对 AX 和窗口身份，结果同时供第二帧前查使用一次。两个时钟都从原检查计时，像素传输、比较与等待全部计入。任一帧失效即停止。第二帧仍独立拍摄和复核，审批后重新观察，投递前再做最终检查。

配对模式下，审批后的 `arm` 只检查权限、进程、窗口身份和合成器状态，暂存一次操作请求。随后只有第三帧的 `prime` 能取走它。辅助程序在这时完整检查 AX 和窗口，检查通过才启用单次授权。驱动同时独立重读控件树。任一方失败都不能进入拍摄。

配对模式会从第一帧测量窗口检查的剩余时间，最多用其中四分之一来缩短第三帧预查的启动等待，给审批后的两次审计写入留出时间。第四帧预查得到明确接受后，辅助程序独立查询本帧的屏幕和输入权限。进入派发队列并通过第三帧检查后才取图，随后并行复查屏幕权限和窗口。点击前再并行检查输入权限和 AX，两者均通过才核对窗口合成状态。第三帧和第四帧到按下的时限仍为 120 和 60 毫秒。

显式选择 `staged:'overlap'` 时，辅助程序可以在第三帧 AX 查询期间预采第四帧。它需要相同的双参考配置和新版 macOS 辅助程序。第三帧窗口检查、图像匹配和第四帧预查通过后，`prefetch` 只回传帧号和原始纳秒时间戳。第四帧像素留在原进程。第三帧 AX 通过、审计写入成功且授权仍有效，才可在串行队列中请求 `review`。辅助程序独立复核同一帧，SDK 对照时间戳、复查整幅画面，按下前再检查窗口。所有等待均消耗原时限。任一步失败就丢弃本次机会，不补拍、不重试。用 `npm run test:p511:overlap -- --timing` 检查两段计时。

在 `overlap` 模式下，第四帧复核和按下前终检分别确认进程、会话和前台状态。每轮可并行读取显示器、目标窗口的合成信息和 AX 应用目录。复核时还可并行读取已绑定的根窗口。终检等当轮目录和显示状态通过后，才从目录取出唯一窗口并读取新的子项。两轮都要核对窗口身份、焦点、布局、控件顺序、属性和动作，最后再检查合成器。只对有五个直属子项且需查一次动作列表的窗口，两轮同级查询各限两路。超过任一帧的原始时限就停止启动新的 AX 查询，等待已经发出的请求结束。部分结果不能放行点击。

每次普通截图的只读权限预查可与等待另一条通道重叠。只有当次结果、AX 权限、会话和窗口身份均有效，才允许请求图像。首次投递后，AX 读取可根据剩余时间最多提前 60 毫秒启动，读完就继续。若 `onEffect` 带有 `failure`，`at` 区分投递、首次视觉回执、稳定核验和完成确认，`stage` 标记中止位置。投递没有收到回复时保持未知，禁止补点。用 `npm run test:p56:paired -- --timing` 检查五种屏幕外情况，用 `npm run test:p56:compare` 交替比较两种调度。

驱动每次从刚核验的根窗口读取直属子项，最多四路并发。校验时先核对布局代次、窗口范围、应用状态和直属子项的身份与顺序。发现变化便停止，无需再读取这一组。上次观察到缩放按钮下有分组，且当前有四或五个直属子项时，驱动估算各项依次需要的读取次数。若按长链优先排入三路后，最长一路仍只需三次查询，通常就使用三路。这个估算只影响并发上限。缩放按钮下的被动分组必须先通过父级和分组结构检查，才能提前读取动作列表。仍按原顺序核对所有结果。分段模式下，窗口辅助程序可以同时重读已经绑定的应用和根窗口。只有当前目录中唯一窗口与原绑定一致时，才能继续读取子项。窗口辅助程序通常最多并行读取三个同级控件。

配对采集后，两端各自限制同一窗口的并发请求。驱动校验五个直属子项时，若已核对缩放分组，且各项预计分别需要 3、2、2、1、1 次读取，就使用两路。窗口辅助程序检查五个直属子项且只需读取一份动作列表时，也使用两路。两端各自读取属性和动作，互不借用检查结果。第四帧后检和点击前终检中，若已绑定根窗口恰有四或五个互异的直属子项，可同时读取这些子项。首次绑定和最终投递前仍先查应用再取当前窗口。像素比较仅跳过逐字相等的完整 BGRA 数据块，未对齐的输入和尾部仍逐像素检查。并行仅减少部分等待，无法保证所有应用都能在时限内完成。

对于会变色的开关，可声明操作后按钮图样。此时允许在原尺寸下增强变灰的结果文字，但必须逐字节匹配原始像素，同时核对按钮变化。窗口身份、焦点、控件结构、图样或时限不符时停止。没有全局输入、自动重试或后台操作现有用户应用的路径。正式 GUI、NEXT 和 Windows 路径没有启用外部操作。

### macOS 子角色和结果边界

除了原来没有子角色的控件，驱动还识别 `AXButton + AXUnknown`、`AXTextField + AXUnknown` 和 `AXCheckBox + AXToggle`。扫描和写入前都检查配对。子角色改变后，原引用失效。密码框、受保护子树和窗口管理按钮仍被排除。

应用需要先提供辅助功能树。Godot 4.7.2 的项目管理器可以用 `--accessibility always` 启用这项能力。Freedive 不会改变应用设置。初态已满足时，`done` 可能对应零次派发。要确认操作实际发生，请同时检查派发、回执和新读数。

例如，`fill` 核验成功只代表输入框的值吻合。Godot 4.7.2 的 [AX 赋值](https://github.com/godotengine/godot/blob/4.7.2-stable/scene/gui/line_edit.cpp#L1256-L1258)调用 `set_text()`，而[项目列表](https://github.com/godotengine/godot/blob/4.7.2-stable/editor/project_manager/project_manager.cpp#L1563-L1564)监听 `text_changed`。筛选是否生效需要独立观察列表。切勿用重复写入来尝试触发筛选。Godot 对应的[文本替换](https://github.com/godotengine/godot/blob/4.7.2-stable/scene/gui/line_edit.cpp#L1197-L1205)与[键盘输入](https://github.com/godotengine/godot/blob/4.7.2-stable/scene/gui/line_edit.cpp#L1054-L1072)使用不同逻辑。[AccessKit macOS 0.26.3](https://github.com/AccessKit/accesskit/blob/accesskit_macos-v0.26.3/platforms/macos/src/node.rs#L1222-L1239) 支持设置选区，未提供对应的选中文本写入能力。

<a id="result-zh"></a>

### 核验输入后的结果

区域核验需要同版的 SDK 和 macOS 驱动。Windows 原生驱动保留原有控件能力，缺少区域证据时阻止依赖该结果的动作。用 `session.inspectRegions(window, authorize)` 查看名称、类型、完整性、条目数和已知的选中数。此操作会将会话绑定到该窗口。普通 `inspect` 不启用区域采集。

```js
const query = 'FD-QA-27'
const action = {
  action: 'fill', label: 'Filter Projects', value: query,
  result: {role: 'list', label: 'Projects', test: 'filter', value: query},
}
```

将这个对象放入 `createDesktopKernel` 的 `actions`。示例中的名称需与当前窗口一致。也可使用[中英文指令](desktop-host.md#zh)。`check` 和 `fill` 增加 `result` 后同时检查控件与区域。`press` 只能选择一种核验方式，即 `expect` 单个复选框、`expectAll` 多个复选框或 `result` 区域。

```js
const reload = {
  action: 'press', label: 'Reload', requirePress: true,
  expectAll: [
    {label: 'Web Optimized', checked: false},
    {label: 'Align A/V Start', checked: true},
  ],
}
```

`requirePress` 要求本轮实际派发并核验该按钮。若所有条件原已满足，任务会停止。多项核验使用普通控件读取，沿用区域核验的等待间隔，最多回读五次。审批期间初态变化、控件替换或回读时已满足条件撤回都会阻止下一步。结果项与同一任务的其他写入目标不能重叠。证据齐全时，`onEffect` 收到的 `report.indicators` 包含条件总数及前后满足数，省略控件名和引用。

| 条件 | 通过依据 |
| --- | --- |
| `filter` | 仅用于填入。按规范化且忽略大小写的子串在操作前计算匹配行。必须有匹配且有排除项。回读保留所有匹配行，允许重排，重复次数需一致 |
| `equals` / `contains` | 唯一条目完全相同，或至少一项含指定的原文子串 |
| `selected` | 列表或表格公开选中信息，唯一选中行与期望值完全一致且没有同名行 |

静态文本用 `text`，列表和表格用 `list`、`table`。空标签只允许绑定同类中唯一且无名的区域。区域只读，引用不能写入。采集最多 64 个区域，每区最多 128 项，每项最多 512 个 UTF-16 单元，名称与条目合计最多 65,536 个单元。超限、可见范围不完整、受保护或不可解释的内容不能证明结果。局部可见性依据应用公开的辅助功能信息，无法保证应用没有省略未加载的数据。

普通目标沿用即时回读和最多两次延迟回读。区域目标最多读取五次，依次等待 0、35、85、150、200 毫秒，设备读取另计。匹配需连续两次稳定。审批后、依赖动作前和确认结束时都会复查。已满足的状态可以零写入完成。证据变动或不足时不自动重试。

`onEffect` 仅报告已尝试写入的步骤、动作、回读数和判定，证据充分时附匿名增删数、纯重排和选中变化。判定为 `success`、`partial`、`ineffective` 或 `unknown`。后面三种都不能开启下一步。写入回执只证明送达。审计在原有 `verified` 或未核验的 `finished` 事件中附加判定，不保存区域内容。

可从 `@freedive/core/desktop` 导入 `createEffectLearning`，将返回的对象传给 `learning`。为同一应用、文档和版本显式复用同一个对象才能跨会话累积。`predict(action)` 按动作、控件和结果条件的类型汇总，不区分具体输入或搜索词。每会话每类动作一票，至少三个独立会话一致才给出预测，反例撤回。仅在最终同步审计通过后学习，拒绝、取消、初态已满足、干扰或未知结果不计入。最多保留 256 类动作，每类 32 条。`clear()` 同时撤销待记入的样本。默认终端和图形宿主只在单次窗口授权内保留这些统计。学习不请求模型，不决定审批、派发或核验。

`createEffectLearning()` 默认以 30 分钟为基准，为每种操作独立调整新票的半衰期。连续 4 次、8 次出现同一结果时分别延长至 60、90 分钟。出现反例时降至 15 分钟，恢复期间再次冲突降至 7 分 30 秒。自定义基准可用 `createEffectLearning({halfLifeMs, adaptive:true})`。只传 `halfLifeMs` 则维持固定时长。用 `halfLifeMs(action)` 查询当前设置。

每票从回读时刻计龄，满自身 4 个半衰期退出有效统计。最近 8 票的总权重至少为 1.5，最新一票还须在自身半衰期内。重复同一会话的操作不能刷新旧票。反例会立即撤回预测，需连续 3 个独立会话结果一致且证据仍然新鲜才可恢复。间隔较长时可能需要更多证据。`confidence(action)` 返回当前证据强度，放弃预测时为 0。`count()` 是本代已接纳的总票数，可能高于当前有效票数。

### 停止与恢复

`replace` 仅替换当前目标文字，仍在同一组已绑定结果内工作。修改输入值或允许的动作要先关闭内核再创建新内核。撤回任务授权可触发 `invalidated`。会话 `signal` 或 `session.close()` 会使整个会话失效，撤销在途读取，并等待已派发的写入返回或超时。每次管道请求默认上限为 5 秒。

已经发出的动作可能生效。遇到 `dispatched > verified` 应暂停并核对现场。未核验的写入会阻止此会话再次操作，直到人工确认后由宿主新建会话并重新授权。程序不会自动重放。原生 API 的最终检查与实际操作之间仍有时间差，结果只证明控件状态，不证明远端业务成功。

### 验收范围

已安装 Godot 4.7.2 的 macOS 可在构建 SDK 后运行 `node tests/background/godot/verify.mjs --isolated`。它在临时目录创建无窗口的输入框、项目列表和复选框，通过测试通道检查普通填入、拒绝审批、无信号、即时信号、延迟信号、短暂匹配后撤回、只剩错误行和第二次审批期间列表恢复。显式信号用于构造可控的列表变化。这组测试不覆盖系统跨进程 AX 和图形项目管理器。

`npm run test:sdk:ax` 是显式启动的 macOS 隔离测试，需要已有的辅助功能授权。脚本只运行自己创建的 AppKit 子进程，窗口透明、不可激活、忽略鼠标。测试应用显式设置普通窗口的 AX 子角色，另留一个对话框对照。模型和审批由脚本模拟。控件操作、回执、回读和应用状态回调均来自实际进程。

`npm run test:p2:ax` 在同样受限的临时窗口中核对多行、单选、标签页、有枚举值的下拉框和按钮后出现的区域。它还测试被占用的编辑区、禁用状态、拒批、无效果、同名替换、选项变化和证据撤回。同时检查展开后才出现的编辑区，以及同一子进程的自绘缓冲在空控件树下能否触发只读视觉提示。审批由脚本模拟，不需要模型。

在专用且已解锁的 macOS 桌面运行 `npm run test:p15:ax`，顺序检查 SDK、自然语言宿主、图形宿主后端。每组先验证只读窗口和输入框，再测试对话框排除和操作。启动子进程前发现会话不可用或缺少授权时，打印 `BLOCKED` 并以 2 退出。零窗口、驱动自测成功和无窗口引擎测试均不能替代这项验收。

| 场景 | 应观察到的结果 |
| --- | --- |
| 普通窗口内按钮、复选框、填入中英文 | 三次应用回调，三份回执，三次核验 |
| 列表筛选或表格选中目标行 | 回读稳定后才允许勾选，独立检查窗口内的实际条目和选中行 |
| 仅填入输入框或只留下错误行 | 部分生效，第二步不请求审批 |
| 第二次审批期间列表恢复 | 第一步已核验，第二步已获准但不派发 |
| 同样的操作使用上述三个子角色配对 | 三次核验，受保护字段和窗口缩放按钮不进入候选 |
| 第二次审批期间仅子角色改变 | 第一步保留，第二步因旧引用失效而停止 |
| 对话框或逐次审批被拒绝 | 零操作 |
| 按钮无效果或文本被应用改写 | 已收到回执，核验失败，停止 |
| 第二次审批期间控件同名替换、有人先填写或弹层出现 | 第一步保留，第二步不派发 |

Windows 版本已提供 UIA 源码和构建自检入口，仍需在 Windows 编译并做真实交互验收。当前版本没有全桌面发现、跨窗口连做、展开菜单和弹窗导航、坐标点击、快捷键或截图回退。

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
- On macOS, `FreediveDriver --check-session` reports the console state, AX trust
  and display sleep without reading windows. A missing session, switched user
  or explicit lock hint yields `inactive`. The lock hint is optional. Sleep is
  diagnostic only. An available console still requires AX and window checks.
  After a terminal error, inspect `session.failure`, close the session and
  request a new grant. Check any unverified action before considering a retry.
- Follow the [host example](../packages/core/README.md#standalone-desktop-preview).
  Authorize reading the PID's window titles before opening the connection. Keep the
  executable path and device transport trusted. Explicitly choose a session-local
  window token. Coordinate separate workers and processes in the host.
- Supply one to nine required final effects. Each step offers only eligible,
  uniquely named controls. Gate dependencies in the host when order matters.
  A `check` requires a known opposite value. A `fill` requires an empty writable
  non-password field. A `press` requires independent checkbox or region evidence.
- Review the exact local action and values, record a synchronous audit, reread
  the target, then dispatch once. The native helper checks its single-use revision
  and projected control state immediately before the write. Inspection hides text
  values and handles. The local channel still carries ordinary field values.
  Redact public labels and goals before model selection.
- For control-only tasks read back immediately. Only an unchanged target is eligible for two further
  reads after delays of 35 and 85 ms. Completion requires all effects to hold
  both before and after confirmation. The observation confirms UI state only.
- To change bound actions, close the current kernel before creating another.
  `replace` changes the goal within the same bindings. Revoking the session
  cancels pending reads and drains a sent write up to the request timeout
  (default 5 seconds). An unverified write blocks another attempt on that
  session. Investigate before opening a new one. Native calls cannot guarantee
  atomicity between the last check and dispatch.

### macOS extended controls

Use a matching helper and SDK. A text area must be empty, writable and unprotected. An unnamed editor is exposed as `Editor` and collisions block writes. A missing enabled flag requires a verified zero character count and an empty value. Explicit disablement vetoes the write. The helper retains up to nine exact write echoes for verification. It withholds other document contents.

Radio buttons and `AXTabButton` tabs require a readable state and a press action. Popups require a writable value and up to 64 explicit string or integer choices. The host can inspect these locally. A changed option list invalidates an approval. A popup requiring menu expansion stays read-only.

A named `appears` check requires a complete region projection before the press. Two new reads must agree on the new region, identity and contents. Renaming an existing region fails this test. Selection and multiline readback also require two stable observations within five reads. Try `npm run test:p2:ax` on an authorized macOS test desktop for the transparent AppKit regression with scripted approvals.

[Visual hints](../packages/core/README.md#visual-fallback) are optional read-only observations from host-provided frames. They cannot authorize or verify a write.

<a id="p3-en"></a>

### Menu, input and visual actions

Use matching macOS builds. See the [instruction examples](desktop-host.md#p3-en) and [visual button API](../packages/core/README.md#visual-button).

- A `press.menu` resolves a requested closed hierarchy under an AX menu button or popup, or the active app's own bar excluding the Apple menu. Only the matched leaf enters the SDK. The helper checks every ancestor, identity, enabled state, window ownership and layout generation before a single leaf `AXPress`. A layout notification invalidates a reused menu slot. A silent replacement with identical AX identity and attributes can remain indistinguishable.
- A `fill` with `mode: 'insert'` writes `AXSelectedText` once. It requires an empty, writable, unprotected single-line field, a zero-length selection at zero and an explicit filter result. Ordinary fills continue to set `AXValue`. Neither operation synthesizes keystrokes or retries through the other setter.
- The visual button API requires a named AX button and independent checkbox. An image match cannot grant an action. The graphical host does not capture frames automatically.

Run `npm run test:p3:ax` with existing macOS AX permission for transparent AppKit children, a real NSMenuItem, text notifications and a host-rendered button surface. The menu bar case tests background refusal only. `npm run test:p3:events` compares setters with engine-local events in a headless Godot 4.7.2 project. This test transport has no operating-system keyboard access and does not exercise the graphical Project Manager.

### Window-owned canvas

The [opt-in SDK](../packages/core/README.md#window-owned-canvas) supports a single reversible action in a cooperating app that supplies a private window renderer and a window-local receiver. The macOS driver checks one window without accessible business controls before and after each accepted frame. The approved target and its independent status marker are rechecked across the operation. An uncertain delivery or a lost final confirmation prevents another write in that session.

Run `npm run test:p4:canvas` with existing macOS accessibility permission. It uses an invisible custom AppKit view, random target locations, scripted approvals, local pointer callbacks and offscreen rendering. It does not test system capture, Windows, stock third-party windows or global pointer input.

`npm run test:p4:engine` uses a signed Godot 4.7.2 headless project. It checks real `SubViewport.push_input` events and `Control._gui_input` callbacks against a CPU `Image`, with a simulated window guard. It does not require OS input or a GPU.

### External canvas on macOS

The independent [external canvas API](../packages/core/README.md#external-canvas-on-macos) uses a single window capture and process-directed input on macOS 14+. A trusted host provides the patterns and a disposable child. Keep applications that may activate on an independently isolated desktop. The optional path has no global input fallback and no integration with NEXT, Windows or the standard GUI.

The optional `motion:true` policy retains whole-window ambiguity checks, guards the target and result neighborhoods and reuses the native final capture for an SDK review. Both the original 120 ms and final 60 ms limits apply. Only the first independent result can establish a new reference. Compare `npm run test:p51:strict` with `npm run test:p51:motion` on the disposable offscreen child.

For fixed QA layouts, the SDK also accepts an exact full-window reference pair with `motion:true`, `scales:[1]` and both button faces. Calibrate independently of the measured action. Every comparison is byte exact in this variant.

For paired scenes with `adaptive:true`, opt into `staged:true` to overlap independent read-only checks. The AX driver reads the current tree while the window helper verifies the bound window. After capture, the driver validates the exact reference boxes while the helper repeats the window checks and then transfers the pixels. The frame number and nanosecond timestamp must match. Only a read-only preflight of the fourth frame may overlap the third AX check. The actual final capture, single post, independent visual receipts, audit and approval still run in order. Rebuild both helpers and compare `npm run test:p53:staged` with `npm run test:p52:adaptive`. No fallback occurs on a mismatch.

With the same prerequisites, `staged:'paced'` can start the AX read up to 30 ms before the window check. A fast reply ends the delay immediately. A post can cause a burst of activity, so the first read after posting has its own head start. Timing estimates are private to the binding. Both checks still have to succeed on every sample within the original 60 and 120 ms limits. Use `npm run test:p54:paced` for the offscreen comparison.

For a slow second AX scan, try `staged:'balanced'` under the same conditions. It budgets the first lead from a warm scan. Complete samples adjust that lead using the arrival gap and time left on the window and driver clocks. The first post-click redraw has a separate allowance. The driver queues validation as soon as the capture timestamp is known. A bound helper may read the application and pinned root in parallel, but it must validate the current single-window catalog before reading children. Initial binding and the final post still resolve the current root from the application in order. Use `npm run test:p55:balanced -- --timing` to inspect individual checks.

The initial pair also has two independent 120 ms limits on the spacing of AX replies and source timestamps. The balanced schedule stops as soon as either interval is known to have expired, before requesting further pixels or approval.

For a slow initial pair, opt into `staged:'paired'` with the same adaptive references and rebuild both macOS helpers. The complete post-capture checks for the first frame can serve once as the opening checks for the second. Both original clocks keep running during transfer and comparison. Each snap joins its own read-only permission probes before capture. The second frame still needs a separate validation.

Approval starts a new observation. In paired mode `arm` checks permission, process, window identity and compositor state and holds one pending request. Only the next `prime` for frame three can consume it. The helper activates the grant after a full, fresh AX and window check. The driver independently reads the control tree during this preflight. A failure on either side stops capture.

In `paired` mode, the helper offers its completed window check after frame three once as the preflight for frame four. The SDK can release the third observation independently. A failed or late preflight withdraws the pending dispatch before review. The writer requires both results and a live grant to request frame four. The helper checks the review image and repeats its window checks before posting. The original source timestamps still limit input to 120 ms from frame three and 60 ms from frame four.

To overlap the fourth exposure with the third driver check, explicitly select `staged:'overlap'` with the same adaptive references and rebuilt helpers. After the third image matches and the fourth preflight succeeds, `prefetch` returns only the frame number and original nanosecond timestamp. The pixels remain in the window helper. The writer can request `review` only after the driver and audit checks succeed and the grant is still live. The helper independently checks the reserved frame, the SDK verifies the timestamp and image, and a separate window check still precedes input. Any failure ends this attempt. Neither waiting nor consuming the reservation resets a clock. Run `npm run test:p511:overlap -- --timing` to inspect both stages.

On a validation scan the AX driver checks the current layout generation, bounds, application flags and ordered root children against the admitted observation before starting sibling queries. If the earlier tree contained a zoom group, a batch of four or five direct children can use three workers when the estimated longest chain still fits in three calls. Other batches retain the four-worker cap. The driver always uses the current handles and reads all required fields and action lists again. It joins all workers before the closing scan.

Paired captures limit contention when both helpers query the same AX service. For a bound zoom group and five children with estimated read counts of 3, 2, 2, 1 and 1, the driver uses two validation workers. The window helper independently uses two workers for a five-child post-capture batch with one action list. Each process still obtains and validates its own data. The review and final check retain their separate schedules.

In paired mode the SDK can start the third window preflight earlier by up to a quarter of the first frame’s measured window slack. This leaves more time for the release and dispatch journal writes. The accepted fourth preflight starts a separate permission probe. The helper waits for that probe before capture and verifies screen access again during the window check. At press time the helper starts a new input check in parallel with AX and joins both before checking compositor state. On these last two window scans a bound root with four or five distinct direct children can use one worker per child. Other window scans use up to three workers.

With `staged:'overlap'`, review and press each check the process and session, then read the display and CG window identity alongside the AX application catalog. Review may also query the pinned window. Press waits for the current catalog and display checks, resolves the sole live window and reads its current children. Both scans retain the focus, ordering, geometry, action and final compositor checks. For five direct children with one action list, each uses two sibling workers. Expiry of either source frame stops new AX work. In-flight queries still join and partial scans cannot authorize input.

On the first read after posting, AX can start up to 60 ms before the window check. The lead ends as soon as the read returns. A failed `onEffect` report may include `failure.at` (`dispatch`, `receipt`, `verification` or `confirmation`) and `failure.stage`. They locate the stop. A missing press reply leaves delivery unknown and must never trigger a second click. Compare `npm run test:p56:paired -- --timing` with `npm run test:p55:balanced -- --timing` or run `npm run test:p56:compare` for alternating positive cases.

Use `npm run test:p5:apps` for inventory only, `npm run test:p5:external` for the standalone offscreen AppKit process and the [dedicated acceptance protocol](../tests/background/p5/README.md) for Blender and Zed. Only the last test can establish behavior for a particular application build.

### macOS subroles and verification

In addition to the original controls without subroles, the driver accepts
`AXButton + AXUnknown`, `AXTextField + AXUnknown` and `AXCheckBox + AXToggle`.
It checks these pairs during discovery and before writing. A changed subrole
retires the reference. Secure fields, protected subtrees and window management
buttons remain excluded.

The application must expose an accessibility tree. Godot 4.7.2 supports
`--accessibility always` for its Project Manager. Freedive leaves this setting
to the user. A goal that was already satisfied can finish with zero dispatches.
Check the dispatch count, receipt and fresh readings when testing an action.

A verified `fill` confirms the field value. Godot 4.7.2's
[AX setter](https://github.com/godotengine/godot/blob/4.7.2-stable/scene/gui/line_edit.cpp#L1256-L1258)
calls `set_text()`. The [project list](https://github.com/godotengine/godot/blob/4.7.2-stable/editor/project_manager/project_manager.cpp#L1563-L1564)
listens for `text_changed`. Check the list separately before claiming that a
filter took effect. Do not replay a write to trigger filtering.

<a id="result-en"></a>

### Verify a result region

Build the macOS helper and SDK from the same sources. The Windows driver
still supports control-only checks. Missing region support blocks an explicit
region goal. Call `session.inspectRegions(window, authorize)` to bind a window
and inspect names, roles, completeness, counts and known selection counts.
Ordinary inspection does not request regions. Raw values stay in the trusted
driver and host. A region reference cannot be used for a write.

Add `result` to a fill or check to require both conditions. Choose one of
`expect`, `expectAll` or `result` for a press. The [examples above](#result-zh) show a filtered
list. A result uses a role (`list`, `table`, `text`), an exact label, a test
and a value. An empty label requires a single unnamed region of that role.

`expectAll` binds two or three distinct checkbox outcomes to one button.
All must match on two consecutive reads. A changed baseline during approval,
a replacement or a withdrawn result stops progress. The host uses ordinary
control reads and the same five-read budget as region verification. The
`indicators` field of an effect report contains counts only. Set `requirePress`
to require a verified press during this run. A preexisting result blocks the
task when no change could be demonstrated.

- `filter` requires a fill with the same query. The baseline must contain
  both hits and misses. The observed rows must exactly match the multiset of
  original hits, using normalized case-insensitive substring matching.
- `equals` checks a single exact item. `contains` checks a literal substring.
- `selected` requires a single selected row and a unique exact name.

At most 64 regions, 128 items per region, 512 UTF-16 units per item and
65,536 units overall including labels are supported. A truncated or protected
region cannot establish success. Completeness depends on the app's AX tree.
The host asks for two consecutive stable readings in up to five polls with
delays of 0, 35, 85, 150 and 200 ms plus device time. It rechecks pinned
evidence before dependent writes and after completion approval.

`onEffect` reports an action, step, read count, verdict and optional anonymous
change counts. A verdict of `partial`, `ineffective` or `unknown` stops the
sequence. Only `success` verifies the write. No action is reported for a
pre-existing match. The existing audit phases can include the observed verdict.

Use `createEffectLearning()` from `@freedive/core/desktop` as the optional
`learning` handle. Share a handle only within one trusted app, document and
build. `predict(action)` aggregates action and result shapes across input
values. It needs three agreeing sessions, counts at most one vote per session
and withdraws after contradictory evidence. Only stable observations with a
successful final audit can teach. History is capped at 256 keys and 32 samples
per key. `clear()` also invalidates pending samples. The bundled hosts limit
memory to one grant. Predictions cannot approve, dispatch or verify actions.

`createEffectLearning()` starts each action at 30 minutes. After four
and eight agreeing outcomes, new votes get 60 and 90 minutes. A conflict
reduces that interval to 15 minutes. A further conflict during recovery
reduces it to 7.5 minutes. Use `halfLifeMs(action)` for the current setting.
To tune the base, use `createEffectLearning({halfLifeMs, adaptive:true})`.
Passing only `halfLifeMs` keeps it fixed. Old votes retain their own intervals.

Votes age from readback. Up to eight recent votes must carry total weight
of at least 1.5, and the last independent vote must be younger than its
own half-life. Votes age out after four half-lives. Repeating an action in
the same session never refreshes its vote. After a contradiction, three
consecutive agreeing sessions with sufficient weight can restore the
prediction. `confidence(action)` measures current evidence strength and
returns zero on abstention. `count()` includes earlier accepted votes
that have since expired.

On macOS with an installed Godot 4.7.2, build the SDK and run
`node tests/background/godot/verify.mjs --isolated` for the opt-in headless
test. It exercises real widgets through a fixture transport. Explicit signals
create controlled changes. A wrong remaining row, a transient match and a
list reset during the next approval must all prevent a second write.
This does not test cross-process AX or the
graphical Project Manager.

On macOS with existing Accessibility permission, `npm run test:sdk:ax` uses
a transparent, nonactivating AppKit child. It declares the standard window
subrole for the positive cases and keeps a dialog as a negative control.
The test checks actual AX operations against callbacks and final app state.
It includes the three subrole pairs, a subrole change during approval,
protected controls, refusal, ineffective presses, altered text, replacement
controls, user edits and a new sheet. The test uses no real model or human approvals.

On an isolated, unlocked macOS desktop, `npm run test:p15:ax` runs the SDK,
natural language host and GUI backend tests in sequence. Each first verifies
a positive window and text field without writing. The test compares filter and
table selection results with the child's own state, including wrong rows and
lost evidence during approval. A failed session or AX trust preflight prints
`BLOCKED` and exits with code 2 before launching the next child.

Windows compilation and live UIA validation remain pending. This preview does
not switch windows, expand menus, send keys or dispatch by screen coordinates.
