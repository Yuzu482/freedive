# Freedive Windows x64 开发版

适用于有交互桌面的 Windows x64。需要 .NET Framework 4.8（含 WPF 与 WinForms）、x64 Node.js 24.24.0 或 26.15.0、npm 和已有登录的 Windows x64 版 DSH NEXT 2.0.29-next。使用与目标应用相同的普通用户权限。请克隆到个人目录，避免共享目录。

## 构建和启动

使用 NEXT 内置 Node 的插件版见[插件使用说明](NEXT.md#zh)。以下为命令行开发流程，请先按[首页说明](../README.md#start)克隆 main 分支。

在克隆后的新目录打开 PowerShell，依次运行以下命令。npm ci 根据锁文件重建当前目录的依赖，请勿在其他正在使用的项目目录运行。

```powershell
npm.cmd ci --include=dev
npm.cmd run build:windows
node --test tests/windows.test.mjs
npm.cmd run freedive -- --check
```

构建脚本调用系统 .NET Framework 的 x64 csc.exe，生成 native/.build/windows/Freedive.exe 并检查面板协议版本。不要直接双击这个内部助手。启动自检验证独立宿主、驱动和 PTC 绑定，不提交模型任务，也不验证账号、真实 UIA 操作或用户权限。

如果找不到 NEXT，在同一 PowerShell 窗口指定**可信的本机安装目录**，再运行自检和练习命令。路径须指向同时含 app.asar 和 app.asar.unpacked 的 resources 文件夹。

```powershell
$env:FREEDIVE_NEXT_RESOURCES = 'D:\Apps\DSH NEXT\resources'
npm.cmd run freedive -- --check
npm.cmd run freedive -- --practice
```

默认尝试 Program Files 和当前用户 LocalAppData 下的 Programs 目录中的 DSH NEXT。若版本、JavaScript 文件清单或 Windows 原生文件摘要不符，启动会停止。不要关闭校验或下载来历不明的 DLL。

## 第一次试用

1. 双击 Freedive-Practice.cmd，或运行上面的练习命令。在「显示选项」窗口按 **Ctrl + Alt + 空格**。核对面板标题。只有本次创建的练习进程可以成为目标。
2. 默认只读，输入「哪些复选框已勾选？」并点开始。任务和相关控件摘要会发送给真实 DeepSeek Flash，可能产生用量。避免敏感内容。
3. 选中「逐步确认」，输入「勾选 网格」。先拒绝一次，检查网格未变化。重新开始后仅允许一次，核对实际勾选状态和面板回读。可再试「在 标题 中输入“春日计划”」。只允许空白普通编辑框。
4. 用「停止」中断后续步骤。Esc 或再次按热键收起面板、撤销本轮窗口授权。已派发操作不会自动撤销。关闭练习窗口结束练习。正常模式使用 Freedive.cmd。终端按 Ctrl+C 退出。
5. 只在可撤销的测试窗口尝试「流程：勾选 网格；勾选 标尺」等同窗口任务。切到第三个窗口、关闭目标、修改标题、原生观察中断或发生身份冲突时，应停止并重新唤醒。

## 边界与验收

- 沿用 DSH 0.3.0-rc.3、轻量 PTC、独立 Agent、逐次审批和审计。会话留在 .build/freedive，按敏感数据保管。驱动从已有 NEXT 中按版本和摘要校验后暂存，不修改安装目录。Windows 文件权限由所在目录 ACL 决定。
- NEXT 负责控件采集和执行。UIA 助手只检查窗口与控件，订阅结构和属性变化，每 80 毫秒检查前台，极短的切换可能漏检。面板自身可以获得焦点。审批前后核对唯一控件名、位置、运行时身份及 Toggle、Invoke 或 Value 模式。不确定时停止，不退回到全局鼠标键盘。
- 当前只开放读取、具名复选框、普通按钮和空白普通编辑框，以及基于它们的同窗口任务。部分按钮点击即使生效也可能没有可核验证据。暂未开放菜单、弹窗专用动作、滚动、快捷键代按、跨应用传递、提前执行、画布和提权窗口。
- Windows x64 CI 已通过锁文件安装、类型检查、离线测试（部分用例跳过）、原生编译、面板版本自检，并在原版 NEXT 2.0.29-next 便携版中通过本地源码包安装、启动自检和卸载。账号、快捷键唤醒、真实 UIA 操作与审计仍需在 Windows 机器验收。仓库不提供预编译 EXE、NEXT、模型凭据或依赖目录。
