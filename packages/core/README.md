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

## Multi-window workflows

Use `createDesktopWorkflow` from `@freedive/core/desktop` when one task visits
several windows. The example assumes the caller already obtained permission
to list each specified PID. If consent is interactive, obtain it inside
`open` before calling `openDesktop`. Return `undefined` to decline.

```js
import {createDesktopWorkflow, openDesktop} from '@freedive/core/desktop'

export async function visit({driver, a, b, selectWindow, approve, audit, onProgress}) {
  const flow = createDesktopWorkflow({
    open: (pid, signal) => openDesktop({pid, executable: driver, signal}),
    selectWindow, approve, audit, onProgress,
  })
  try {
    return await flow.submit([
      {pid: a, goal: 'Check Grid'},
      {pid: b, goal: 'Check Outline'},
      {pid: a, goal: 'Check Grid and Rulers'},
    ])
  } finally { await flow.close() }
}
```

* Supply a fresh session for every visit, even on a return trip. In
  `selectWindow(question, signal)`, display the new catalog and return
  `{id: question.id, window: selected.window}` for a human choice or
  `{id: question.id}` to decline. A window number alone is insufficient.
* Each stage still requires its own action and finish decisions. Use the
  decision ID from that precise question. Record audit events synchronously.
  The local journal links stages by random task ID and one-based stage number.
* Submit 1–16 stages. Count completed stages separately from verified edits.
  A goal already satisfied on arrival can complete without writing. Only a
  fresh inspection can establish that an earlier result still holds. No
  control references, model history, permissions or route memory move between
  sessions. An ambiguous write or failed audit prevents further submissions.
* `stop()`, `replace(stages)` and `invalidate()` revoke pending decisions.
  Supply `watchWindow(target, invalidate)` to attach a trusted per-visit
  focus or identity observer and return its unsubscribe function. A focus
  change never selects a target automatically. A dispatched write can still
  take effect. Wait for settlement and check any uncertain result yourself.

Workflows enable live context by default. For a single `createDesktopHost`,
opt in with `live: {}`. The authorized reader runs while selecting a step,
reviewing it or awaiting a human decision. The next check starts 150 ms after
the prior one finishes by default. Set `live.intervalMs` from 25 to 5000.
`live.subscribe(notify)` can request earlier reads and must return a cleanup
function. A notification carries no evidence. Pending reads settle before
preflight. No polling runs across dispatch. `live.onContext` exposes local
labels and state, excluding field contents, menu data, option text and device
references. Treat labels as private. A change between samples can be missed.
Final checks, receipts and independent readback remain mandatory.

Try `freedive-desktop --workflow --driver ABSOLUTE_PATH` for the local-only
terminal mode. Enter PID and goal pairs, then leave the next PID blank.
In the GUI, try `Workflow: Check 网格 → Check 标尺` in practice. Choose
practice again after the first stage and submit the next draft manually.

## Optional order preferences

A host can learn which checkbox to offer first when a user asks for several
independent results. The default is off. Keep a single handle inside your
trusted host and pass it to each newly authorized visit.

```js
import {createDesktopExperience, createDesktopHost} from '@freedive/core/desktop'

const memory = createDesktopExperience()
function visit(hostOptions, application) {
  return createDesktopHost({
    ...hostOptions,
    experience: {memory, application},
    onOrderHint({index, support, confidence}) {
      console.log('First goal', index + 1, 'verified examples', support, 'strength', confidence)
    }
  })
}
```

Choose a stable, private namespace per verified application, version and
profile. Supply a new grant and resolve fresh references on every visit.
Omit `experience` if identity is uncertain. Never derive it from a title, a
PID alone or provider output. In `createDesktopWorkflow`, return the same shape
from `experienceFor(target)` after each grant, or return `undefined` to opt out.
The GUI uses process lifetime and the terminal uses one window grant.

1. Submit `Check Rulers then check Grid` on two fresh, matching documents.
   Each edit needs approval, receipt, clean readback and audit. Confirm
   completion each time. Skips, parallel clauses and goal-mode choices give
   no votes. Age starts with the first verified edit.
2. On a fresh visit submit `Goals: Check Grid; Check Rulers`. Only the first
   rank may change. All 2–6 goals must be visible, enabled, unsatisfied,
   distinct checkboxes in a matching scene. The original order wins for
   explicit sequences. Routes and dependency evidence stay within a grant.
3. If `question.orderHint` is present, offer a separate correction control.
   Only an explicit correction should return
   `{id: question.id, outcome: 'rejected', correction: 'order'}`.
   A normal rejection preserves the preference. Correction retracts it after
   the terminal audit. Two new verified demonstrations can teach a different
   first choice. Audit fields are `order: 'suggested'` on `asked` and
   `order: 'correction'` on `rejected`. They contain no application or control name.

`memory.clear(application)` forgets one namespace. `memory.clear()` forgets
all and rotates the local key. Pending proposals based on retired evidence
are withdrawn. Already dispatched writes still require verification.
The memory holds keyed equality tags, timing and support for up to 32 scopes,
64 scenes per scope and eight recent observations per scene. It stays in
process. It grants no access, bypasses no approval and requires no new
provider calls. A change in rank can change which candidate the provider sees.

