# @freedive/core

A small interaction kernel for JavaScript and TypeScript agents. Your application
supplies the model, approval UI, audit log and the operations it permits. The
kernel coordinates one writer, optional second-model review, cancellation and
independent readback. It has zero runtime dependencies and starts no desktop
service. Node.js 24 or later, ESM with TypeScript declarations, MIT.

## Install a local build

This preview is distributed as source. From a Freedive checkout with TypeScript
6.0.3 available, run `npm run pack:sdk`. To build from a minimal source tree,
keep `packages/core` and `src/core` in their relative locations, then run
`npm install --prefix packages/core --ignore-scripts` to install only the compiler
and run `npm pack` inside `packages/core`. The SDK builds the local TypeScript
sources directly. This branch does not depend on the plugin.

Copy the resulting tarball to your agent project and run the following there.

```sh
npm install --offline --ignore-scripts --no-audit --no-fund ./freedive-core-0.1.0-preview.2.tgz
```

No registry publication, NEXT install, model account or native helper is required
to load the SDK. Import core functions from the package root. Node 24 CommonJS callers can use
`require('@freedive/core')` to load the same module.

## Connect an agent

```ts
import {createKernel, type KernelOptions} from '@freedive/core'

export async function run<R>(goal: string, options: KernelOptions<R>) {
  const kernel = createKernel(options)
  try {
    return await kernel.submit(goal)
  } finally {
    await kernel.close()
  }
}
```

Keep one active writer per scope. For an interactive session, retain the kernel
and use `replace(goal)` or `stop()` to revoke pending work. An in-flight write
may still succeed. Await its outcome before allowing another writer.

- Implement `InteractionPort<R>` in the trusted host. Return the current scope,
  revision and up to nine candidate effects from `observe`. Check ownership and
  freshness in `current`. After approval, `revalidate` the target and arguments.
  At `dispatch`, check again and execute once. Return the operation ID and
  receipt. In `readback`, independently verify the effect in the same scope at a
  strictly newer revision and return the matching ID.
- Supply `model` and optionally `planner`. Each must return a complete selection
  (`1:N` with one-based N, `done` or `blocked`) as text or an async text stream.
  Use `textModel(complete)` for a prompt-based provider. Redact goals, context,
  labels and history before sending them to a model. Bind private arguments locally.
- `approve` must ask the user about the exact action or completion, honor cancellation
  and return the question ID with `allowed-once`, `rejected` or `cancelled`.
  `audit` must append synchronously. Throw or return false if the append fails.
- Check the returned status, `dispatched`, `receipts` and `verified`. Investigate
  any unverified write before retrying. The SDK supplies no default tool,
  credentials, permissions or automatic approval.

The checkout includes a runnable editor in `examples/sdk-agent/agent.mjs`.
It uses a scripted model and reviewer for a disposable in-memory document.
Run `npm run test:sdk` from the checkout to build from clean sources, install the
tarball offline and exercise the external agent and its TypeScript interface.

## Native graphical application

From a project with this SDK installed, run the following on the target machine.
No NEXT profile, npm install hook or model account is required.

```sh
node node_modules/@freedive/core/gui/build.mjs ./desktop-app --bundle-node
```

Open `desktop-app/Freedive.app` on Apple Silicon macOS or
`desktop-app/Freedive/Freedive.exe` on Windows x64. Keep the whole Windows
folder together. The build uses Swift 6 on macOS or .NET Framework 4.8
on Windows. Native Windows GUI validation is pending. Omit `--bundle-node`
to reference this machine's Node executable by absolute path instead of
copying a standalone runtime and its license. Choose a fresh output folder
for a rebuild. The Mac build is locally signed and has no Apple notarization.

The Chinese-language panel supports a local practice document, one explicitly
authorized real window at a time, optional executor and reviewer settings,
and an individual decision for each write and for completion. Practice is
offline. Remote services can incur costs. The native GUI uses the same
`createDesktopHost` as the CLI with `approvalLanguage: 'zh'` for action details.
See `docs/desktop-gui.md` in the source checkout for the full GUI guide.

## Standalone desktop host

After installing the local tarball, run `freedive-desktop --demo` from an npm
script for a simulated task, or `node node_modules/@freedive/core/bin/freedive-desktop.mjs --practice`
from a terminal to try the prompts. Neither mode reads your desktop or contacts
a provider. Use `--pid NUMBER --driver ABSOLUTE_PATH` for a real authorized
window after building the helper below. The terminal requests consent for window
titles, control access, each operation and completion. It writes a separate
JSONL audit in `~/.freedive/audit`. Inspect controls with `:view` and exit
with `:quit` or Ctrl+C.

```js
import {createDesktopHost} from '@freedive/core/desktop'

export async function runTask({session, window, authorize, approve, audit, model, planner}) {
  const host = createDesktopHost({session, window, authorize, approve, audit, model, planner})
  try {
    return await host.submit('Check Grid and Rulers, then type "Sample" into Caption')
  } finally {
    await host.close() // the caller owns and closes the session
  }
}
```

The host derives up to nine effects from complete English or Chinese commands.
It checks each name, role and identity against the live window. Explicit
sequences unlock one group at a time. A press requires an independent checkbox,
as in `Click Preview and verify Applied is checked`. Unresolved or conflicting
instructions stop before dispatch. Pass `onIssue` to receive a local reason code.
Use `replace(goal)` to retire a pending instruction and compile a fresh task.
The default selector runs locally. Optional model slots receive the public
action descriptions, eligible choices and verified history. Keep names public.
Text arguments stay in the trusted host, local approval UI and device channel.

## Standalone desktop preview

