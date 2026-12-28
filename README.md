<p align="center">
  <img src="artwork/freedive.png" alt="Freedive" width="520">
</p>
<p align="center"><strong>在当前窗口提问，让 AI 逐步操作，每一步由你确认。</strong></p>
<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/NEXT.md#zh">在 NEXT 中安装</a> · <a href="#start">克隆与构建</a> · <a href="docs/STATUS.md#zh">进度与已知问题</a> · <a href="https://github.com/Yuzu482/freedive/issues/new/choose">提交 Issue</a> · <a href="#join">参与测试与开发</a>
</p>
<p align="center">
  <img src="https://img.shields.io/badge/status-dev%20only-d97706?style=flat-square" alt="开发与测试">
  <img src="https://img.shields.io/badge/version-0.1.0--preview.2-2563eb?style=flat-square" alt="版本">
  <img src="https://img.shields.io/badge/platform-macOS%20(Apple%20Silicon)%20%7C%20Windows%20(exp)-475569?style=flat-square" alt="支持平台">
  <img src="https://img.shields.io/badge/node-24.24.0-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js">
  <a href="https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml"><img src="https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml/badge.svg?branch=main" alt="桌面构建与测试"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" alt="MIT 许可证"></a>
  <a href="https://github.com/Yuzu482/freedive/issues"><img src="https://img.shields.io/badge/help%20wanted-feedback%20%26%20testers-0d9488?style=flat-square" alt="招募反馈与测试"></a>
  <a href="https://up-for-grabs.net/#/filters?tags=accessibility"><img src="https://img.shields.io/badge/Up%20For%20Grabs-help%20wanted-2563eb?style=flat-square" alt="Up For Grabs · help wanted"></a>
  <a href="https://www.codetriage.com/Yuzu482/freedive?view=issues"><img src="https://www.codetriage.com/yuzu482/freedive/badges/users.svg" alt="CodeTriage · 协作者"></a>
</p>

> [!IMPORTANT]
> **仅供开发测试，暂不提供 Release 或预编译安装包。** 可从 NEXT 安装 GitHub 源码，或克隆 `main` 自行构建。

Freedive 是一款基于 **DSH NEXT** 与 **DeepSeek Flash** 的中文桌面助手。按下快捷键，即可查询当前窗口的控件状态，或让它按指令代为操作。每次修改前，面板会先列出目标控件与具体动作供你确认；执行完成后，Freedive 会重新读取窗口状态以核对结果。

<p align="center">
  <picture>
    <source media="(max-width: 640px) and (prefers-reduced-motion: reduce)" srcset="docs/freedive-glass-mobile.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/freedive-glass.png">
    <source media="(max-width: 640px)" srcset="docs/freedive-glass-mobile.gif">
    <img src="docs/freedive-glass.gif" width="100%" alt="macOS 和 Windows 液态玻璃面板从唤醒、分析控件到请求批准勾选「网格」">
  </picture>
  <br><strong>液态玻璃面板</strong> · 分析控件时，蓝色光束沿边缘移动。等待你确认时，光束停下。
  <br><sub>动图使用原生面板的离屏画面，时长仅供演示。查看输入面板 · <a href="docs/resident-ready.png">macOS</a> · <a href="docs/resident-windows-ready.png">Windows</a></sub>
</p>

**第一步多久生效？** 在 macOS 固定布局、自动应答审批的 21 组复选框配对任务中，原版 NEXT 与 Freedive 双引擎的首步中位数分别为 **4.36 秒和 1.51 秒**，整轮返回中位数分别为 **11.31 秒和 4.31 秒**。按这 21 组累计，整轮耗时减少了 **61%**。[查看数据和 3 次窗口重排失败案例](docs/live-ax-comparison.md)