The default half-life is 30 minutes. Repeated matches can extend later
samples to 90 minutes. Conflicts shorten the window. Supply
`{halfLifeMs: 60_000, adaptive: false}` for a fixed minute. A suggestion needs
at least two samples, weight 1.5 or greater and a last vote younger than its
half-life. Confidence is an evidence score. A user can change their mind
without any observable UI change, so even a strong suggestion can be wrong.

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
sequences unlock one group at a time. A press requires independent evidence,
such as `Click Preview and verify Applied is checked`. Conflicting instructions
stop before dispatch. Pass `onIssue` to receive a local reason code.
Use `replace(goal)` to retire a pending instruction and compile a fresh task.
The default selector runs locally. Optional model slots receive the public
action descriptions, eligible choices and verified history. Keep names public.
Text arguments stay in the trusted host, local approval UI and device channel.

For `Click Advanced then check Notes`, a visible Advanced button and its
indicator can precede a missing Notes checkbox. The host discloses pending
targets in the opening approval, verifies the press and waits for two matching
observations in the same window. Each later write has its own approval.
The wait can add up to four reads without extra model calls. If the target
never appears (`not-appeared`) or fails to stabilize (`unstable`), the host
stops and preserves the verified press count. A later button that is initially
absent requires an explicit result clause. The fixed `createDesktopKernel`
API does not discover targets this way.

### Local task state and clarification

In the practice window, `Turn on the grid and rulers, then set the title to "海风"`
and `我想显示网格和标尺，再把标题设为“海风”` name the same effects. The host
checks visible names and roles again on approval and after each write. Only
the first incomplete group supplies candidates for ordinary direct commands.
A small local vocabulary covers common checkbox and field aliases. Other
names must match the visible labels. The local parser adds no provider calls.

Two optional callbacks in `DesktopHostOptions` support a trusted local UI.

- `onTaskState({runId, step, revision, goals})` receives a frozen snapshot on
  each successful planning observation. A visible goal has a one-based group,
  label, condition and state. The states are `waiting`, `ready`, `satisfied`
  and `verified`. Only a performed and verified write earns `verified`.
  Use the final outcome and audit to establish completion.
- `onClarification({kind, labels, detail})` describes an ambiguous match and
  includes up to four candidate labels when safe to display. Quote an exact
  label in a fresh instruction, e.g. `Check "Grid"`. For duplicate names,
  make the target unique in the application first. No selection or approval
  survives the blocked request.

Keep these labels local. Neither callback supplies a device reference, an
approval capability, a draft or field contents. Button proofs and explicit
goal-mode navigation keep their stricter grammar.

### Experimental one-step lookahead

Leave `lookahead` unset for the existing behavior. To exercise overlap,
configure the service you trust to see a projected next choice. For example,
with your existing authorized session and callbacks in `options`, use

```ts
const host = createDesktopHost({
  ...options, model: executor, planner: reviewer,
  lookahead: {mode: 'overlap', model: executor, maxAgeMs: 5000},
})
try {
  await host.submit('Check Grid and Rulers')
} finally {
  await host.close()
}
```

The current action needs a complete executor selection, agreement from any
configured reviewer and one-shot approval. With `overlap`, the host requests
one suggestion while it checks and performs that action. Use `serial` to wait
for the same suggestion before preflight. Each eligible transition adds one
potentially billable request in either experiment. A stalled suggestion may
delay the next observation. Its lifetime includes inference and rebinding
(1–30000 ms, default 5000). The overall task deadline still applies.

After independent readback, the executor receives a hint only for an exact
match in a fresh observation. It must still select again. The reviewer never
sees that hint, and approval, preflight and audit repeat for every write.
Missing, truncated or expired advice falls back to ordinary selection.
Direct desktop commands can describe visible peers or the next visible group.
Inferred navigation, deferred targets and menus do not enter this preview.

For a custom `InteractionPort`, add local `continuity` strings to eligible
candidates and return an optional `successors` list of requested effects with
`key`, `label`, `detail` and `continuity`. Change the opaque identity on any
target or evidence replacement. Advertise only independently verifiable
effects. Keep future-only rows out of writable candidates. The forecast
receives public labels and a pending-action description. Its history contains
only verified steps. Custom ports and fixed-action callers must supply a
model-safe goal themselves.

### Goal mode and local route memory

Submit `Goal: Check Notes`, `Goal: Notes is unchecked` or
`Goal: Type "Sea breeze" into Caption` to request one checkbox state or
one field value. The host first uses a visible target. It can infer up to
three separately approved presses from a verified demonstration or propose
an evidenced disclosure such as `Show Notes` or `Advanced`. The human
approval marks inferred steps. Ordinary commands never add them.

