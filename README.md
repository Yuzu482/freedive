<p align="center">
  <img src="artwork/freedive.png" alt="Freedive" width="520">
</p>
<p align="center"><strong>在当前窗口提问，让 AI 逐步操作，每一步由你确认。</strong></p>
<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="#start">克隆与构建</a> · <a href="docs/STATUS.md#zh">进度与已知问题</a> · <a href="https://github.com/Yuzu482/freedive/issues/new/choose">提交 Issue</a> · <a href="#join">寻找协作者</a>
</p>

> [!IMPORTANT]
> **仅供开发与测试，目前不提供 Release 或预编译安装包。** 请通过 Git 克隆本仓库的 `main` 分支，在本地构建。

Freedive 是基于 **DSH NEXT** 和 **DeepSeek Flash** 的中文桌面助手。按下快捷键，就能询问当前窗口的控件状态，或让它按你的要求操作。每次修改前，面板会列出目标和动作。执行后，Freedive 会重新读取窗口，核对结果。

<p align="center">
  <img src="docs/resident-ready.png" width="48%" alt="练习窗口的任务输入面板">
  <img src="docs/resident-approval.png" width="48%" alt="示例编辑器的单次审批面板">
  <br><sub>macOS 面板预览 · 左侧选择只读或逐步确认，右侧核对一次具体操作</sub>
</p>

<a id="start"></a>

## 从源码开始

准备 Git、Node.js 24.24.0（含 npm）和 DSH NEXT 2.0.29-next。运行真实任务前请登录 NEXT。Freedive 独立运行，不修改 NEXT 安装目录。

```sh
git clone --branch main https://github.com/Yuzu482/freedive.git freedive
cd freedive
npm ci --include=dev
```

| 平台 | 构建条件 | 执行对应的一条命令 | 唤醒快捷键 |
| --- | --- | --- | --- |
| macOS · Apple Silicon | Xcode、Swift、辅助功能权限 | `npm run build:freedive` | Control + Option + 空格 |
| Windows · x64 实验性 | .NET Framework 4.8，尚未实机验收 | `npm run build:windows` | Ctrl + Alt + 空格 |

构建后先自检，再启动练习窗口。Windows PowerShell 如果限制脚本执行，请用 `npm.cmd` 替代 `npm`。

```sh
npm run freedive -- --check
npm run freedive -- --practice
```

> [!IMPORTANT]
> 只读任务也会将问题、应用名、窗口标题和相关控件摘要发给真实模型，可能消耗账号额度。请避开密码、支付和私人通信窗口。

### 练习：批准第一步，拒绝第二步

1. 在「显示选项」窗口唤醒助手。选择「只读」，Windows 上保持「逐步确认」未勾选。输入 `哪些复选框已勾选？`，点「开始」。
2. 确认两项都未勾选后，选择「逐步确认」，输入 `勾选 网格 和 标尺`。批准勾选「网格」，拒绝勾选「标尺」。
3. 对照窗口检查结果。只有「网格」应被勾选。结束练习后，关闭练习窗口，运行 `npm run freedive` 进入普通模式。

按 <kbd>Esc</kbd> 或再次按唤醒快捷键可停止后续步骤。**已经派发的操作不会自动撤销。** 结果不明确时，请先检查应用再决定是否重试。

<a id="examples"></a>

## 指令示例

用界面上的控件全名替换示例名称。两端的基础操作包括查询、切换复选框、点击普通按钮和填写空白普通输入框。macOS 还支持部分菜单、弹窗、滚动、查找及跨应用传值。

| 目标 | 示例指令 |
| --- | --- |
| 填写空白输入框 | `在 标题 中输入“春日计划”` |
| 按指定顺序操作 | `流程：点击 大纲；勾选 已阅` |
| 让模型观察后逐步选择操作 | `自主：展开大纲，并把这份内容标为已阅。` |
| 向下滚动 | `在 Pages 向下滚动 2 格` |
| 把当前窗口标题填入另一应用 | `流程：@org.example.Editor「草稿」传递窗口标题到 标题` |

跨应用时，请换成目标面板显示的真实窗口标记。传递内容、切换窗口和写入分别确认。后台测试使用真实应用进程，前台切换由测试适配器模拟，尚未完成真实前台切换验收。

<details>
<summary>哪些结果需要人工核对？</summary>

自绘画布、游戏画面或没有辅助功能标签的控件可能无法识别。界面变化只能证明窗口状态发生改变。涉及保存、发送或付款，请在目标服务中核对最终结果。

本地会话和审计记录位于 `.build/freedive/`。反馈问题时请只提供脱敏后的指令、平台和错误提示。

</details>

<a id="join"></a>

## 恳请反馈，也在寻找协作者

如果你已经 clone 或 pull 了代码，**很希望你能[开一个 Issue](https://github.com/Yuzu482/freedive/issues/new/choose)**。装到哪一步卡住了，哪次操作等得太久，或哪个应用顺利跑通了，都值得记录。哪怕只试了一条指令，也不需要先找到原因。

我们尤其需要能在 **Windows 实机验证 UIA**、复现 **macOS 窗口切换问题**，或愿意改进首次使用说明的协作者。可以先在[已有 Issue](https://github.com/Yuzu482/freedive/issues) 下认领，也可以直接提出想做的方向。

**[进度、已知问题与协作方式](docs/STATUS.md#zh)**

<a id="docs"></a>

## 文档

[macOS 指南](docs/resident.md) · [Windows 排查](docs/windows.md) · [进度与测试范围](docs/STATUS.md#zh) · [离线验证](formal/README.md) · [ASCII 标志](artwork/freedive.txt)

## 许可证

Freedive 采用 [MIT 许可证](LICENSE)。
