# Freedive × DSH NEXT

[简体中文](#zh) · [English](#en) · [GitHub](https://github.com/Yuzu482/freedive) · [Issues](https://github.com/Yuzu482/freedive/issues/new/choose)

<a id="zh"></a>

## 在 NEXT 里安装

这是仅供开发测试的源码版。安装和启用后，由当前本地 Profile 管理助手。日常使用无需另开终端。安装前请确认 NEXT 可以调用 Git 并访问 GitHub。请先停用其他 Profile 或命令行里正在运行的 Freedive。

| 环境 | 需要准备 | 默认快捷键 |
| --- | --- | --- |
| Apple Silicon Mac | DSH NEXT 2.0.29-next、Xcode 命令行工具或 Xcode、系统辅助功能权限 | Control + Option + 空格 |
| Windows x64 实验支持 | 同版 NEXT、.NET Framework 4.8 的 C# 编译器、WinForms 和 WPF、交互式桌面 | Ctrl + Alt + 空格 |

1. 在本机 NEXT 打开 **插件 → 添加插件 → 安装第三方插件**。在“包名或地址”中填入下方仓库地址。要固定版本，请在地址后加 `#` 和可信的完整提交 SHA。若当前市场目录已经收录，也可搜索 Freedive。先核对来源是 **Yuzu482/freedive**。
2. 确认安装。市场可能直接启用并开始编译。如果 **Freedive** 开关仍关闭，手动打开。若 NEXT 提示重启，请重启。包没有安装期脚本，不必全局放宽构建审批。首次启用会调用本机编译器准备原生助手，请稍候。编译器需要提前装好。
3. 在插件配置中保持 `mode` 为 `assistant`。若想先做启动自检，选择 `check`，查看 NEXT 日志里的 Freedive 状态，然后切回 `assistant`。自检使用空白凭据目录，不注册快捷键。macOS 可通过 `shortcut` 更换组合键。改动这两个设置会结束当前任务并重启助手。
4. 使用真实模型前，在 NEXT 登录。看到“快捷键已就绪”后，切到不含敏感信息的测试窗口，按上表快捷键。核对应用和窗口，选择“只读”，询问“哪些复选框已选中？”。随后可在可撤销的测试窗口试一次单项操作。修改前请逐项核对并决定是否批准。按 Esc 或再按快捷键可收起并停止后续步骤。已经发出的操作可能仍会生效，请先核实结果再重试。

```text
https://github.com/Yuzu482/freedive
```

### 权限、数据与退出

- 启用后，插件在本机启动 NEXT 附带的独立 Node 24.22.3、专用 Harness 0.3.0-rc.3 和原生面板。它读取已安装 NEXT 的运行库和原生驱动，不修改应用安装目录。安装由 NEXT 的包管理器处理，助手启动时无需从网上下载可执行文件。
- 唤醒前不主动读取前台窗口。唤醒时识别目标、监听焦点。提交任务后读取辅助功能数据，并将指令、应用与窗口名称、相关控件摘要交给 DeepSeek Flash。**只读查询也会发送这些内容并可能消耗账号额度。** 避免用于密码、付款、私密消息或其他敏感窗口。
- 助手使用当前 NEXT 主目录的账号配置。专用进程只收到必要的环境设置。窗口授权、逐项操作审批和回读仍由原有链路处理，启用插件不等于批准操作。
- 缓存在 NEXT 主目录的 `freedive/cache/`。会话和本地审计位于 `freedive/sessions/<Profile 标识>/`，与 NEXT 主对话分开，按敏感资料保管。停用或卸载会停止助手并释放快捷键，保留缓存和审计。完全退出 NEXT 后不再常驻。
- 未提供 npm 发布包、GitHub Release 或预编译助手。命令行开发和独立练习窗口见[源码指南](https://github.com/Yuzu482/freedive#start)。仓库中展示的是练习和审批示例，不含真实用户桌面。

### 没有响应时

若安装前出现 GitHub 连接超时，先检查 Git 和网络是否可用，再重试。原版 NEXT 会在下载前检查仓库连接，这一步失败时插件尚未运行。

请在 NEXT 日志中查找 `Freedive`。若正在准备，等待完成。若提示占用，先关闭另一份实例或更换快捷键。新版 macOS 面板会阻止同一登录会话下的两份 Freedive 使用相同组合。其他应用或旧版助手也可能响应同一组合，遇到这种情况请改用未占用的快捷键。若 macOS 提示缺少权限，请在“系统设置 → 隐私与安全性 → 辅助功能”核对实际请求方，再停用并重新启用。插件不会自行授予权限。若版本、编译器或缓存有问题，请检查上表要求。可在停用后将 `freedive/cache` 移到别处，再启用重建，保留 `sessions`。

本地验证覆盖 Apple Silicon Mac 上的安装、启停、自检、原生快捷键注册、配置切换和异常退出。Windows x64 CI 已在原版 NEXT 的空白配置中安装本地源码包、完成启动自检并卸载。Windows 的实际唤醒、授权与控件操作仍待人工验证。若发现问题，请在 [Issue](https://github.com/Yuzu482/freedive/issues/new/choose) 提供系统、NEXT 版本、安装来源和脱敏后的简短现象，切勿上传完整日志或会话。

<a id="en"></a>

## Install in NEXT

This source-only preview is for development and testing. The active local profile runs Freedive while NEXT is open. No separate terminal is needed for normal use. Make sure NEXT can run Git and reach GitHub. Stop any CLI copy or other profile running Freedive first.

| Platform | Prerequisites | Default shortcut |
| --- | --- | --- |
| Apple Silicon Mac | DSH NEXT 2.0.29-next, Xcode Command Line Tools or Xcode, Accessibility access | Control + Option + Space |
| Windows x64, experimental | Same NEXT version, .NET Framework 4.8 C# compiler, WinForms and WPF, interactive desktop | Ctrl + Alt + Space |

1. In the local NEXT **Plugins** panel, choose **Add plugin**, select the third-party install option and paste `https://github.com/Yuzu482/freedive`. To pin the source, append `#` and the full trusted commit SHA. If your market lists Freedive, you can search for it there. Check the repository owner and name before installing.
2. Confirm the install. The market may enable Freedive and start the local build immediately. If the switch is off, enable it. Restart NEXT if requested. The package has no install scripts. Keep global build approvals unchanged. On first enable, allow time for local native compilation. A working compiler is required.
3. Keep `mode` set to `assistant` for normal operation. To run an isolated startup check, select `check`, look for Freedive in NEXT's logs and switch back to `assistant`. The check uses an empty credential directory and registers no shortcut. On macOS you can change `shortcut`. Changing either setting ends the current task and restarts the assistant.
4. Sign in to NEXT before sending a task. After “Shortcut ready”, focus a non-sensitive test window and press the shortcut. Check the window identity. Select **只读** (read only) and ask **哪些复选框已选中？** (Which checkboxes are checked?). For a reversible action, review each approval in the Chinese-language panel. Press Esc or the same shortcut to stop further steps. Verify any dispatched operation before retrying.

### Data and lifecycle

- The plugin uses NEXT's bundled Node 24.22.3, a dedicated Harness 0.3.0-rc.3 and a native panel. It reads libraries and the driver from the installed application. NEXT handles package installation. The assistant builds locally and leaves the application directory unchanged.
- Pressing the shortcut binds the foreground window and tracks focus. Submitting a task reads accessibility data and sends the task, app and window names and relevant controls to DeepSeek Flash. **Read-only queries also transmit data and may use your account quota.** Keep passwords, financial data, private messages and other sensitive windows out of scope.
- The dedicated process uses the current NEXT home's account configuration. App authorization, per-action confirmation and result checks still apply. The plugin stores its local cache under `freedive/cache/` and separate sessions and audits under `freedive/sessions/<profile-id>/` in the NEXT home. Keep these private. Disabling or removing the plugin stops the assistant and releases the shortcut. The cache and audits are retained. Quitting NEXT also stops the assistant.
- The repository distributes source only. See [developer setup](https://github.com/Yuzu482/freedive/blob/main/README.en.md#start) for the CLI and practice window. Screenshots show sample panel states.

### Troubleshooting

If the GitHub connection times out during installation, check Git and network access and retry. NEXT checks the repository connection before downloading or running Freedive.

Look for `Freedive` in NEXT logs. Wait for the first build to finish. On macOS, two current Freedive panels in the same login session cannot register the same shortcut. Other apps and older builds can still share that key. If there is a conflict, stop the other instance or choose a free shortcut. Check Accessibility under macOS Privacy & Security and verify the requesting app before granting access. Re-enable Freedive after changing permissions. Check the exact NEXT version and compiler. To rebuild an incomplete cache, disable the plugin and move only `freedive/cache` aside. Preserve `sessions`.

Apple Silicon checks cover installation, activation, startup checks, native shortcut registration, live settings and crash recovery. Windows x64 CI installed the local source package in a blank NEXT profile, ran the startup check and removed the plugin. Interactive wake, approvals and UI Automation actions on Windows remain unverified. [Report issues](https://github.com/Yuzu482/freedive/issues/new/choose) with your platform, NEXT version, install source and a redacted symptom. Leave out raw logs, sessions and personal window titles.