For two to six states in the same window, use the plural prefix and separate
the goals with semicolons. In a fresh practice document, try
`await host.submit('Goals: Check 注释; Type "Sea breeze" into 说明')`.
The equivalent Chinese request is `目标：注释已勾选；在说明中输入“海风”`.
The host minimizes distinct presses across the available routes, sharing
only identical prefixes with matching evidence. Ties and conflicting
predicates stop planning. All goals share the three-press budget and the
default nine-action limit. Each write still requires its own approval.

After each read, the first eligible goal in request order normally takes priority.
A disabled field can wait for another requested action to enable it.
An initial match or a side effect contributes no dispatched or verified
action. Previously satisfied goals must remain true on the same controls.
If a user completes the proposed edit during review, the host can retire
that approval and reobserve the remaining goals once. This uses the same
replan budget as a change of route. Partial progress is never rolled back.

The host can retire one stale entrance or change paths after a verified
press reveals nothing. A `replanned` event carries the retired approval ID
when no write occurred. After a verified press the event has no approval ID.
Both paths retain the run ID, verified history and original budgets. A new
proposal goes through selection, approval and preflight again. Rejection,
uncertain delivery or lost evidence never permit a retry.

Each host starts with private, in-memory route storage. To share an explicit
demonstration between hosts recreated during a single grant, pass the same
`routeMemory: createRouteMemory()` handle, device session and `invalidated`
signal to each host. Without a signal, the identity of the `authorize`
callback identifies the grant. Use a fresh grant when changing documents.
Only a successful demonstration with previously hidden steps contributes.
The table holds up to 32 routes with labels, target types and checkbox
conditions. It omits drafts, action references and decisions.
`routeMemory.clear()` discards all routes and prerequisites in that handle and invalidates
pending goal-mode approvals. Already dispatched writes may still take effect.

### Learning prerequisites

`createDesktopHost` defaults to learning from verified checkbox edits in its
own grant. Set `learnPrerequisites: false` to opt out of both collection and
ranking. The fixed-action kernel is unaffected. Ordinary commands can supply
evidence and keep their original order. A multi-goal request can prioritize
a requested checkbox when an observed dependent is present and disabled.
The approval explains the change. The learned order grants no new actions.

In practice, check and uncheck 自定义 twice in four separate tasks. At this
point `Goal: Type "12" into 边距` stops without a suggestion. Now run
`Check 标尺` and `Uncheck 标尺` as separate tasks. The same field stayed
disabled after a different edit from the same state. Retry the single
goal. It still stops, but the local `onPrerequisite({detail, support, confidence})`
callback can explain the difference. The hint contains display names and
the count and strength of matching enablements. Keep it local. No action, token or draft
is provided. Try `Goals: Check 标尺; Type "12" into 边距; Check 自定义` to
request all three.

Two independently completed and audited tasks must show the same toggle
direction followed by a stable enablement. A separate verified checkbox
edit must leave the other controls unchanged through the same observation
interval. It can occur before or after the two successes. An unchanged
idle view or a failed attempt with the original checkbox never qualifies.
Learning adds no polling or model calls.

Within a sample, the host checks identity, exact values, proposal, preflight,
successful readback and subsequent observations. One to three controls can
become enabled. An update may arrive one observation late if another read
confirms it. Across tasks, a keyed starting-state tag matches the full set
of reusable labels, roles, enabled and checked flags and field emptiness.
References and traversal order can change. Duplicate or unsafe labels,
panels, result regions or unrelated changes disqualify a sample.

Independent enablement before the first write, during confirmation of an
already satisfied task or after a rival edit suppresses that target in the
same state. A stable failure retracts support. A blocked, verified prefix
or a retired promotion contradicted during preflight can only withdraw
existing advice. Denied, cancelled, unaudited or uncertain runs do not teach.

The route-memory grant retains up to 64 entries. Each starting state costs
at least one slot, then one per target including vetoes. It stores keyed
tags, observation times and cooldowns. Each state retains two distinct
comparison sources. A target that entered quarantine gets its own two
slots so earlier observations cannot influence its recovery. Eviction
removes whole states. An unseen timer or a change in app
behavior can still mimic a real effect. Use separate grants for different
documents. Clearing the handle also retires pending goal-mode decisions.

### Aging desktop evidence

`createRouteMemory(options)` and `createEffectLearning(options)` accept
the same optional `DecayOptions`. With no options, each starts with a
30-minute base and adapts automatically. Explicit `halfLifeMs` on its own
preserves fixed decay for existing clients. Set `adaptive: true` to tune
a custom base or `adaptive: false` to keep the default interval fixed.
For deterministic tests use a local clock and a short base interval.

```ts
import {createRouteMemory, createEffectLearning} from '@freedive/core/desktop'

let elapsed = 0
const options = {adaptive: true, halfLifeMs: 1000, now: () => elapsed}
const routeMemory = createRouteMemory(options)
const learning = createEffectLearning(options)
// Pass the handles to the host and complete tasks before advancing time.
elapsed += 1000
```

