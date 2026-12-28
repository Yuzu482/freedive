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

### 单窗口终端里的顺序建议

默认关闭。提交 `:memory on` 后，可明确指定两个复选框的操作顺序，例如 `先勾选标尺，然后勾选网格`。要在同一会话中恢复初态，可用 `先取消勾选标尺，然后取消勾选网格`。各执行两遍，逐步批准并完成核验，再试 `目标：网格已勾选；标尺已勾选`。建议只调整并列复选框的首项。终端仍要求每次输入当次的四位确认码，回车只拒绝本次，带顺序建议的审批可以输入 `:correct` 拒绝并撤回建议。

`:memory off` 关闭并清除顺序经验。`:forget` 和 `:forget-all` 都清除本次授权中的顺序、路线、依赖及操作经验，保留开关状态。关闭终端会话即清除。跨窗终端不接受这些命令。需要在新的授权会话中使用顺序建议时，可在 [SDK](../packages/core/README.md#optional-order-preferences) 提供可信的应用、版本和用户范围。

<a id="workflow-zh"></a>

## 连续操作多个窗口

构建驱动后运行 `npm run desktop -- --workflow --driver "$PWD/.build/freedive-driver/FreediveDriver"`。Windows 使用上面的 PowerShell 驱动路径。依次输入每段 PID 和目标，在下一次询问 PID 时留空开始。最多 16 段，支持重复使用同一 PID。此模式只用本地解析。图形应用请看[跨窗口接续](desktop-gui.md#workflow-zh)。

每次重新允许读取窗口目录、选择目标、授权读取控件，并逐步审批。上一段确认完成并关闭后，下一段才能读取新窗口。出现拒绝、异常弹层、同名歧义、撤权或无法核验时停止。已核验计数保留，初态已满足不增加写入。Ctrl+C 不能撤销已派发的操作。

在程序里用 [`createDesktopWorkflow`](../packages/core/README.md#multi-window-workflows)。前台切换策略由宿主提供，SDK 不自动跟随焦点。等待模型与审批时默认每次读完再等 150 毫秒复查，可通过事件通知提前触发。局部变化只在已授权控件和已请求的核验范围内可见。极短的中间状态可能未被采到。

## 指令边界

| 目标 | 可用示例 | 宿主行为 |
| --- | --- | --- |
| 多选 | 请把网格和标尺都勾上 | 按完整名称和类型匹配，不会选中“网格颜色” |
| 取消 | Uncheck Grid | 已经取消时跳过写入 |
| 填写 | 在标题中输入“海风” | 仅填空白普通文本框，保留引号内原文 |
| 按钮 | 点击预览并核验预览状态已勾选 | 按另一个复选框的独立回读判断是否生效 |
| 一次点击，核验多项 | 必须点击「应用布局」并核验「网格」已勾选且「标尺」已勾选 | 在全新的离线练习中，点一次按钮，同时核对两个结果 |
| 筛选 | 在「Filter Projects」中输入“FD-QA-27”并筛选「Projects」 | 检查输入框和名为 Projects 的列表或表格 |
| 文本结果 | 点击「Inspector」并核验「Sidebar」等于“Open” | 读取有独立名称的静态文本，也支持“包含” |
| 选中结果 | 点击「Inspect」并核验「Sections」已选中“Details” | 检查列表或表格唯一选中的行 |
| 连续操作 | Click Outline, then check Reviewed, then type "Blue" into Caption | 前一组达到目标后才开放后一组 |
| 展开后继续 | 点击高级，然后勾选注释，然后在说明中输入“海风” | 在练习窗口中核验「高级 已启用」，再等待「注释」和「说明」出现 |

<a id="p7-zh"></a>

### 直接说出期望的状态

在新练习中输入「我想显示网格和标尺，再把标题设为“海风”」。Freedive 会先检查两项开关，跳过已经勾选的项目。两项都满足后才会提议填标题。也可以说 `Turn on the grid and rulers, then set the title to "海风"`。如果文本框已有别的内容，原文会保留，任务会停止。

这类说法用于当前授权窗口里可见的复选框和普通文本框。匹配时保留完整名称，可以识别常见角色后缀、快捷键标记和少量中英文别名，例如“行号”和 `Line Numbers`。不会根据位置、部分字串或是否可用来猜测重名目标。

如果“网格”同时匹配 `Grid` 和 `显示网格`，请核对名称后重新输入 `勾选「Grid」`。引号内的名称要求精确匹配。同名控件仍需先在界面内区分。澄清后的指令重新读取窗口并请求审批。任何一步的旧批准都不能带到另一项操作上。

匹配过程在本地运行。按钮的独立结果、菜单路径、筛选和下文的目标模式仍按各自的明确语法处理。开发者可用 `npm run test:sdk` 离线复测。macOS 的 `npm run test:p7:ax` 另需辅助功能权限，仅使用自建的不可激活测试窗口。审批由脚本回答。

<a id="p2-zh"></a>

**macOS 直接指令**　请用同一份源码构建驱动和 SDK。以下示例需要所选窗口真实提供相应的控件。内存练习没有这些控件。

| 用途 | 指令 | 执行条件 |
| --- | --- | --- |
| 多行文本区 | `在 Editor 中输入“Blue\nSea”` | 只填空白编辑区。多行输入用 `\n` 换行，用 `\\` 表示一个反斜杠。普通单行框保留原串 |
| 单选 | `选择单选按钮 Red` | 必须能读到选中状态 |
| 标签页 | `选择标签页 Details` | 目标提供 `AXTabButton` 子角色和可核验的选中状态 |
| 下拉框 | `在 Size 中选择“150”` | 仅支持可枚举且可写的选项，不会自动展开菜单 |
| 出现核验 | `点击 Inspector 并核验 Sidebar 出现` | 核对一个同名静态文本区域从缺失变为可见。任意侧栏、图像或布局变化均不足以完成核验 |

上述选择只接受明确的角色和名称，不会从目标模式推断。要让动作实际发生，可用 `必须点击 Inspector 并核验 Sidebar 出现`。出现前必须能确证完整区域列表里没有同名项。出现后两次读取需要指向同一项，内容稳定。点击后如按钮本身消失或窗口切换，任务停止。

未明确按钮结果时，宿主只接受同名加 ` active`、` enabled`、` 已启用` 或前缀 `已启用` 的唯一复选框。找不到时请明确给出结果控件。按钮核验只表明窗口状态达到预期，无法证明外部业务已经成功。

如果一次操作同时影响多个选项，可以给同一个按钮写两到三个条件，每项都要写明已勾选或未勾选。例如在测试窗口中使用 `必须点击「Reload」并核验「Web Optimized」未勾选且「Align A/V Start」已勾选`。宿主只向按钮发送一次操作，核验项不会被当作可写步骤。若有一项未生效，宿主会停止后续操作。

普通的“点击”以结果为准，所有条件已满足即可零写入完成。使用“必须点击”或 `Must click` 要求本轮实际派发并核验。若条件原已全部满足，宿主会阻止这条任务，提示换一个可以观察到变化的结果。它不会为制造变化而先修改选项。

后三种区域核验需要支持该协议的驱动。当前原生实现仅限 macOS。例中的名称是假设的窗口内容。请先用 `:regions` 查看可读取的区域名称、类型、完整性、行数和已知的选中数。普通 `:view` 和普通输入任务不会开启这项采集。明确指定区域时，宿主会在本地读取同一窗口内受限的列表、表格和静态文本。区域条目、草稿和本地核验条件不会添加到模型请求或审计。

例如，`Type "FD-QA-27" into Filter Projects` 只要求填入。若下一步依赖筛选结果，请写 `Filter Projects by "FD-QA-27" in Filter Projects, then check Reviewed`。只改了输入框会得到“部分生效”。结果不完整、身份改变或短暂出现后又撤回时，宿主停止后续操作。具体约束见[结果核验](desktop-driver.md#result-zh)。

<a id="p3-zh"></a>

### 选择菜单项与核验筛选

在 macOS 上重新构建同一版本的 SDK 和驱动。以下指令以应用已提供对应控件为前提，练习文档中没有这些控件。

| 指令 | 执行条件 |
| --- | --- |
| `选择窗口菜单「View」>「Guides」>「Grid」并核验「Grid active」已勾选` | 窗口内的菜单按钮在收起时也能读到完整路径，末项支持按下 |
| `选择菜单栏「View」>「Grid」并核验「Grid active」已勾选` | 目标应用已经在前台，授权窗口是主窗口且拥有焦点。审批导致失焦时停止 |
| `在「Filter Projects」中插入“FD-QA-27”并筛选「Projects」` | `:view` 显示可插入，`:regions` 里有完整列表或表格。核验原有匹配行的内容与重复次数 |

每条任务最多一条菜单路径，精确给出两到五级名称和独立的结果复选框。核对本地审批中的完整路径。结果已经满足时会跳过操作。Freedive 不会展开菜单、抢焦点或模拟快捷键。输入框能直接赋值，不代表支持插入。插入命令只尝试一次，输入值正确但列表未更新时停止，不能自动改用其他写入方式。更多限制见[驱动说明](desktop-driver.md#p3-zh)。

每段最多九步，每组最多三个并列复选框。后续分组的控件可暂时禁用。每轮重新解析当前窗口，保留控件身份与已核验进度。重排可以继续，目标替换、弹层、已验证状态回退或新歧义会停止。单段限定一个窗口。跨应用需要显式分段并逐窗授权，尚未覆盖任意开放式目标、需要展开的菜单、快捷键和纯像素画布操作。

<a id="goals-zh"></a>

### 只指定最终状态

在新练习中试试 `目标：注释已勾选`，或 `目标：在说明中输入“海风”`。开头的 `目标：` 表示允许宿主寻找入口。省略这个前缀的普通指令只会执行你明确写出的动作。

| 表达 | 目标 |
| --- | --- |
| `目标：勾选注释` 或 `我的目标是注释已勾选` | 让一个指定复选框处于选中状态 |
| `目标：注释未勾选` | 取消一个复选框的勾选 |
| `Goal: Type "Blue" into Caption` | 将本次提供的文字填入空白普通输入框 |
| `目标：注释已勾选；在说明中输入“海风”` | 两个目标共用「高级」，分别核验勾选和填字 |
| `Goals: Type "Blue" into Caption; Check Notes` | 若 Caption 暂时禁用，先尝试当前可用的 Notes，再检查 Caption |

在同一授权窗口内，可以指定一至六个复选框状态或普通输入框的目标值。英文单目标用 `Goal:`，多个用 `Goals:`。用中英文分号分隔，带引号的输入内容可以包含分号。同名重复、互相矛盾的目标、点击或筛选指令混入目标列表时会停止。需要固定先后顺序时使用普通指令。

可见目标直接绑定。对于缺失的目标，宿主按以下顺序查找入口。

1. 在当前窗口中复查同一授权下学过的路径。已经展开的上级入口仍须保持原有身份和状态。
2. 没有适用的示范时，寻找和目标全名对应的「显示」「展开」或 `Show`、`Expand` 按钮。最后才考虑唯一的「高级」或 `Advanced`。入口必须有独立可读的复选框标志。按钮名称不能证明点击没有副作用，请核对每一步提示。
3. 最多推断三次展开。若找不到入口，先明确示范一次，例如 `Click Palette then click Tools and verify Expanded is checked then check Notes`。当时尚未出现的目标必须由相邻的已核验按钮逐级展开。完成审批和最终审计成功后，下一次才可用 `Goal: Check Notes` 尝试这条路径。示范中同时可见的控件、模型推断的步骤和失败任务不会用来学习入口。

宿主在可用路径中选择整组所需展开次数最少的唯一组合。两个目标都可通过「高级」找到时，入口和核验标志一致才会共用这次点击。两条同样短的路径若无法区分，则停止。所有目标共享三次展开和默认九次操作的上限。搜索最多检查 4096 次候选路径组合，超出后请拆分目标。

每次回读后，默认按目标书写顺序选择第一个当前可执行的步骤。宿主可以[根据先前观察到的关联](#unlock-zh)，优先请求能让其他目标变为可用的复选框操作。已经满足的目标会跳过，暂时禁用的控件可以等其他已请求的操作完成后再检查。若点击一次就同时满足了别的目标，派发和核验只计这一次。结束确认后，宿主会在同一窗口重新检查全部目标。中途拒绝会保留已生效的操作，再次提交会按当时的窗口状态重新核对。

审批期间入口和标志一同消失，或该入口下的目标全部自行出现时，旧审批失效。已验证展开但在等待结束时始终没见到后续控件，也可以寻找其他入口。多目标任务中，若用户在审批时已完成当前这一步，宿主会核对控件身份并跳过本次写入。这些情况共用**一次**重新规划机会，沿用本轮计时、已核验进度及动作上限，并写入 `replanned` 审计事件。先前的允许不能转交给新动作。拒绝、撤权、回执不明、证据撤回、重名和只出现部分目标都会阻止继续探路。

入口记忆仅保留在本地进程内，按窗口授权区分，最多 32 条。记录必要的按钮名、目标名与类型、标志名和期望状态。输入内容、控件引用、审批和原始任务不写入路径库。终端用 `:forget` 清除本次窗口的入口及操作经验。图形宿主释放窗口时清除。清除记忆不撤销已经派发的动作，也不删除审计。

<a id="unlock-zh"></a>

### 学习哪些控件会变为可用

在新练习窗口中依次尝试下面的任务，每条指令分别提交并完成审批。

1. 交替运行 `勾选自定义` 和 `取消勾选自定义` 两轮。「边距」两次都在勾选后变为可用。现在提交 `目标：在边距中输入“12”`，宿主会停止。它还无法排除定时刷新。
2. 运行 `勾选标尺`，再运行 `取消勾选标尺`。这次「边距」一直禁用。从相同起点操作不同控件，提供了一次对照。再提交单独填写「边距」的目标，宿主会显示观察到的差异，仍不会替你勾选「自定义」。
3. 提交 `目标：标尺已勾选；在边距中输入“12”；自定义已勾选`。这次你明确要求了三个目标。宿主先申请勾选「自定义」，在审批卡上解释原因，之后重新读取窗口。每次写入仍需单独审批和核验。

**什么情况下会调整顺序？** 同一窗口授权内，至少两次独立完成并通过审计的任务中，勾选或取消勾选同一个复选框后，原本可见且禁用的复选框或空白输入框变为可用。另一次任务从同样的界面状态出发，改动不同的复选框，其他控件保持不变。对照可以先发生。实际使用时只观察你本来就要求的操作，无需专门试点。普通指令始终保持原顺序。

宿主按控件名称、类型、启用与勾选状态、输入框是否为空匹配起点，允许控件遍历顺序和任务之间的引用不同。名称有歧义、控件集合变化或缺少对照时，保留原优先级。若确认初态已满足的过程中、首次写入前，或改动其他复选框后也观察到同一个目标启用，会对这个起点和目标停用建议。已核验的操作之后目标仍然禁用，也会撤回相关优先级。若定时器在对照任务之后才启动，或者应用行为改变却没有可见区别，仍可能排错顺序。

学习默认开启，复用已有读数，不主动尝试操作或请求模型。每份授权在内存中最多保留 64 条起点与目标记录，对照和反例随起点一起移除。终端输入 `:forget` 或在图形宿主中释放窗口可清除记录。SDK 可用 `learnPrerequisites: false` 关闭学习和排序。

**经验多久会失效？** 初始半衰期为 30 分钟。每份应用窗口授权内，同一起点中的不同目标分别积累证据。连续 4 次、8 次得到一致结果后，新观察的半衰期分别增至 60、90 分钟。遇到反例时降至 15 分钟，在恢复期间再次冲突时降至 7 分 30 秒。连续 4 次一致后先恢复到基准。旧记录保留原来的寿命，查看提示不会刷新记录。新应用或新授权从基准开始。

最多计算最近 8 次成功，每条记录满自身 4 个半衰期后失效。至少需要两次成功，总权重达到 1.5，还要有一次未满自身半衰期的独立对照。对照单独计时，反复操作目标无法延长它的寿命。若只有两次同时发生的初始成功和一次新鲜对照，约 12 分 27 秒后就会恢复原顺序。

审批卡显示提案时的证据强度，百分比只衡量当前观察对建议的支持程度，不能当作操作成功率。若等待审批或在队列中等待发送时，证据过期或预检发现起点变化，宿主以 `stale` 停止。重新提交才会生成新提案。已经发出的写入仍需回执和独立回读。

另一个操作也能启用目标，或目标自行启用时，宿主会立即撤回建议并按缩短后的半衰期冷却。再次冲突不能提前结束已有冷却期。冷却结束后要重新观察两次成功和一次对照。其他目标的经验仍可使用。若原操作已核验但没有使目标启用，会清除对应的成功记录。

稳定的应用能减少等待。若应用在空闲时悄悄改变，旧建议也可能保留更久。SDK 默认启用自适应。自选基准请传 `createRouteMemory({halfLifeMs, adaptive:true})`。仅指定 `halfLifeMs` 或传 `adaptive:false` 会采用固定半衰期。示范过的导航路径沿用原有规则。

**慢启用时会等多久？** 多目标任务完成一次已核验的复选框操作后，如果只剩一个已绑定但仍禁用的目标，宿主会等待 35 毫秒再读一次，每个任务最多一次。驱动耗时另计。这次读取用于决定能否继续执行，不计入学习。仍然禁用、身份改变、先前的结果被撤回或已取消时都会停止。正常可执行的任务和最初就没有可用动作的任务不会多读。

### 明确指定展开步骤

普通指令的首个操作和它的核验依据要能在当前窗口读到。若后面一组控件尚未出现，宿主仅允许在用户明确要求点击的按钮之后等待。整组名称和动作必须能唯一解析，目标和它们依赖的核验控件必须都还未出现。后续按钮也可以逐层展开，指令中需明确写出尚未出现的按钮的核验条件。例如 `Click Advanced then click Details and verify Expanded is checked then check Notes` 要求 Advanced 本身已有独立标志。

1. 审批卡提示当前按钮后有几个目标待出现。即使后续目标从未出现，这一次获批的点击仍可能生效。按钮结果已经满足时，宿主不会靠重复点击寻找缺失目标。
2. 宿主先核验按钮自身的结果。新控件的出现不能代替这项核验。同一按钮下的待出现目标要在两次连续的完整读取中保持身份与状态一致，才能进入候选。第一次可以复用按钮的回读。遇到重名、身份复用、用户已填写其他内容或已满足的状态被撤回，宿主会停止。
3. 正常观察后最多再读四次，依次等待 35、85、150、200 毫秒。470 毫秒是额外的定时等待预算，驱动耗时另计。等待过程不调用模型，也不再次点击。完全未出现会报告 `not-appeared`，仅出现一部分或未能稳定会报告 `unstable`。
4. 尚未确认的目标名称不会发给模型。每次写入仍要单独审批、复查和回读。停止或替换任务会撤销等待。被拒绝后可以查看 `:view` 并重新提交，宿主会按当时可读的状态重新判断。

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

- `npm run test:p9:ax` 在已授权的 macOS 会话中使用两个同名窗口和新的 SDK 会话，核验顺序示范、拒绝、纠正、清除与重新学习。仅自建的后台应用，使用脚本审批。
- `npm run test:p8:ax` 在已授权的 macOS 会话中创建两个透明、不可激活的测试应用及临时文档。通过原生 AX 读写它们，核对独立应用记录和审计。审批来自脚本。手动切窗信号是注入的，测试不接管系统焦点。

- `npm run test:sdk` 会在独立目录打包、离线安装并运行[宿主用例](../examples/sdk-agent/host.test.mjs)，不需要桌面权限。
- `npm run test:host:ax` 仅用于已获辅助功能权限的 macOS。测试只读写本次创建的透明、不可激活 AppKit 子窗口。覆盖本地中文指令、模拟双引擎英文指令、对话框、拒绝、无效果点击、错误文本、控件替换、用户先行输入和插入弹层。普通窗口角色由测试程序明确声明。真实 AX 回执和应用状态独立核对。模型响应与审批决定均由测试提供。

<a id="en"></a>

## Standalone desktop host

For the clickable app, see the [native GUI guide](desktop-gui.md#en). The commands below use the terminal.

In a single-window terminal, submit `:memory on` to enable [order preferences](../packages/core/README.md#optional-order-preferences) for the current grant. `:correct` rejects a hinted action and retracts the suggestion. Return alone refuses this action. Only the exact four-digit confirmation code can approve it. `:memory off` disables and clears order evidence. `:forget` and `:forget-all` both clear this session's order, route, prerequisite and effect evidence without changing the opt-in. Closing discards memory. The multi-window CLI keeps this feature off.

<a id="workflow-en"></a>

For a [multi-window task](../packages/core/README.md#multi-window-workflows), run
`npm run desktop -- --workflow --driver ABSOLUTE_PATH` after building the driver.
Enter a PID and goal for each of up to 16 stages. Leave the next PID blank to start.
This mode uses local parsing only. On every visit, approve listing titles, pick
one window, grant inspection, and confirm actions and completion. A stale view,
denial or uncertain effect stops the sequence. Earlier verified counts survive.
Ctrl+C cannot undo a dispatched write. See the [GUI equivalent](desktop-gui.md#workflow-en).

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

For two or three independent outcomes, join complete checkbox predicates with
`and`. Try `Must click Reload and verify Web Optimized is unchecked and Align A/V Start is checked`
in a suitable test window. The host presses one button. Both indicators must
match together on two consecutive reads. They cannot become separate writes.
Ordinary `Click` may finish without writing if all results already hold.
`Must click` requires a verified press in the current run and blocks when the
expected result already holds. Choose an observable change for that test.

The host rereads the supported controls before dispatch, keeps verified
progress, and stops on ambiguity, identity changes, rollback or a modal panel.

<a id="p7-en"></a>

### Describe the desired state

Try `Turn on the grid and rulers, then set the title to "海风"` in a fresh practice document. Repeating it as `我想显示网格和标尺，再把标题设为“海风”` requires only completion confirmation if the controls still match. A field containing different text stops the task and preserves the original.

This local grammar covers visible checkboxes and ordinary text fields in the granted window. It recognizes role suffixes, accelerator decorations and a small set of bilingual aliases such as 行号 and Line Numbers. If both Grid and 显示网格 match, inspect the names and resubmit `Check "Grid"` to request that exact spelling. Duplicate names require a unique target in the application. Control order, current values and enabled states cannot settle a tie.

Each new request uses fresh observations and approvals. Explicit button proofs, menu paths, filters and goal mode retain their own syntax. Run `npm run test:sdk` offline or `npm run test:p7:ax` for an opt-in macOS test with Accessibility permission, nonactivating fixture windows and scripted approvals.

<a id="goals-en"></a>

### Planning from final states

Try `Goal: 注释 is checked` or `Goal: Type "Sea breeze" into 说明` in a fresh
practice document. The prefix opts into navigation. Ordinary commands only
perform the actions you name. Use `Goal:` for one checkbox state or a
quoted value for an empty ordinary field. A visible target takes precedence.
If the goal already holds, only the final confirmation remains.

For two to six goals in one granted window, try
`Goals: Check 注释; Type "Sea breeze" into 说明`. Separate states with
semicolons outside quotes. A duplicate target, a contradiction, an explicit
button press or a filter in this list stops the request. Use an ordinary
command when the order matters.

For a hidden target, the host checks demonstrated paths
under the current grant. An already open parent must keep its identity and
state. Without a usable example, it looks for a matching `Show` or `Expand`
button, then a unique `Advanced` button. Chinese equivalents are supported.
Each entrance requires its own readable checkbox indicator. Inspect the
proposed press carefully. A label cannot guarantee a side-effect-free action.
Across all goals, the host selects the unique combination with the fewest
distinct presses. Sharing requires the same parent, button and indicator.
Ties stop the request. The limits are three inferred presses, nine actions
by default and 4,096 candidate extensions during each search.

At each observation, the first eligible step in request order normally takes
priority. A [learned prerequisite](#unlock-en) can move a requested checkbox
earlier. If Caption is disabled in `Goals: Type "Blue" into Caption; Check Notes`,
the host can check Notes first and then inspect Caption again. An already
satisfied state or a side effect does not count as an extra verified action.
Each write has its own approval. Declining a later action leaves earlier
changes in place. Final confirmation requires a fresh check of every goal.

To teach a route, try `Click Palette then click Tools and verify Expanded is checked then check Notes`
in a suitable window. Each verified press must reveal the next previously
absent step. Only a completed, audited demonstration can teach a later
`Goal: Check Notes`. Inferred presses and already visible peers never teach
a route. Up to 32 routes are held in memory with control names, types and
indicator conditions. Drafts, references and approvals do not enter that
table. Use `:forget` in the CLI to clear both route and effect memory.
Releasing the GUI window grant clears them as well. Audit records remain.

One change of path is permitted if the entrance and indicator disappear
during approval, all its targets appear directly, or a verified press leaves
all its dependent controls absent through the full wait. Completing the
pending edit on the same control during multi-goal review also retires
that approval and consumes this one replan. A `replanned` event
records this change. The task keeps its original time and action budgets.
The next proposal needs a fresh view and a new decision. Denial, revoked
access, uncertain writes, withdrawn evidence, ambiguous labels and partial
arrivals stop exploration.

<a id="unlock-en"></a>

### Learning when controls become available

In a fresh practice window, submit each command as a separate task.

1. Run `Check 自定义` and `Uncheck 自定义` twice each, alternating the two.
   Each check enables 边距. Submit `Goal: Type "12" into 边距`. The host
   stops. A timer could still explain both observations.
2. Run `Check 标尺` and `Uncheck 标尺`. 边距 stays disabled. Submit the same
   single goal again. The host explains the difference and leaves 自定义
   unchecked.
3. Submit `Goals: Check 标尺; Type "12" into 边距; Check 自定义`. Now all
   three goals are explicit. The first approval explains why 自定义 comes
   first. Each write still needs separate approval and verification.

**When does the order change?** Two separately completed and audited tasks
must show the same checkbox edit followed by a stable enablement of a
visible, disabled checkbox or empty field. Another task must start from
the same state, edit a different checkbox and leave the other controls
unchanged. This comparison can happen first. The host uses work you already
requested. Ordinary commands keep their original order.

Matching considers the control set, exact labels, roles, enabled and checked
flags, and whether each field is empty. Traversal order and references may
change between tasks. A missing comparison or an ambiguous or changed state
prevents promotion. If the target also becomes available before a write,
during confirmation of an already satisfied task or after another edit,
the host suppresses that suggestion for this starting state. A verified edit
that leaves its target disabled can retract a priority. A timer starting
after the comparison or an invisible change in app behavior can still
mislead the host.

Learning is on by default. It reuses existing reads and never requests
exploratory edits or model calls. Each grant holds up to 64 starting state
and target entries in memory. Eviction removes the whole state and its
counterexamples together. Use `:forget` or release the GUI window grant to
clear them. Set `learnPrerequisites: false` to disable learning and ranking.

**How long does evidence last?** Each app window grant starts at a
30-minute half-life. Targets in the same starting state adapt separately.
Four and eight agreeing outcomes extend new evidence to 60 and 90 minutes.
A contradiction cuts the interval to 15 minutes. Another during recovery
cuts it to 7.5 minutes. Four matches after a cut restore the base rate.
Previously recorded observations keep their own lifetimes.

The host weighs up to eight successes. Each expires after four of its own
half-lives. A suggestion requires two successes, a combined weight of at least
1.5 and a comparison younger than its own half-life. Comparisons age
independently of successes. With just two simultaneous initial
successes and a fresh comparison, the original order returns after about
12 minutes and 27 seconds. Reading a suggestion never refreshes it.

The percentage describes support for the proposal when it was made. It
does not estimate the probability of success. If support expires while
waiting for approval or the device queue, or preflight finds a different
starting state, the host stops with `stale`. Resubmit for a new proposal.
A write already sent still needs its receipt and independent readback.

A competing or independent enablement immediately withdraws the affected
suggestion. Two successes and a comparison must follow a cooldown of one
reduced half-life. A second conflict cannot shorten a running cooldown.
An ordinary verified miss erases earlier successes. Other targets keep
their evidence. Longer retention can save a wait in stable apps, but can
also prolong a mistaken suggestion after a silent change. SDK callers
can set a custom base with `createRouteMemory({halfLifeMs, adaptive:true})`.
Supplying only `halfLifeMs` or setting `adaptive:false` selects fixed
decay. Demonstrated navigation paths keep their existing rules.

**How long does the host wait?** In a multi-goal task, if only one bound
goal remains disabled after a verified checkbox edit, the host waits 35 ms
and reads once more, at most once per task. Driver time is additional.
This read is for execution only. A still-disabled target, replaced control,
withdrawn result or cancellation stops the task. Normal progress and an
initially blocked request incur no extra reads.

### Controls revealed by an explicit press

Try `Click 高级, then check 注释, then type "Sea breeze" into 说明` in practice.
The first action and its independent proof must be visible. The host can wait
for a later group if the user requested a preceding press, the instruction
has one interpretation, and every target and proof in that group is absent.
For a nested button, specify its own proof, as in
`Click Advanced then click Details and verify Expanded is checked then check Notes`.
Advanced still needs a readable indicator before the first press.

The approval shows the number of pending targets. A press can take effect
even if those targets never appear. The host verifies the press independently
and requires two consecutive, consistent observations of all the pending
controls for that button. Its readback can supply the first sample. After
the normal observation, at most four more reads are scheduled with waits of
35, 85, 150 and 200 ms. Driver time is additional. Waiting sends no provider
request and never repeats a click. The host reports `not-appeared` for a
complete absence and `unstable` for partial or unstable observations.

Each new action still needs approval, revalidation and readback. Pending
names stay out of provider requests until confirmed. A conflicting label,
reused identity, occupied field or withdrawn result stops the task. Stop or
replace the instruction to cancel discovery. After a denial, use `:view`
and resubmit to work from the current state.

For a macOS driver with [region verification](desktop-driver.md#result-en),
use `:regions` to discover names and counts without displaying row contents.
Examples assume these names exist in the selected window.

- `Filter Projects by "FD-QA-27" in Filter Projects, then check Reviewed` requires both the
  field and the filtered list or table. Plain `Type` checks the field alone.
- `Click Inspector and verify Sidebar equals "Open"` checks named static text.
  Use `contains` for a literal substring.
- `Click Inspect and verify Sections selected "Details"` requires exactly one selected row.

<a id="p2-en"></a>

On macOS, build the helper and SDK together. The following direct instructions require actual named controls in the authorized window. They are outside the in-memory practice document.

- `Type "Blue\nSea" into Editor` fills an empty writable text area. Only text areas interpret `\n` as a line break and `\\` as one backslash.
- `Select radio Red` and `Select tab Details` require a readable selection state and an explicit role.
- `Choose "150" from Size` requires writable, enumerated options. Freedive leaves menus closed.
- `Click Inspector and verify Sidebar appears` checks a newly visible named static text region. Use `Must click` to require an actual press. The region must be absent from a complete projection before dispatch and stable across two fresh reads afterwards. A layout change alone is insufficient. The original button and window must stay identifiable.

Selection steps need explicit instructions and are excluded from inferred navigation.

<a id="p3-en"></a>

### Menu paths and input events

Use matching macOS SDK and driver builds in a real authorized window.

- `Window menu View > Guides > Grid and verify Grid active is checked` targets a menu whose closed hierarchy is readable under a window control.
- `Menu bar View > Grid and verify Grid active is checked` requires the target app to be frontmost and the authorized window to be both main and focused. Losing focus during approval blocks execution.
- `Insert "FD-QA-27" into Filter Projects and filter Projects` requires an empty field with insertion support and a complete collection. The original matching rows must remain with the same multiplicity.

Review the full path in the local question. Specify one path per task, two to five exact segments and one independent checkbox. An already satisfied result skips the operation. Freedive leaves menus closed and never synthesizes keystrokes. An unchanged list stops the task even when the field contains the requested value. No fallback writes are attempted. See [driver limits](desktop-driver.md#p3-en).

Only explicit region requests read those additional values locally. Missing,
ambiguous or incomplete evidence blocks progress. The Windows helper has no
region support. A full receipt alone cannot validate the requested outcome.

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