Use `@freedive/core/desktop` to let your host bind native controls in one
authorized process and window. This optional Node entry works without NEXT.
The package ships the Swift and C# sources. Compile the helper explicitly
on the target machine from your agent directory.

```sh
node node_modules/@freedive/core/native/build.mjs
```

Use the Swift compiler on macOS or the x64 .NET Framework compiler and
UI Automation assemblies on Windows. The build runs a synthetic self-test
and rejects two unbound pipe commands. It does not inspect a live desktop.
The result is `.build/freedive-driver/FreediveDriver` with an additional
`.exe` on Windows. Supply its trusted absolute path. Real macOS access
requires existing Accessibility permission. Native Windows validation is pending.

```js
import {openDesktop, createDesktopKernel} from '@freedive/core/desktop'

export async function prepareDocument(host) {
  const {pid, executable, signal, authorize, model, planner, approve, audit} = host
  const session = await openDesktop({pid, executable, signal})
  let kernel
  try {
    const window = await host.chooseWindow(session.windows) // return the token
    const view = await session.inspect(window, authorize, signal)
    if (view.panel) throw Error('Review the modal panel first')
    kernel = createDesktopKernel({
      session, window, authorize, model, planner, approve, audit,
      actions: [
        {action: 'check', label: 'Grid', checked: true},
        {action: 'fill', label: 'Caption', value: host.localDraft},
        {action: 'press', label: 'Apply', expect: {label: 'Applied', checked: true}},
      ],
    })
    return await kernel.submit('Show the grid, fill the local caption and apply')
  } finally {
    await kernel?.close()
    await session.close()
  }
}
```

Only open a PID whose window titles the host is authorized to read. Supply
`authorize({pid, window, title})` as a synchronous check of the current grant.
Return literal `true` only while it is valid. Aborting the session signal
closes the channel. Give the kernel a separate `invalidated` signal for
task-specific revocation. Respond to every action and completion question
using the question ID. Render action details as untrusted text in your local UI.

The host declares one to nine required end states. The model proposes an
order from current candidates. The driver skips satisfied effects and refuses
ambiguous matches or overwrites. It confirms a button through a separate
checkbox. Inspection hides native references and text values. Public labels,
history and the goal still reach your configured models. The native process
and your host receive private data. Use a trusted installation path and
keep untrusted code out of the host.

One helper per PID per SDK instance. Coordinate other processes and workers
yourself. Always investigate a dispatched write that could not be verified.
The session blocks subsequent writes in that case. The driver never simulates
keys, pointer movement or focus switches. Individual controls and applications
may change focus or have other side effects. Choose reversible tasks first.

## Streaming providers

Import `createModel` from `@freedive/core/models`. The function returns a regular
`Model` for either kernel slot. Constructing the adapter performs no I/O. It does
not read keys, accounts or endpoints from the environment. Supply the model ID
and any credentials from a trusted application configuration.

```ts
import {createKernel, type KernelOptions} from '@freedive/core'
import {createModel} from '@freedive/core/models'

export function localAgent<R>(
  host: Pick<KernelOptions<R>, 'port' | 'approve' | 'audit'>,
  model: string,
) {
  return createKernel({
    ...host,
    model: createModel({provider: 'ollama', model, timeoutMs: 30000}),
  })
}
```

| Provider | Default base URL | Appended route | Authentication |
| --- | --- | --- | --- |
| `openai` | `https://api.openai.com/v1` | `/chat/completions` | Bearer key |
| `deepseek` | `https://api.deepseek.com` | `/chat/completions` | Bearer key |
| `anthropic` | `https://api.anthropic.com` | `/v1/messages` | `x-api-key` |
| `compatible` | Set `baseURL`, including any `/v1` prefix | `/chat/completions` | Optional bearer key |
| `ollama` | `http://127.0.0.1:11434` | `/api/chat` | Optional bearer key |

Use `apiKey` for the key. Set `baseURL` only for an endpoint you trust with that
key and the projected task. The built-in transport requires HTTPS except on
loopback, rejects redirects and makes one POST per selection. A custom `fetch`
receives the credentials too. It must honor aborts and the redirect policy.
A local address alone does not guarantee local inference. Check the chosen
model and server settings.

- Both `model` and optional `planner` see the same public task data. Each slot
  makes its own request, including for a completion decision. Enabling a second
  provider can send data to another service and incur additional charges.
- `timeoutMs` defaults to 30000 per request. Set `maxTokens` to tune the output
  budget. The default is 512 for OpenAI or when thinking is enabled, 128
  otherwise. DeepSeek and Ollama accept a per-slot `thinking` boolean, off by
  default. Check that the chosen model supports the requested mode.
- Chat adapters require SSE, one choice, a normal stop and a literal `[DONE]`.
  Claude requires a single visible text block, `end_turn` and `message_stop`.
  Ollama requires NDJSON, the requested model name and `done_reason: "stop"`.
  All require a completed HTTP body. A hanging stream times out. The decoder
  limits each response to 2 MiB and an event to 128 Ki UTF-16 units.
- Use `createKernel` or `selectCandidate` to consume the stream. Partial text is
  provisional. Tool requests, truncated replies and malformed events cannot
  authorize a write. A direct selection can throw `ModelError` with a short
  `code` and optional HTTP `status`. The kernel reports a failed provider as
  `model-error`. Do not log keys, request contents or provider response bodies.

Protocol references include [DeepSeek Chat](https://api-docs.deepseek.com/api/create-chat-completion/),
[Ollama Chat](https://docs.ollama.com/api/chat) and
[Ollama streaming](https://docs.ollama.com/api/streaming).