Use a positive whole number of milliseconds for `halfLifeMs`. A custom
`now` must be synchronous, side-effect free and nondecreasing in milliseconds.
A rollback, invalid reading or exception discards the affected learning
generation. The default clock accounts for suspend and keeps advancing
across wall-clock corrections. Evidence ages from its first qualifying
readback, even while waiting for final approval. No timer or model request
runs in the background. The clock does not affect demonstrated routes,
user preferences, action timeouts or session lifetime.

Within the app grant, track each starting state and dependent target
separately. Comparison edits have their own histories. The optional
effect predictor tracks each action and result shape in its own handle.
Use a separate handle per app, document and version. No process name
or window title is needed for adaptation.

| Verified pattern | Half-life for new evidence |
| --- | --- |
| First three matches | Base |
| Fourth through seventh match | 2 × base |
| Eighth match and later | 3 × base |
| Contradiction | ½ × base |
| Another contradiction during recovery | ¼ × base |

After a cut, four new matches restore the base and start a new run at
one. Intervals round to whole milliseconds with a 1 ms floor. The run
resets after four of its current half-lives without evidence. Each
observation keeps the interval H it earned when recorded. Later matches
cannot revive an old vote. The weight is `2 ** (-age / H)` until age 4H,
then zero. Earlier readbacks cannot override newer ones even when two
sessions finish their approvals in reverse order on the same clock tick.

A priority needs two successes, total weight W ≥ 1.5 from up to eight
recent successes and a comparison younger than its own half-life.
Use the strongest eligible comparison, counting it only once. Local
`confidence` is the minimum of 1, W/2 and that comparison's weight.
When several targets justify an edit, the weakest support is shown.
Ties keep the original order. This score describes evidence at proposal
time and cannot predict the success probability.

A competing or independent enablement withdraws support immediately.
The affected target needs new successes and a comparison after a cooldown
of one reduced half-life. Further conflicts cannot shorten that deadline.
When an established activator has become a verified neutral edit and a
different one enables the target, the new relationship can start at the
base interval. It inherits no votes. An expired priority or a change of
starting state during preflight retires the proposal. Resubmit for a
fresh decision.

Longer retention can improve ordering after idle periods. It can also
increase mistaken promotions when behavior changes invisibly. A short
interval can delay recovery when new observations are sparse. For a
fixed baseline pass `adaptive: false` to both handles.

Independently of learning, a multi-goal task can wait 35 ms and read once
more after a verified checkbox edit if just one bound goal is still
disabled and there is action budget left. This costs at most one additional
read per task and no extra selection attempt while blocked. It cannot
train a new association. Revalidation and individual approvals still apply.

### Replanning in custom ports

For custom ports, the optional synchronous `allowReplan` hook is consulted
only after `revalidate` returns exactly `false` before release, with the
original authorization still valid and no experience task attached.
Returning `true` requests a strictly newer observation. The port may also
set `replanned` on an observation after a verified action. Both routes
share one replan budget. Keep this opt-in separate from delivery retries.

The optional third parameter to `dispatch` is a per-attempt
`withdrawBeforeSend()` callback for a queue's final guard. Call it only
when the adapter knows it has attempted no device I/O. It throws to stop
the run with `stale` and no write counted for that attempt. The `dispatch`
audit event records intent. Use the `finished` counts for actual attempts.
Never pass the callback to the transport. A driver exception or lost
receipt still leaves a write unverified.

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
checkbox, a group of checkboxes or an explicit region result. Inspection hides native references and input text. Local inspection of a popup includes its value and enumerated choices. Public labels,
history and the goal still reach your configured models. The native process
and your host receive private data. Use a trusted installation path and
keep untrusted code out of the host.

Use `expectAll` for two or three checkbox conditions caused by one press.
For example, `{action:'press', label:'Layout', requirePress:true, expectAll:[{label:'Grid',checked:true},{label:'Rulers',checked:true}]}`
requires a single approved button press and two consecutive matching reads.
The checkboxes are evidence only. The optional `requirePress` flag blocks
completion if the result already holds without a verified press in this run.
Omit it for ordinary state-based completion.

The macOS helper supports explicit read-only region checks. Build the helper
and SDK from the same checkout. Use `session.inspectRegions(window, authorize)`
to see metadata. A fill with `result: {role:'list', label:'Projects', test:'filter', value:query}`
requires the field value and the complete filtered list. Plain fills still
check only the field. The host form is `Filter Projects by "Blue" in Search`.
Use `onEffect` for a local report and `createEffectLearning()` from
`@freedive/core/desktop` for optional, in-memory observations. Use a separate
handle per trusted app, document and version. `learning.confidence(effect)`
returns 0 when the predictor abstains. Query the current interval with
`learning.halfLifeMs(effect)`. Three independent agreeing sessions
are required, with at least 1.5 weighted votes and a newest vote younger
than its own half-life. A contradiction withdraws the prediction. Three consecutive
independent votes for the same outcome can establish a new prediction.
`count()` counts accepted observations in this generation while
`predict(effect).support` counts retained votes for that effect.
See `docs/desktop-driver.md`
in the checkout for evidence limits, privacy and the opt-in integration tests.

