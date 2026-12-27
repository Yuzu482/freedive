<p align="center"><img src="artwork/freedive.png" width="460" alt="Freedive"></p>
<h1 align="center">Freedive · Standalone</h1>
<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/desktop-gui.md#en">Desktop guide</a> · <a href="packages/core/README.md">SDK</a> · <a href="https://github.com/Yuzu482/freedive/tree/main">NEXT plugin</a></p>

Choose a window, enter a Chinese or English instruction and review each proposed action. Freedive reads the controls again after each write to verify the result.

**Source-only preview.** The desktop app and agent SDK work without DSH NEXT or a model account. The NEXT plugin stays on [`main`](https://github.com/Yuzu482/freedive/tree/main).

<p align="center"><img src="docs/standalone-approval.png" width="570" alt="The macOS practice panel asks for one-time permission to check Grid"><br><sub>Offscreen render of the native macOS panel with a simulated document.</sub></p>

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

Practice uses an in-memory document. For real work, choose an app, permit listing its window titles and authorize a single window. Tasks support checkboxes, empty text fields and buttons with a separate result indicator. All targets must be present initially. Tasks can contain up to nine steps. Esc hides the panel and revokes access. Check uncertain effects before trying again.

The local selector is the default. The optional executor and reviewer support Ollama, DeepSeek, OpenAI, Anthropic and compatible endpoints. Real tasks can send action summaries, eligible labels and verified history to configured services. Calls may incur costs. Keys stay in process memory.

## Development and feedback

- Run `npm test` for offline kernel, GUI protocol and isolated SDK tests.
- Run `npm run build:sdk` followed by `npm run desktop -- --practice` for terminal practice.
- Run `npm run pack:sdk` to package the SDK for [external agents](examples/sdk-agent/README.md#en).
- [Desktop guide](docs/desktop-gui.md#en) · [Commands and approvals](docs/desktop-host.md#en) · [Native driver](docs/desktop-driver.md#en) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

[Report your results](https://github.com/Yuzu482/freedive/issues/new), especially on Windows and unfamiliar controls. Include the branch, commit, platform and redacted steps. AI-assisted contributions are welcome and require disclosure of the tool and its role.
