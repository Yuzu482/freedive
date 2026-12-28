<p align="center">
  <img src="artwork/freedive.png" alt="Freedive" width="520">
</p>
<p align="center"><strong>Ask about the current window. Review each action before Freedive runs it.</strong></p>
<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/NEXT.md#en">Install in NEXT</a> · <a href="#start">Clone & build</a> · <a href="docs/STATUS.md#en">Project status</a> · <a href="https://github.com/Yuzu482/freedive/issues/new/choose">Open an issue</a> · <a href="#join">Help test</a>
</p>
<p align="center">
  <img src="https://img.shields.io/badge/status-dev%20only-d97706?style=flat-square" alt="Development only">
  <img src="https://img.shields.io/badge/version-0.1.0--preview.2-2563eb?style=flat-square" alt="Version">
  <img src="https://img.shields.io/badge/platform-macOS%20(Apple%20Silicon)%20%7C%20Windows%20(exp)-475569?style=flat-square" alt="Platforms">
  <img src="https://img.shields.io/badge/node-24.24.0-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js">
  <a href="https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml"><img src="https://github.com/Yuzu482/freedive/actions/workflows/desktop.yml/badge.svg?branch=main" alt="Desktop CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <a href="https://github.com/Yuzu482/freedive/issues"><img src="https://img.shields.io/badge/help%20wanted-feedback%20%26%20testers-0d9488?style=flat-square" alt="Help wanted"></a>
  <a href="https://up-for-grabs.net/#/filters?tags=accessibility"><img src="https://img.shields.io/badge/Up%20For%20Grabs-help%20wanted-2563eb?style=flat-square" alt="Up For Grabs · help wanted"></a>
  <a href="https://www.codetriage.com/Yuzu482/freedive?view=issues"><img src="https://www.codetriage.com/yuzu482/freedive/badges/users.svg" alt="CodeTriage · code helpers"></a>
</p>

> [!IMPORTANT]
> **Source-only preview for development and testing.** Install from GitHub in NEXT or clone `main` and build locally. No releases or prebuilt installers are distributed.

Freedive is a Chinese-language desktop assistant built on **DSH NEXT** and **DeepSeek Flash**. Press a shortcut to query controls in the current window or ask Freedive to act on your behalf. Before making any change, the panel lists the target control and action for your approval. Afterward, Freedive re-reads the window to verify the result.

<p align="center">
  <picture>
    <source media="(max-width: 640px) and (prefers-reduced-motion: reduce)" srcset="docs/freedive-glass-mobile.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/freedive-glass.png">
    <source media="(max-width: 640px)" srcset="docs/freedive-glass-mobile.gif">
    <img src="docs/freedive-glass.gif" width="100%" alt="Freedive’s macOS and Windows glass panels open, inspect the controls and ask permission to check Grid">
  </picture>
  <br><strong>Liquid glass UI</strong> · The blue light travels along the rim as Freedive reads controls and pauses for your approval.
  <br><sub>The demo uses offscreen renders of the native panels with illustrative timing. View the input panel · <a href="docs/resident-ready.png">macOS</a> · <a href="docs/resident-windows-ready.png">Windows</a></sub>
</p>

**When does the first action take effect?** In 21 matched macOS checkbox tasks with fixed layouts and automatic approval replies, the median fell from **4.36 s** with stock NEXT to **1.51 s** with Freedive’s dual engine. Median time to a final response fell from **11.31 s to 4.31 s**. The total across the 21 matched runs fell by **61%**. [See the data and the three layout-change failures](docs/live-ax-comparison.md).