**不授予桌面权限也能帮忙测试。** 克隆后用 Node.js 24.24.0 运行 `node experiments/try.mjs`，看看主采集线程暂停时会漏掉多少帧。这个独立实验使用合成画面，无需安装依赖、登录 NEXT 或调用模型。[运行方法](experiments/README.md#zh) · [分享测试结果](https://github.com/Yuzu482/freedive/issues/8) · [反馈回放问题](https://github.com/Yuzu482/freedive/issues/new?template=offline.md)

## 在 NEXT 中试用

打开 **DSH NEXT 2.0.29-next → 插件 → 添加插件 → 安装第三方插件**，粘贴 `https://github.com/Yuzu482/freedive`。确认安装后，检查插件开关是否开启，等待首次本机编译完成。按 **Control + Option + 空格**（Windows 用 **Ctrl + Alt + 空格**）唤醒，无需另开终端。

安装需要 Git 和 GitHub 连接。Mac 需要 Apple Silicon 和 Xcode 命令行工具，Windows x64 需要 .NET Framework 4.8，仍处于实验阶段。提交任务会把相关控件摘要交给 DeepSeek Flash。请先阅读[权限、数据与启动自检](docs/NEXT.md#zh)。

<a id="start"></a>

## 克隆与构建

请先准备 **Git**、**Node.js 24.24.0**（含 npm）以及 **DSH NEXT 2.0.29-next**。执行真实任务前需先登录 NEXT；Freedive 会独立运行，不会修改 NEXT 的安装目录。

```sh
git clone --branch main https://github.com/Yuzu482/freedive.git freedive
cd freedive
npm ci --include=dev
```

| 平台 | 环境要求 | 构建命令 | 唤起快捷键 |
| --- | --- | --- | --- |
| macOS · Apple Silicon | Xcode、Swift、辅助功能权限 | `npm run build:freedive` | Control + Option + 空格 |
| Windows · x64 实验性 | .NET Framework 4.8（尚未实机验收） | `npm run build:windows` | Ctrl + Alt + 空格 |

构建完成后，先运行自检，再启动练习窗口。若 Windows PowerShell 限制了脚本执行策略，请将 `npm` 替换为 `npm.cmd`。

```sh
npm run freedive -- --check
npm run freedive -- --practice
```

> [!IMPORTANT]
> 即使是只读任务，也会将你的问题、应用名称、窗口标题及相关控件摘要发送至真实模型，并可能消耗账号额度。使用时请避开密码、支付及私人通信等敏感窗口。

### 练习：批准第一步，拒绝第二步

1. 在「显示选项」窗口唤起助手，选择「只读」（Windows 默认选中），输入 `哪些复选框已勾选？`，点「开始」。
2. 确认「网格」和「标尺」均未勾选后，切换到「逐步确认」，输入 `勾选 网格 和 标尺`，点「开始」。先**允许**勾选「网格」，再**拒绝**勾选「标尺」。
3. 回到练习窗口，检查是否只有「网格」被勾选。关闭练习窗口后，运行 `npm run freedive` 进入普通模式。

<p align="center">
  <a href="docs/resident-approval.png"><img src="docs/resident-approval.png" width="48%" alt="macOS 单次审批面板，确认勾选「网格」"></a>
  <a href="docs/resident-windows-approval.png"><img src="docs/resident-windows-approval.png" width="48%" alt="Windows 单次审批面板，确认勾选「网格」"></a>
  <br><sub>左为 macOS，右为 Windows。点「允许这一次」只会批准勾选「网格」，「标尺」会单独询问。</sub>
</p>

随时可按 <kbd>Esc</kbd> 或再次按下唤起快捷键以中止后续步骤。**已派发的操作不会自动撤销**；若执行结果不明确，请先检查目标应用状态，再决定是否重试。

<a id="examples"></a>

## 指令示例

使用时，请将示例中的名称替换为目标界面上显示的控件全名。macOS 与 Windows 均支持基础查询、切换复选框、点击普通按钮以及填写空白普通输入框；macOS 端额外支持部分菜单、弹窗、滚动、查找和跨应用传值。

| 目标 | 示例指令 |
| --- | --- |
| 填写空白输入框 | `在 标题 中输入“春日计划”` |
| 按指定顺序操作 | `流程：点击 大纲；勾选 已阅` |
| 由模型观察后逐步选择操作 | `自主：展开大纲，并把这份内容标为已阅。` |
| 向下滚动 | `在 Pages 向下滚动 2 格` |
| 将当前窗口标题填入另一应用 | `流程：@org.example.Editor「草稿」传递窗口标题到 标题` |

跨应用操作时，请将示例中的窗口标记替换为目标面板显示的实际标识。传递内容、切换窗口和写入操作均需分别确认。目前后台测试虽使用真实应用进程，但前台切换仍由测试适配器模拟，尚未完成真实前台切换验收。

<details>
<summary>哪些结果需要人工核对？</summary>

自绘画布、游戏画面或缺少辅助功能标签的控件可能无法被识别。此外，界面变化仅能说明窗口状态发生了改变；涉及保存、发送或付款等关键操作时，请务必在目标服务中核对最终结果。

命令行版的本地会话与审计记录保存在 `.build/freedive/`，插件版保存在 NEXT 主目录的 `freedive/sessions/`。反馈问题时，请仅提供脱敏后的指令、平台信息与错误提示，切勿上传原始记录。

</details>

<a id="join"></a>

## 参与测试与开发

在 [Up For Grabs](https://up-for-grabs.net/#/filters?tags=accessibility) 中按项目名查找 `Freedive`，挑选标有 `help wanted` 的任务。也可以在 [CodeTriage](https://www.codetriage.com/Yuzu482/freedive?view=issues) 浏览待处理的 Issue。

如果你遇到问题，欢迎[提交 Issue](https://github.com/Yuzu482/freedive/issues/new/choose)。写下你做了什么、预期结果和实际现象就能帮到我们。请隐去凭据、个人路径和会话日志。若使用了 AI 辅助整理，请注明工具和用途。

| 你手头有 | 可以试一件事 |
| --- | --- |
| Git 和 Node.js | [对比备用时钟启用前后的连续漏采](https://github.com/Yuzu482/freedive/issues/8) |
| Windows x64 | [在练习窗口分别批准和拒绝操作](https://github.com/Yuzu482/freedive/issues/1) |
| Apple Silicon Mac | [检查切换窗口后旧操作是否失效](https://github.com/Yuzu482/freedive/issues/2) |
| 想提交第一个 PR | [用模拟快照补充 Windows UIA 控件映射测试](https://github.com/Yuzu482/freedive/issues/4) |

**[进度、已知问题与协作方式](docs/STATUS.md#zh)** · [贡献指南](CONTRIBUTING.md)

<a id="docs"></a>

## 文档

[macOS 指南](docs/resident.md) · [Windows 排查](docs/windows.md) · [进度与测试范围](docs/STATUS.md#zh) · [离线验证](formal/README.md) · [ASCII 标志](artwork/freedive.txt)

## 许可证

Freedive 采用 [MIT 许可证](LICENSE)。
