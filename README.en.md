<p align="center">
  <img src="artwork/freedive.png" alt="Freedive" width="520">
</p>
<p align="center"><strong>Ask about the current window. Review each action before Freedive runs it.</strong></p>
<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="#start">Clone & build</a> · <a href="docs/STATUS.md#en">Project status</a> · <a href="https://github.com/Yuzu482/freedive/issues/new/choose">Open an issue</a> · <a href="#join">Join us</a>
</p>

> [!IMPORTANT]
> **Development and testing only. No releases or prebuilt installers are distributed.** Clone the repository’s `main` branch and build locally.

Freedive is a desktop assistant built on **DSH NEXT** and **DeepSeek Flash**. Press a shortcut to ask about controls in the current window or request a change. The panel shows the target and action for approval. Freedive then reads the window again to check the result. The interface is in Chinese.

<p align="center">
  <img src="docs/resident-ready.png" width="48%" alt="Practice task panel">
  <img src="docs/resident-approval.png" width="48%" alt="One-time approval in a sample editor">
  <br><sub>macOS preview · Choose a mode on the left. Review a single action on the right.</sub>
</p>

<a id="start"></a>

## Build from source

Use Git, Node.js 24.24.0 with npm, and DSH NEXT 2.0.29-next. Sign in to NEXT before running a live task. Freedive runs separately and leaves the NEXT installation unchanged.

```sh
git clone --branch main https://github.com/Yuzu482/freedive.git freedive
cd freedive
npm ci --include=dev
```

| Platform | Requirements | Run one build command | Shortcut |
| --- | --- | --- | --- |
| macOS · Apple Silicon | Xcode, Swift, Accessibility permission | `npm run build:freedive` | Control + Option + Space |
| Windows · x64 experimental | .NET Framework 4.8, unverified on Windows | `npm run build:windows` | Ctrl + Alt + Space |

After building, run the startup check and open the practice window. Use `npm.cmd` if PowerShell blocks the npm script.

```sh
npm run freedive -- --check
npm run freedive -- --practice
```

> [!IMPORTANT]
> Even read-only requests send your question, app name, window title, and relevant control summaries to the live model. Charges may apply. Avoid password prompts, payments, and private conversations.

### Try approving one step and declining the next

1. Press the shortcut in **显示选项** (Display Options). Select **只读** (Read only). On Windows, leave **逐步确认** unchecked. Enter `哪些复选框已勾选？` (Which boxes are checked?) and click **开始** (Start).
2. With both boxes clear, select **逐步确认** (Confirm each step). Enter `勾选 网格 和 标尺` (Check Grid and Ruler). Approve **网格** (Grid) and decline **标尺** (Ruler).
3. Verify that only Grid is checked. Close the practice window and run `npm run freedive` for normal mode.

Press <kbd>Esc</kbd> or the shortcut again to stop future steps. **Freedive cannot undo actions already dispatched.** If the outcome is unclear, check the app before retrying.

<a id="examples"></a>

## Examples

Replace the names below with exact labels from your app. Both platforms target basic queries, checkboxes, ordinary buttons, and blank text fields. The Mac build also supports selected menus, dialogs, scrolling, Find shortcuts, and transfers between apps.

| Goal | Example command |
| --- | --- |
| Fill an empty Title field | `在 标题 中输入“春日计划”` |
| Click Outline, then check Reviewed | `流程：点击 大纲；勾选 已阅` |
| Let the model choose each step to expand the outline and mark the item as read | `自主：展开大纲，并把这份内容标为已阅。` |
| Scroll down two increments in Pages | `在 Pages 向下滚动 2 格` |
| Copy the current window title into another app's Title field | `流程：@org.example.Editor「草稿」传递窗口标题到 标题` |

Replace the example destination with the window identifier shown in the destination's Freedive panel. You confirm the content, app switch, and write separately. Background tests used real app processes with simulated foreground switching. Live foreground switching remains unverified.

<details>
<summary>What should I verify myself?</summary>

Custom canvases, games, and unlabeled controls may be inaccessible. A visible change only confirms a change in the window. Check the destination service for the final status of saves, messages, or payments.

Keep local sessions and audit records in `.build/freedive/` private. When reporting an issue, share a redacted command, platform, and error message.

</details>

<a id="join"></a>

## Please share your results and join us

If you cloned the repo or pulled an update, **please [open an issue](https://github.com/Yuzu482/freedive/issues/new/choose)**. Tell us where setup stalled, which action felt slow, or which app worked well. A single command is useful feedback, even without a diagnosis.

We’re looking for collaborators to **test UIA on Windows**, reproduce **macOS focus changes**, and improve onboarding. Comment on an [existing issue](https://github.com/Yuzu482/freedive/issues) or suggest a project of your own.

**[Progress, known issues and ways to contribute](docs/STATUS.md#en)**

<a id="docs"></a>

## Documentation (Chinese)

[macOS guide](docs/resident.md) · [Windows setup](docs/windows.md) · [Test coverage](docs/STATUS.md#en) · [Offline verification](formal/README.md) · [ASCII logo](artwork/freedive.txt)

## License

Freedive is licensed under the [MIT License](LICENSE).
