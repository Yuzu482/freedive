<p align="center"><img src="artwork/freedive.png" width="460" alt="Freedive"></p>
<h1 align="center">Freedive · Standalone</h1>
<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/desktop-gui.md#en">Desktop guide</a> · <a href="packages/core/README.md">SDK</a> · <a href="https://github.com/Yuzu482/freedive/tree/main">NEXT plugin</a></p>

Choose a window, enter a Chinese or English instruction and review each proposed action. Freedive reads the controls again after each write to verify the result.

**Source-only preview.** The desktop app and agent SDK work without DSH NEXT or a model account. The NEXT plugin stays on [`main`](https://github.com/Yuzu482/freedive/tree/main).

<p align="center"><img src="docs/standalone-approval.png" width="570" alt="The macOS practice panel asks for one-time permission to check Grid"><br><sub>Offscreen render of the native macOS panel with a simulated document.</sub></p>

**Continue across windows.** Enter `Workflow: Check 网格 → Check 标尺` in GUI practice. After the first confirmation, choose practice again, review the second draft and submit it. Real applications require a fresh grant for every window. [GUI guide](docs/desktop-gui.md#workflow-en) · [Terminal and SDK](docs/desktop-host.md#workflow-en)

**Optional order suggestions.** Enter `:memory on` in practice. After two verified demonstrations, Freedive can offer your usual first checkbox for an unordered goal. You can reject and retract a suggestion. [Try it or clear memory](docs/desktop-gui.md#order-en).

## Build and launch

Use Git and Node.js 24.24.0. The only npm development dependency is the pinned TypeScript compiler.

```sh
git clone --single-branch --branch standalone https://github.com/Yuzu482/freedive.git freedive-standalone
cd freedive-standalone
npm ci --ignore-scripts
npm run build:gui
```

| Target | Additional requirements | Double-click | Shortcut |
| --- | --- | --- | --- |
| Apple Silicon | macOS 13.5+, Swift 6 and the macOS SDK | `.build/freedive-gui/Freedive.app` | Option + Space |
| Windows x64, experimental | .NET Framework 4.8, WPF and UI Automation | `.build/freedive-gui/Freedive/Freedive.exe` | Ctrl + Alt + Shift + F |

The default build records the absolute path of the local Node executable. To include a standalone Node runtime and its license, use `npm run build:gui -- ./desktop-app --bundle-node`. Choose a fresh output folder each time. Mac builds are locally signed without Apple notarization. Native Windows compilation and interaction still need validation.

## Try offline practice

The panel is in Chinese. Choose 离线练习 (practice), fill the example and press 开始 (start). Allow the first step, decline the second and submit the same task again.

> Check 网格 and 标尺, then type "Sea breeze" into 标题, then click 预览

In a fresh practice window, try `Turn on the grid and rulers, then set the title to "海风"`. Repeat it in Chinese with `我想显示网格和标尺，再把标题设为“海风”`. If all three states still hold, only the completion prompt remains. See [how to resolve multiple matches](docs/desktop-host.md#p7-en).

In a fresh practice document, try **`Goals: Check 注释; Type "Sea breeze" into 说明`**. Both goals share a single press of 高级. Approve the expansion and the checkbox change, decline the text entry, then submit the same goals again. If the state holds, only the text entry and final confirmation remain.

You can also specify the path with `Click 高级, then check 注释, then type "Sea breeze" into 说明`. [Goal mode](docs/desktop-host.md#goals-en) can reuse a verified demonstration within the same window grant. Ordinary commands never add inferred clicks.

Try [learning when a field becomes available](docs/desktop-host.md#unlock-en). In practice, check and uncheck 标尺 once, then check and uncheck 自定义 twice. Only 自定义 enabled 边距. Ask to fill 边距 alone and Freedive explains the difference while leaving the choice to you.

The approval card shows evidence strength at proposal time. Within each app grant, Freedive retains stable relationships longer. Contrary observations withdraw advice and shorten the lifetime of new evidence. An app change with no visible warning can still lead to the wrong order.

Practice uses an in-memory document. For real work, choose an app, permit listing its window titles and authorize a single window. Tasks support up to nine steps using checkboxes, empty text fields and buttons with a separate result indicator. On macOS, try [text areas, radio buttons, tabs, supported popups and named appearance checks](docs/desktop-host.md#p2-en). You can also [request a menu path or verify filtering after an insertion](docs/desktop-host.md#p3-en). [Newly revealed controls](docs/desktop-host.md#en) must belong to that same window. Esc hides the panel and revokes access. Check uncertain effects before trying again.

The local selector is the default. The optional executor and reviewer support Ollama, DeepSeek, OpenAI, Anthropic and compatible endpoints. Real tasks can send action summaries, eligible labels and verified history to configured services. Calls may incur costs. Keys stay in process memory.

Experimental [one-step lookahead](packages/core/README.md#experimental-one-step-lookahead) lets an approved action proceed while the executor considers the next step. Each write still requires fresh validation, approval and readback. The feature is off by default and adds model requests.

## Development and feedback

[Shared kernel and host capabilities](docs/interaction-baseline.md) · Check this checkout with `npm run core:check`.

- Run `npm test` for offline kernel, GUI protocol and isolated SDK tests.
- Run `npm run build:sdk` followed by `npm run desktop -- --practice` for terminal practice.
- Run `npm run pack:sdk` to package the SDK for [external agents](examples/sdk-agent/README.md#en).
- [Desktop guide](docs/desktop-gui.md#en) · [Commands and approvals](docs/desktop-host.md#en) · [Native driver](docs/desktop-driver.md#en) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

[Report your results](https://github.com/Yuzu482/freedive/issues/new), especially on Windows and unfamiliar controls. Include the branch, commit, platform and redacted steps. AI-assisted contributions are welcome and require disclosure of the tool and its role.