One helper per PID per SDK instance. Coordinate other processes and workers
yourself. Always investigate a dispatched write that could not be verified.
The session blocks subsequent writes in that case. The driver never simulates
keys, pointer movement or focus switches. Individual controls and applications
may change focus or have other side effects. Choose reversible tasks first.

### Extended controls on macOS

Build the driver and SDK from the same sources. With exact labels in an authorized window, the direct host accepts `Select radio Red`, `Select tab Details`, `Choose "150" from Size`, `Type "Blue\nSea" into Editor` and `Click Inspector and verify Sidebar appears`. A host can also declare the same effects directly.

```js
const actions = [
  {action:'select',kind:'radio',label:'Red'},
  {action:'select',kind:'tab',label:'Details'},
  {action:'select',kind:'popup',label:'Size',value:'150'},
  {action:'fill',label:'Editor',value:'Blue\nSea'},
  {action:'press',label:'Inspector',requirePress:true,
    result:{role:'text',label:'Sidebar',test:'appears',value:''}},
]
```

Only empty, writable text areas are filled. Popup selection needs an explicit list and a directly writable value. Each operation requires an independent approval and fresh readback. A named appearance needs a complete earlier projection and two stable later observations. A pre-existing region blocks a mandatory press. Windows UI Automation retains its earlier control set.

### Menu and event actions