**Help test without giving desktop access.** After cloning, run `node experiments/try.mjs` with Node.js 24.24.0. This standalone experiment uses generated frames. It needs no npm install, NEXT login or model calls. [Try the replay](experiments/README.md) · [Share your result](https://github.com/Yuzu482/freedive/issues/8) · [Report a replay bug](https://github.com/Yuzu482/freedive/issues/new?template=offline.md)

## Try it in NEXT

In **DSH NEXT 2.0.29-next**, choose **Plugins → Add plugin → Install third-party plugin** and paste `https://github.com/Yuzu482/freedive`. Check that Freedive is enabled and wait for the local build. Press **Control + Option + Space** on a Mac or **Ctrl + Alt + Space** on Windows. No separate terminal is needed.

Installation requires Git and access to GitHub. Apple Silicon requires Xcode Command Line Tools. Experimental Windows x64 support requires .NET Framework 4.8. Sending a task shares relevant control summaries with DeepSeek Flash. Read the [permissions, data and startup guide](docs/NEXT.md#en) first.

<a id="start"></a>

## Build from source

You’ll need **Git**, **Node.js 24.24.0** (with npm), and **DSH NEXT 2.0.29-next**. Sign in to NEXT before running live tasks. Freedive runs independently and does not modify your NEXT installation.

```sh
git clone --branch main https://github.com/Yuzu482/freedive.git freedive
cd freedive
npm ci --include=dev
```

| Platform | Requirements | Build command | Shortcut |
| --- | --- | --- | --- |
| macOS · Apple Silicon | Xcode, Swift, Accessibility permission | `npm run build:freedive` | Control + Option + Space |
| Windows · x64 (experimental) | .NET Framework 4.8 (unverified on hardware) | `npm run build:windows` | Ctrl + Alt + Space |

After building, run the self-check and open the practice window. If Windows PowerShell restricts script execution, use `npm.cmd` instead of `npm`.

```sh
npm run freedive -- --check
npm run freedive -- --practice
```

> [!IMPORTANT]
> Even read-only requests send your question, app name, window title, and relevant control summaries to the live model, which may consume account quota. Avoid sensitive windows such as passwords, payments, and private conversations.

### Practice: Approve the first step, decline the second

1. Press the shortcut in **显示选项** (Display Options). Select **只读** (Read only), the default on Windows. Enter `哪些复选框已勾选？` (*Which checkboxes are checked?*) and click **开始** (Start).
2. Once Grid and Ruler are both unchecked, select **逐步确认** (Confirm each step). Enter `勾选 网格 和 标尺` (*Check Grid and Ruler*) and click **开始**. **Approve** checking **网格** (Grid), then **decline** checking **标尺** (Ruler).
3. Verify that only **网格** (Grid) is checked in the practice window. Close it and run `npm run freedive` to enter normal mode.

<p align="center">
  <a href="docs/resident-approval.png"><img src="docs/resident-approval.png" width="48%" alt="macOS approval panel asking to check Grid once"></a>
  <a href="docs/resident-windows-approval.png"><img src="docs/resident-windows-approval.png" width="48%" alt="Windows approval panel asking to check Grid once"></a>
  <br><sub>macOS on the left, Windows on the right. “允许这一次” (Allow once) approves Grid alone. Ruler gets a separate prompt.</sub>
</p>

Press <kbd>Esc</kbd> or the shortcut again at any time to stop subsequent steps. **Actions already dispatched are not automatically undone.** If the outcome is unclear, check the target app before retrying.

<a id="examples"></a>

## Examples

Replace the example labels with the exact control names shown in your app. Both macOS and Windows support basic queries, checkboxes, standard buttons, and blank plain text fields; macOS additionally supports selected menus, dialogs, scrolling, Find shortcuts, and cross-app value transfers.

| Goal | Example command |
| --- | --- |
| Fill an empty Title field | `在 标题 中输入“春日计划”` |
| Run actions in a specified order | `流程：点击 大纲；勾选 已阅` |
| Let the model observe and choose each step | `自主：展开大纲，并把这份内容标为已阅。` |
| Scroll down two increments in Pages | `在 Pages 向下滚动 2 格` |
| Copy the current window title to another app | `流程：@org.example.Editor「草稿」传递窗口标题到 标题` |

For cross-app tasks, replace the example marker with the actual window identifier shown in the destination’s Freedive panel. Content transfer, window switching, and writing are each confirmed separately. Background tests use real app processes, though foreground switching is currently simulated by a test adapter and has not yet been verified live.

<details>
<summary>What should I verify manually?</summary>

Custom canvases, games, and unlabeled controls may not be recognized. A visible UI change only confirms that the window state changed—for critical actions like saving, sending, or paying, always verify the final status in the target service.

The CLI stores local sessions and audits in `.build/freedive/`. The plugin uses `freedive/sessions/` under the NEXT home. Keep these files private; when opening an issue, share only a redacted command, platform info, and error message.

</details>

<a id="join"></a>

## Help test or contribute

Find `Freedive` by name on [Up For Grabs](https://up-for-grabs.net/#/filters?tags=accessibility) to pick a `help wanted` task, or browse open issues on [CodeTriage](https://www.codetriage.com/Yuzu482/freedive?view=issues).

If you find a problem, [open an issue](https://github.com/Yuzu482/freedive/issues/new/choose) with what you tried, what you expected and what happened. A short, redacted example is enough. Please omit credentials, personal paths and raw session logs. If AI helped with your report, mention the tool and its use.

| What you have | One useful test |
| --- | --- |
| Git and Node.js | [Compare missed frames with and without a reserve clock](https://github.com/Yuzu482/freedive/issues/8) |
| Windows x64 | [Check approval and refusal in the practice window](https://github.com/Yuzu482/freedive/issues/1) |
| Apple Silicon Mac | [Check whether a window switch invalidates the previous target](https://github.com/Yuzu482/freedive/issues/2) |
| A first code contribution | [Add synthetic Windows UIA mapping tests](https://github.com/Yuzu482/freedive/issues/4) |

**[Progress, known issues and ways to contribute](docs/STATUS.md#en)** · [Contributing](CONTRIBUTING.md)

<a id="docs"></a>

## Documentation (Chinese)

[macOS guide](docs/resident.md) · [Windows setup](docs/windows.md) · [Test coverage](docs/STATUS.md#en) · [Offline verification](formal/README.md) · [ASCII logo](artwork/freedive.txt)

## License

Freedive is licensed under the [MIT License](LICENSE).
