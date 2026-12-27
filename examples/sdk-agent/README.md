# External agent examples

[中文](#zh) · [English](#en)

<a id="zh"></a>

## 在空目录中验证接入

使用 Node.js 24.24.0 和 npm。将本目录中的示例和测试文件和 `freedive-core-0.1.0-preview.2.tgz` 放进一个空目录，进入该目录后运行以下命令。

```sh
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ./freedive-core-0.1.0-preview.2.tgz
node agent.mjs
node --test "*.test.mjs" "*.test.cjs"
```

看到 `done · Double spacing · 1 verified` 表示编辑器已回读确认双倍行距。第二个示例用 CommonJS 接入流式模型和独立复核模型，连续更新两次看板状态。两例都使用内存数据和脚本审批，无需桌面权限、DSH NEXT、外部模型或 API 密钥。

模型适配测试使用注入的模拟响应，不连接外部服务。若希望经过真实 HTTP 传输，可单独运行 `node loopback.mjs`。它仅在 `127.0.0.1` 临时监听随机端口，使用虚构密钥和脚本回复，覆盖五种接口、双引擎、截断与重定向。若运行环境禁止监听端口，常规测试仍可单独运行。

运行 `node desktop.mjs` 可以试用[独立桌面驱动](../../docs/desktop-driver.md#zh)的公开接口。两个模型流和一个桌面都在内存里模拟，示例会核验填写结果。接入自己的 Agent 时，请提供真实的授权、审核界面和持久审计。也可以自行实现 `InteractionPort`。

<a id="en"></a>

## Try the SDK in an empty project

Use Node.js 24.24.0 and npm. Copy the example and test files and the locally built SDK
tarball into an empty directory and run the commands above. The editor should
print `done · Double spacing · 1 verified`. The CommonJS board test runs a
streaming agent with a second reviewer and verifies two successive changes.

| File | What it exercises |
| --- | --- |
| `agent.mjs` | An ES module host with a scripted selector, one-time review, local dispatch and independent readback |
| `agent.test.mjs` | Approval denial, stale state, misleading receipts, audit failures and model disagreement |
| `agent.test.cjs` | CommonJS interoperability and a two-step task with two providers |
| `desktop.mjs` | Run `node desktop.mjs` for two simulated model streams and a check of a private field value on a synthetic desktop |
| `desktop.test.mjs`, `desktop-session.test.mjs` | [Desktop driver](../../docs/desktop-driver.md#en) target binding, postconditions, one-time grants, cancellation, timeouts, stale observations and privacy |
| `host.test.mjs` | [Standalone desktop host](../../docs/desktop-host.md#en) bilingual tasks, ordering, ambiguity, changing controls, model agreement and revocation |
| `chat.test.mjs`, `anthropic.test.mjs`, `ollama.test.mjs` | Provider-specific events, malformed output, truncation and tool calls |
| `models.test.mjs` | Transport limits, cancellation, replacement, approval and per-slot settings |
| `loopback.mjs` | Optional HTTP checks on an ephemeral loopback port using dummy keys and scripted replies |
| `types.mts` | Strict TypeScript use of the public port, typed receipts and the kernel |

These examples operate in memory and use scripted decisions. Supply a real review
UI, durable audit sink and trusted bindings for your own host. The host controls
permissions and must check the target at dispatch and independently verify
the result. No DSH NEXT installation or model account is needed for the examples.

With TypeScript 6.0.3 available locally, check the consumer types with
`tsc --strict --noEmit --target ES2023 --module NodeNext types.mts`.