Build the macOS driver and the SDK from the same checkout. The [direct host instructions](../../docs/desktop-host.md#p3-en) work without a model. A trusted host using `createDesktopKernel` can instead request either of these effects.

```js
const grid = {
  action: 'press', label: 'Grid',
  menu: {scope: 'window', path: ['View', 'Guides', 'Grid']},
  expect: {label: 'Grid active', checked: true},
}
const filter = {
  action: 'fill', mode: 'insert', label: 'Filter Projects', value: 'FD-QA-27',
  result: {role: 'list', label: 'Projects', test: 'filter', value: 'FD-QA-27'},
}
```

One exact menu path of two to five names is allowed per task. The last segment must equal the requested label. The driver resolves a closed tree under a window menu control. Use `scope: 'bar'` only when the target app is already frontmost with this window main and focused. The driver never opens a menu, focuses a window or presses a keyboard shortcut. A missing or replaced menu cannot fall back to an ordinary button. Review the path in the local approval detail. An already satisfied indicator skips the action unless `requirePress: true` blocks it.

The explicit insert requires `canInsert: true` on a blank, single-line field and a complete list or table. It writes the empty AX selection once. The app decides whether to emit an edit event. Success requires the exact new field value and two stable observations of the original matching rows, including duplicates. A partial result prevents subsequent actions. Ordinary `fill` retains its original behavior. Neither path retries with a different setter. See [AX limits](../../docs/desktop-driver.md#p3-en).

### Visual button

Use `createVisualKernel` for a single predeclared button and an independent, named checkbox. The trusted host chooses the operation and template before calling `submit`. The submitted text is an audit and approval description, never a parser for alternative visual actions. No model, native pointer injection or general screenshot permission is needed by the SDK itself.

```js
import {createVisualKernel} from '@freedive/core/desktop'

export async function inspect({session, window, authorize, invalidated, template, epoch,
  capture, approve, audit}) {
  const kernel = createVisualKernel({
    session, window, authorize, invalidated, template, epoch, capture, approve, audit,
    label: 'Inspector', templateLabel: 'Blue badge',
    expect: {label: 'Preview', checked: true},
  })
  try { return await kernel.submit('Press Inspector and verify Preview is checked') }
  finally { await kernel.close() }
}
```

- Supply `capture(target, signal)` as a trusted callback returning a new `VisualFrame` for this window on demand. Use the full window, including the title bar, with a top-left origin and no crop, padding or shadow. Use a new epoch after capture restart. Honor cancellation. The session stays with the caller.
- Use the BGRA format described below. The template must be opaque and distinctive. The SDK checks two consecutive unique matches before asking, then a third after approval. Sample the same clock as `atMs`, monotonically increasing sequence numbers with no gaps, and a fresh read for each request. A changed patch, overlapping projected controls, an ambiguous match or lost AX identity cancels the action. Window captures cannot prove lack of occlusion by other apps.
- A human can take time to approve. The refreshed frame must be at most 120 ms old through transport handoff. The macOS driver separately limits the time between its last geometry projection and calling `AXPress` to 120 ms. An expired native request can count as dispatched without a receipt. Treat it as unverified and check the app before starting another task. The deadline cannot cancel a call already inside the target app.
- The driver acts only on the matching AX reference. The independent checkbox must change and stay correct on two fresh reads, then pass final confirmation. Replacing or stopping the task retires the template. Create a new kernel for another operation. If the application has no named AX button, use visual hints. A cooperating application can also opt into the separate canvas API below.

### Window-owned canvas

Use `createCanvasKernel` for **one reversible local action** in a cooperating
app with a custom drawing surface and no business widgets in the selected
window's accessibility tree. The host binds an exact instruction, a target,
and a separate status indicator in two distinguishable states. A different
instruction cannot use this binding. No provider, screen capture service or
automated fallback from an AX failure is involved.

```js
import {createCanvasKernel} from '@freedive/core/desktop'

// These areas are search limits in the authorized 280-pixel-wide frame.
// The matcher finds each patch. The caller never supplies a click point.
export async function showPreview({session, window, authorize, epoch, invalidated,
  capture, press, clock, approve, audit, inspector, idle, preview}) {
  const goal = 'Open the canvas inspector and confirm the preview'
  const lamp = {x:188, y:130, width:32, height:32}
  const kernel = createCanvasKernel({
    mode:'host', goal, session, window, authorize, epoch, invalidated, scales:[1],
    capture, press, clock, approve, audit,
    button:{label:'Inspector', template:inspector, area:{x:44, y:68, width:64, height:48}},
    before:{label:'Idle', template:idle, area:lamp},
    after:{label:'Preview', template:preview, area:lamp},
  })
  try { return await kernel.submit(goal) }
  finally { await kernel.close() }
}
```

1. Provide distinct, opaque `VisualTemplate` images and disjoint search areas in full-window pixels. The two indicator templates must have equal dimensions and use the same area. The native macOS projection rejects title and resize bands, adjacent result and target boxes, other interactive elements, panels, additional windows and stale identities. Use a matching SDK and driver. A missing canvas projection disables this path, including on the current Windows helper.
2. Each `capture(target, signal)` must return a new BGRA8 `VisualFrame` using a single monotonic clock, consecutive sequence numbers and a fresh stream epoch. The SDK checks window identity before capture and consumes the projection after matching. Two stable samples are required before asking for approval. A third follows approval. The SDK and native projection have independent 120 ms deadlines. A changed target or local border, a detected second match, lost frame or inconclusive search stops the attempt. Matching is bounded. Occluded copies and changes outside the samples can go undetected.
3. Implement `press(request, signal)` in the trusted host. Bind the approval ID, target process, native window, local token, epoch, latest sample and exact approved point. At delivery recheck the live grant, frame contents, hit view and deadline. Allow at most one attempt. Never forward a point to the system pointer or a whole process. Return only `{id:request.id, seq:request.seq, delivered:true}` once delivery is confirmed. If uncertain, throw and reconcile with the app. The SDK cannot enforce the behavior of a host callback.
4. The SDK checks up to five samples for two consecutive matches to the new indicator, then checks again before and after completion approval. The target must remain intact. A delivered click can still be ineffective. A previously verified step can lose its final confirmation. Require `status === 'done'` and one dispatch, receipt and verification. Retire the binding after use, stop or replacement. A sent action without a successful final outcome blocks further writes on that session. Inspect the application before starting a new one.

**macOS receiver.** Compile `native/macos/CanvasSurface.swift` in the owning app.
Bind `FreediveCanvasSurface(view:token:epoch:)` on the main actor once the
window is ready. Use only synchronous custom mouse handlers that never order
windows or track the system pointer. Keep the transport private. Its
`capture(render:)` expects an app-owned, full-window BGRA8 render at one pixel
per point, including the title area. Convert its monotonic nanoseconds to
milliseconds for `atMs` and supply `clock` on the same timebase. Keep the original
nanoseconds for `Press.at` as a decimal string. Supply the bound native window
number as `number`. The `authorized` callback must check the previously approved
ID and point, current grant and cancellation every time. Call `invalidate()` on
revocation or replacement. Even `.sent` only means both local events were sent.
Check application callbacks separately. A refusal can follow a partial event.
Never replay the request.

See [the local integration](../../tests/background/p4/verify.mjs) and
[the owning view](../../tests/background/p4/main.swift). Run `npm run test:p4:canvas`
in the source checkout with existing macOS accessibility permission. These
tests render a private view into a buffer. They do not cover arbitrary
third-party windows, GPU compositing, other apps covering the view or direct
mouse control. The standard GUI and CLI have no automatic canvas mode.
A [second example](../../tests/background/p4/engine/verify.mjs) runs with
`npm run test:p4:engine` on macOS using Godot 4.7.2 headless. Its window
guard is simulated. The viewport mouse events and callbacks are local to
the engine. The image is drawn on the CPU.

### External canvas on macOS

This experimental desktop export needs Node 24 and macOS 14 or later. Build
both trusted helpers using `node packages/core/native/build.mjs --external`
from the checkout. Use a native `openDesktop` session with `FreediveDriver`
and pass the absolute path of `FreediveWindow` to this entry. Nothing runs on
import. The target does not need an SDK, an extension or a callback.

```js
import {createExternalCanvasKernel} from '@freedive/core/desktop'

// Only on a separately verified disposable desktop. The host starts the
// new child and independently approves the exact task, identity and result.
export async function testOne({session,window,authorize,approve,audit,goal,
  executable,bundle,button,before,after,buttonAfter,invalidated}) {
  const kernel = createExternalCanvasKernel({session,window,authorize,approve,
    audit,goal,executable,bundle,button,before,after,buttonAfter,invalidated,
    scope:'isolated-front',dedicatedDesktop:true,disposable:true,scales:[1]})
  try { return await kernel.submit(goal) }
  finally { await kernel.close() }
}
```

- Use only a newly launched direct child of the host, at most five minutes old at binding. The helper pins its launch identity, bundle ID, a unique CG window (optionally `number`), title and AX structure. The foreground path requires the active, focused main window on a dedicated desktop. `offscreen-child` is reserved for non-activating background applications completely outside every display. Neither mode activates a target. A declaration cannot establish OS isolation.
- Use the window-owned template format at one pixel per point, top left origin. For a button that changes appearance, declare one extra `buttonAfter` template of the same size. Both faces must agree with the separate indicator, each at its original location, with stable borders. When a switch dims the separate status text, `scales:[1]` and two distinct button faces permit a second contrast pass on the result alone. Even a one-byte difference from the original dim template rejects that result. The button and initial marker still require ordinary high-contrast templates. A duplicate, a new AX control or a partial transition cancels the action or leaves the session uncertain.
- After an authorized AX check and a metadata-only bind, another AX check gates a discarded capture. Two fresh observations precede the question. A third observation follows a single-use approval. By default the native helper compares the final window image byte for byte before posting. ScreenCaptureKit's source timestamp must fall inside the actual request. Both the capture and the age of the approved sample have a 120 ms limit. A changed pixel anywhere at the last check can prevent the default post.
- To tolerate unrelated animation, set `motion:true` and rebuild both helpers. The approval text discloses the policy. The native helper returns its last pre-post frame to the SDK for a whole-window duplicate search. The one grant, point and third-frame deadline stay fixed. The final frame also expires after 60 ms. A lost guard, late frame or incompatible helper stops the action. There is no fallback to a less restrictive protocol.
- Motion checks require at least eight pixels between the button and indicator. Keep their eight-pixel surroundings unchanged. Other changes may occupy at most 1/16 of the pixels and 1/4 of 16 × 16 cells, counting differences from the first and previous observations together. Only the first independently matched result may establish a new reference, with limits of 1/4 of the pixels and 1/2 of the cells for that transition. Only the authenticated new faces may change inside their boxes. Subsequent reads again use the smaller budget. Large transitions, occlusions and blinking inside either guard can still prevent verification.
- For repeatable QA scenes with larger expected redraws, `motion:true` also accepts `referenceFrames:{before,after}`. Supply two trusted full-window BGRA images, `scales:[1]` and `buttonAfter`. The SDK validates both directions, two independent, exactly matching crops, fixed locations and unique matches before any action. By default every live sample must equal its corresponding reference byte for byte. The approval identifies this stricter mode. A changed title bar, animation or an unexpected intermediate image will stop it. Never learn a reference from the result being evaluated.
- For these paired scenes only, add `adaptive:true` to `motion:true` and rebuild the matching macOS helper. Approval explicitly names adaptive review. The button, its independent witness and the eight pixels around both must match the same declared state exactly. Only after posting may they switch together to the second scene. Unexpected target changes, mixed states and rollbacks stop the run.
- Adaptive review measures each sample against its immutable scene. It applies the 1/16 pixel and 1/4 cell ceilings, rejects any alpha change and limits changes of 32 or more in any color channel to 64 pixels per cell and `max(64, floor(area / 1024))` in total. The first two live samples set a per-cell peak. From approval onward, an unfamiliar cell or a change above its peak by more than four levels consumes a separate budget of `max(256, floor(area / 512))` pixels. Peaks never increase after approval. There are no ignored rectangles. The helper independently checks adjacent pre-post samples. The SDK repeats duplicate detection over every possible placement affected by a change, including partial overlaps. Small, remote visual changes can still have meaning. Use disposable tasks only.
- Add `staged:true` only to an adaptive, paired binding with a matching native helper. The default is off. The driver and window helper overlap read-only checks on either side of the same capture. The helper releases pixels only after rechecking the window. Both pipes must agree with the fixed regions and the image must match its frame number and exact source timestamp. Only a preflight of the final review may overlap the third AX check. The SDK still requires the current grant and the original 120 ms and 60 ms limits at delivery. See `npm run test:p53:staged` for the five offscreen cases. A failure ends the attempt without retrying with a different policy.
- The experimental `staged:'paced'` schedule gives a slow AX query up to 30 ms of head start. An earlier reply ends the delay immediately. It adjusts the lead within the current binding and makes a separate allowance for the first read after a post. It sends the same staged requests and keeps the original time of each observation. A late reply can still stop the task. Compare `npm run test:p54:paced` with the simultaneous schedule on the same machine before choosing either.
- Try `staged:'balanced'` when AX validation frequently expires after a successful capture. It reserves time for the second AX scan, updates the lead after each complete observation and queues that scan as soon as the capture timestamp arrives. It keeps the original deadlines, including during the first redraw after a post. Compare `npm run test:p55:balanced -- --timing` with `npm run test:p54:paced -- --timing`. The timing build reports how much of each deadline remained. No calibration, approval or operation is retried.
- With the same adaptive references, `staged:'paired'` shares one full AX and window check between the first two exposures. Rebuild both macOS helpers. This check is consumed once at its original time. The second frame still needs its own pixels and validation. Approval starts a fresh observation.
- In paired mode the window check following frame three also prepares frame four. The SDK can release the third observation while the preflight reply is pending. The review capture waits for both results, a live grant and the writer queue. Each capture still requires permission and the final post repeats the window checks. An expired preflight can retract the provisional dispatch before a review. Count clicks using independent evidence, never the dispatch audit event alone.
- To overlap the fourth exposure with frame three's AX validation, explicitly select `staged:'overlap'` with the same adaptive references and rebuilt macOS helpers. The SDK can start a read-only permission check while matching the third image. The match must succeed before requesting another capture. The helper compares the immutable pixel copies concurrently with its window checks and waits for both before releasing either image. The window helper reserves one frame and returns only its number and original timestamp. The SDK still requires a positive AX result, live grant, audit and writer admission before reviewing those exact pixels. The original 120 ms and 60 ms limits cover the wait, review and final independent checks. A failed reservation ends the attempt without recapture. Test it with `npm run test:p511:overlap -- --timing`.
- The fourth preflight starts a separate screen and input permission probe only after the helper accepts it. Review joins that probe before requesting pixels and checks screen access again during the window scan. A press starts a fresh input check alongside the final AX read. Both must succeed before the compositor check and the original 120 ms and 60 ms deadlines still apply at mouse down.
- In paired mode, the first AX read after a post can start up to 60 ms before the window check. A fast reply ends the lead immediately. An optional `onEffect` field, `failure`, identifies where evidence was lost. For `at:'dispatch'`, `stage` identifies the review or press. For `receipt`, `verification` and `confirmation`, it identifies the failed observation stage. A missing response leaves the outcome unknown. Never retry the click on this evidence. The [offscreen checks](../../tests/background/p5/README.md) cover delayed reads and isolated AppKit callbacks.
- Adaptive foreground runs with an explicit `number` can pin hidden AppKit windows separately. Each must be untitled, invisible and outside the target rectangle, with unchanged window ID, owner and geometry. New, moved, overlapping, missing or visible layer-zero siblings invalidate that set. The AX catalog must still have one focused main window. A passive 18-point document icon immediately beside its native title can qualify as window chrome. Other images receive no exemption. Keep using a dedicated desktop. To test these visual checks on a non-activating fixture, run `npm run test:p52:adaptive` from the repository root.
- Motion mode holds up to two reference planes between observations in local memory until the binding closes. Always close the kernel in `finally`. The final image sent to the SDK adds one BGRA payload and an IPC round trip. It uses the existing last capture.
- [Single-window capture](https://developer.apple.com/documentation/screencapturekit/sccontentfilter/init%28desktopindependentwindow%3A%29) and [process-directed input](https://developer.apple.com/documentation/coregraphics/cgevent/posttopid%28_%3A%29) have different scopes. A system post cannot prove window delivery. Here `dispatched` counts an attempt, `receipts` counts first visual evidence within five reads, and `verified` requires two more stable observations. The kernel checks the result before and after final approval. Only accept `done` with all three counts equal to one. A short-lived change may be invisible between samples. Independent user confirmation is necessary because a concurrent edit could look identical.
- The helper streams length-delimited BGRA bytes over a private pipe. No screenshots, labels or raw points enter the built-in audit journal. Do not copy frames into logs. The adapter has no model, injected capture, event callback, arbitrary coordinate input or global pointer fallback. An inconclusive post locks further writes in this session.

See the [test protocol](../../tests/background/p5/README.md) for permissions,
the offscreen regression and dedicated application acceptance.

### Visual fallback

Use an idle session before attaching an execution host or after closing it. Supply your own authorized, tightly packed BGRA8 window frames and an opaque high-contrast template, 6–128 pixels on each side. Use one epoch per task and capture stream. Invalidate it on revocation or restart. Frame times share the clock of `performance.now()` by default.

```js
import {createVisualFallback} from '@freedive/core/desktop'

export async function observeCanvas({session,window,authorize,epoch,template,frames,invalidated,review}) {
  const observer = createVisualFallback({session,window,authorize,epoch,template,invalidated})
  try {
    for await (const frame of frames) {
      // {pid,window,epoch,seq,atMs,width,height,format:'bgra8',pixels:Uint8Array}
      const hint = await observer.observe(frame,invalidated)
      if (hint) review(hint.kind,hint.box,hint.revision)
    }
  } finally { observer.close() }
}
```

By default the control tree must be empty. Pass `label` to require the absence of that particular control instead. The observer checks authorization and inspects the bound window on each eligible frame. `located` identifies a unique template in window pixels. `changed` flags a persistent local difference across two frames with a quiet border. The 120 ms freshness budget includes processing and readback. Ambiguous or stale matches produce no hint. A hint has no action reference, write permission or success verdict. The SDK performs no screen capture and sends no frames to a provider.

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

- Both `model` and optional `planner` see the same public task data. A rebound
  lookahead hint is sent only to the executor. Each slot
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
