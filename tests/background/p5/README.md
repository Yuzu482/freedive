# External window acceptance

Run from the standalone checkout with Node 24. The ordinary offline suite,
`npm test`, uses synthetic window and AX replies. It never operates a desktop.

## Reproducible background check on macOS 14+

- `npm run test:p5:apps` checks both installations without opening either
  application. Exit code 2 means a gate is missing. A successful inventory
  alone cannot establish desktop isolation.
- `npm run test:p5:external` requires existing accessibility, event-posting and
  screen-capture access in an unlocked session. It builds the helpers and a
  separate AppKit application. The target has no SDK, screenshot endpoint,
  input command or accessibility control for the button. Each process starts
  with a randomly positioned target. AppKit callbacks are counted only by
  the test harness after submission. Approvals are scripted for these
  disposable windows only.

The fixture cannot activate. It orders an invisible window, verifies that it
is outside all displays and only then draws it. The native helper checks the
same restriction. No system-wide input or focus fallback is permitted.
The test requires an exact down/up pair and a stable independent effect in
the three positive cases. Rejection, movement, a new panel, a competing
glyph or a different window must stop the action. Ignored and transient
effects must never complete. A stale frame is a failed acceptance run even
if the refusal was safe.

## Motion comparison

Run `npm run test:p51:strict` and `npm run test:p51:motion` separately under
the same conditions. Both exercise a moving strip, a blinking caret,
a repainted patch and all three together. The first command measures
the default guard. A safe stop is a measured miss in this control group.
The second requires successful independent callbacks, approvals and
verification for all four, then exercises denial, changes near either
witness, a new copy, a broad redraw, sparse scattered changes and
a post-click change near the button. That last case must report an
unverified attempt even if the lamp turned on. Count the child’s callbacks
separately from SDK dispatch attempts. Paint counters describe draw calls
in the child. They cannot prove which individual draws the compositor
supplied to each read.

## Paired reference check

Run `npm run test:p52:adaptive` under the same macOS background constraints.
It builds the SDK and runs `node tests/background/p5/verify.mjs --isolated --adaptive`.
Each case has a new, non-activating offscreen child. After authorization and
AX inspection, a separate read-only helper takes one frame of that window,
then closes before submission. The fixture defines its two state changes
in advance as separate 180-degree glyph rotations. The test checks both
original glyphs against the fixture designs and computes the expected
post-action frame in memory. No result capture supplies a reference.

The positive case requires a single AppKit down/up pair while a narrow
strip moves, a caret blinks and a small region repaints. Rejected approval,
an added mark inside the protection ring and a dense high-contrast patch
elsewhere must produce no input. The final case changes only the button
after a real click. It must remain unverified with no visual receipt.
Approval text, audit phases and callback counts are checked independently.
This tests a controlled AppKit fixture. Stock applications still require
the separate desktop procedure below.

## Parallel read-only checks

Compare `npm run test:p53:staged` with `npm run test:p52:adaptive` in separate
runs. Both use the same calibration, five cases and acceptance assertions.
The former passes `staged:true` only to the kernel under test. The calibration
pipe still takes one independent frame. Count setup failures, early stops,
approval rejections, actual callbacks and successful verification separately.
Keep the first failed run when collecting repeat samples. Rebuild the SDK
and both helpers together. The original wire format remains the default.

## Staggered start for slow accessibility reads

Run `npm run test:p54:paced` and `npm run test:p53:staged` in alternating
order, without another desktop test running. They use the same helpers,
fixtures, separate calibration, approval checks, post and readback.
`staged:'paced'` changes the launch time of the preflight only. Its first
estimate comes from the AX read after binding. It adjusts to the difference
in arrival times, with a maximum scheduled lead of 30 ms. A fast reply
ends the delay immediately. The first read after a post has a separate
allowance for a burst of work in the receiving app. This schedule cannot
alter the source timestamp, extend either lease or release a failed action.

To distinguish a genuine interference rejection from a timeout, run
`npm run test:p54:paced -- --timing` and
`npm run test:p53:staged -- --timing`. These runs build the two helpers with
`-D FREEDIVE_WINDOW_TIMING` and collect their stderr separately in the
temporary fixture directory. The ordinary SDK bridge discards stderr.
The timing build includes a filtered `diagnosis` in each result. A missing
check, an expiry, or a failure to see the expected change on the third
frame fails the timing test. The ordinary callback, approval and audit
checks still apply. Separate timing runs from regular latency results.
Neither helper emits timing records in a regular build.

- The window helper records microseconds since the first timed request.
  Compare `ptsUs - primeEndUs` against 60 ms and `ptsUs - primeStartUs`
  against 120 ms. `requestUs`, `callUs`, `receivedUs` and `copiedUs`
  separate the preflight, system call and pixel copy. Failed operations
  can lack later fields. Check the recorded `reason` and `phase` before
  attributing expiry to a particular limit.
- The driver reports cumulative microseconds from the start of each
  scan. `leaseAgeUs` is the age at entry to a validation scan. A completed
  scan can still fail comparison against the original snapshot. Never
  subtract a driver offset from a window timestamp.
- Score the SDK result and the fixture's physical callbacks separately.
  An unsuccessful final confirmation stays unsuccessful even if a prior
  read verified a change. A stop before an intended denial never counts
  as a tested rejection. Retain early stops and list incomplete setups.

## Balancing time for capture and AX validation

Compare `npm run test:p55:balanced -- --timing` against
`npm run test:p54:paced -- --timing` in both orders. Rebuild both helpers.
With the same sources this isolates the SDK schedule. To compare whole
versions, use separate copies of the sources and their matching helpers.
Run without `--timing` for ordinary latency measurements.

- `diagnosis.summary.minEntrySpareUs` is the smallest remaining time at
  entry to a driver validation. `minExitSpareUs` includes time joining
  workers after a stop. Negative values show how late the scan returned.
  A partial scan never qualifies as a successful comparison.
- For one scan, use `siblingElapsedUs` for the whole batch. Read and action
  counts, peak concurrency and the longest individual requests explain
  slow batches. Durations can overlap. The window helper's
  `rootCheckedUs - axBeginUs` measures its own application and root checks.
- `minPrimeSpareUs` takes the smaller remaining time from the two preflight
  deadlines at the source timestamp. `failedAX` and `failedWindow` identify
  the stopping phase when available. Timing evidence alone cannot prove a
  click. Continue to require callbacks, audit phases and independent results.
- `initialFrameGapUs` measures the interval between the first two source
  timestamps. A pair can expire even when each of its scans meets its own
  deadline. The SDK also checks the spacing between AX replies. If either
  interval already exceeds 120 ms, the balanced schedule stops before the
  next capture or transfer. An incomplete pair cannot establish a denial.

## Paired captures and first visual receipt

With the same offscreen requirements, run `npm run test:p56:paired -- --timing`.
Rebuild both helpers. Compare with `npm run test:p55:balanced -- --timing`.
The two full initial captures now need three driver scans. The first
`validateCanvas` also supplies the next revision. The second prime must
carry exactly the window check times from the first frame. The second
validation, fresh checks after approval and final review still run.
Each snap joins its own read-only permission probes. Compare
`permissionStartUs` and `permissionEndUs` with `beginUs` to measure the
overlap. These offsets belong to the window clock. Always check the 60 ms
idle and 120 ms total budgets against the original evidence.

In P5.7 the post-check of frame three also supplies the preflight for
frame four. Compare the two original timestamps on `frame` (3), `prime`
(4) and `review` (4). The SDK can finish validating frame three before
the preflight reply arrives. A cancelled, failed or stale preflight must
prevent review and input even if the audit already recorded a dispatch
attempt. The review must acquire fresh pixels inside the writer queue.
Measure the 120 ms age of frame three and the 60 ms age of frame four
at the native post, including the last independent window check.

P5.8 paired timing requires the fourth permission probe to start at or
after the fourth `prime.beginUs`. It must complete before capture. Compare
`summary.review.permissionBeforeStartUs` with `permissionWaitUs` to separate
work done before review from the visible permission stage, which also
checks the session and AX trust. The two
`*SpareUs` fields use the native `reviewCheckedUs` clock. The separate
`*SpareAtEndUs` measurements use the end of the helper request, even on a
timeout. A failed review provides no evidence of a press.

For a paired press, the new input check starts inside the press and joins
after the final AX read. Inspect `summary.press.permissionAxOverlapUs` and
both remaining times at `postUs`. An older trace may explain a failure but
cannot confirm these new checks. Score each build with its own verifier.

For P5.9, inspect `diagnosis.summary.thirdValidation` on paired runs.
The driver sequence identifies the scan after frame three. The largest
batch in the run can belong to another frame. A missing scan or runtime
counter stays absent. Compare the same input and helper builds together.

- `siblingElapsedUs` spans the entire sibling batch. `siblingLastStartUs`
  is the offset of the last direct child’s first attribute request.
- `siblingBusyUs` measures the union of query intervals. `siblingWorkUs`
  counts their sum, including overlapping waits. Their difference is
  `siblingOverlapUs`. These durations include AX calls and local handling.
  They do not measure CPU usage or time spent inside the target alone.
- `siblingIdleUs` includes the time before any query and between queries.
  It also includes `siblingJoinUs`, from the last reply through batch
  completion. `siblingZoomUs` measures the span of the zoom job, including
  any admitted group queries. These numbers can overlap.

The scheduler can lower the validation worker cap for a matching small
tree. Check read and action counts as well as peak concurrency. An order
change can stop the driver before it queries the new children. Both the
original validation deadline and independent input checks still apply.

For P5.10, `arm` stages a pending request. Only `prime` for frame three
can consume it, and that prime must still show a complete window AX pass.
In paired timing builds `armAcceptedUs` must fall between the end of frame
two and the beginning of that prime. `summary.armToPrimeUs` measures this
pending interval after the helper accepts the request. It excludes human
approval and cannot establish that a grant was released.

For the five-child layout, check `summary.thirdRootLanes` and the helper's
`rootChildren` and `rootActionReads` against its review and press records.
The lane count is a configured limit. The driver's `siblingPeak` records
simultaneously active calls, including nested queries. Each process reads
its own attributes and actions. Compare both replies on the SDK clock.
Native offsets in different processes have different origins.

For P5.11, run `npm run test:p511:overlap` with and without `-- --timing`.
Use `npm run test:p56:paired -- --timing` as the control. Both use the same
five cases and single-use approvals. Only the overlap schedule allows one
`prefetch` between the fourth prime and review. It restores the window
helper's three-worker cap for the third frame only so that capture can
start while the driver's separate scan runs. The driver keeps its own cap.
Compare `summary.prefetch.primeIdleUs` with 60,000 and
`endToReviewStartUs` with the time remaining on both frames. The review
must consume the same request and source timestamp and run its own AX pass.
Inspect `summary.press` for actual time left at posting. A header, a
dispatch record or a successful review alone cannot establish a click.

For P5.12 use the same overlap commands. Compare both versions with
their own helpers, then compare against the paired control. The review
and press samples are independent. Each records the display and CG
window checks alongside the application catalog read. Only review can
start reading the pinned window at the same time. In press the window
comes from the newly checked catalog. A five-child root with one action
list uses two workers in these two passes. Keep the input counts equal
when comparing completed batches.

To exercise that shape on the non-activating fixture, run
`npm run test:p511:overlap -- --timing --siblings`. The fixture exposes
one passive AX group beside the four window controls. The button and
indicator remain pixel-only. For both the positive and partial changes,
each complete pass must report five children, one action-list read and
two workers. The test fails if the window layout differs, a check expires
or input disagrees with the independent callbacks. This reproduces the
query shape only. Measure target-app AX service time separately.

A sixth case, `adaptive-ax-change`, changes only the fixture group's
AX role after SDK review and immediately before forwarding the single
press request. It uses the private test transport with the same native
helper, monotonic clock and approval flow. No reply is synthesized. The
last scan must enter the child batch and return `stale` within both
deadlines. Require zero down/up callbacks, zero receipts, no post and no
success. The dedicated `roleStop` check scores this refusal independently
of `diagnosis.confirmed`, which stays false for an incomplete native scan.

- `identityPrefixUs` ends at `axBeginUs`. The `axToDisplayUs`,
  `axToAppReadUs` and `axToWindowReadUs` offsets share this origin.
  Their intervals overlap. The root stage includes the join with the
  display check. Only `rootBatchUs` isolates direct sibling reads.
- `review-ax` and `post-ax` signal that a new AX call was refused after
  expiry. `axStopUs` records the observed cutoff. Outstanding reads can
  finish later. A truncated batch has no completion time. Do not report
  an early stop as faster completion of a full scan.
- Compare `thirdSpareAtGateUs` and `fourthSpareAtGateUs` at the original
  post-time check. A negative value prevents input. Only a successful
  pair can record `postUs`. Confirm the independent application response,
  receipt, verification, completion approval and audit separately.

For P5.13, use the same overlap and paired commands. In overlap mode a
validated third frame header and payload can start the read-only fourth
permission probe while the SDK matches pixels. A mismatch ends the attempt
without prefetch. Only a bound five-child root with one action list can
use five workers during the third closing check. Review and press still
use two workers each on this layout and perform separate reads.

Inspect `thirdComparison` and `fourthComparison` for native pixel check
duration, actual overlap with AX and time from the completed window check
to the join. Comparison can finish before AX begins. The join includes any
remaining permission wait. Compare `review.thirdToStartUs` and
`review.fourthToStartUs` on the same sample. Both start at the original
presentation timestamps and include time in transit. Report samples that
never reached review separately. An earlier prefetch can consume more of
the fourth frame's budget while waiting for the third guard.

Run `npm run test:p56:compare` with and without `-- --timing` to collect
six positive trials per schedule in a single build. The two runs use
opposite orders, ABBA and BAAB in alternating blocks, with A for balanced
and B for paired. Each trial gets a new process, home, journal and session.
Report incomplete calibrations separately and count early stops as misses.
Use the five-case runs for denial, interference and partial changes.

Correlate the first actual down/up, the SDK receipt, later verification and
final approval separately. A missing review or press reply may report
`failure.at=dispatch`. Loss of the first visual witness after a successful
post reports `receipt`. The partial case must stop at pixel comparison.
None of those observations authorizes a retry. To reproduce the historical
Blender timing budget without launching an app, build the SDK, then run
`node --test tests/gui/external.test.mjs tests/gui/capture-timing.test.mjs`.
These synthetic timings cannot demonstrate a real Blender click.

## Separate machine for stock Blender and Zed

Use a fresh disposable macOS desktop with no personal data or existing
sessions, external network isolation and a separate trusted control console.
The foreground path can interrupt work. **Do not use it on a work desktop.**
The tests require the signed Blender 5.3.1 and Zed 1.33.0 installations under
`/Applications`. A new profile, a hidden window, environment variables or a
second Space alone do not isolate input.

1. Review the host, app signatures and three or four patterns. Use an
   unmodified empty scene or empty project. The only intended changes are
   hiding Blender viewport overlays or showing the Zed project panel.
   A human must confirm that the template and resulting point are harmless.
2. Run `npm run build:sdk` and
   `node packages/core/native/build.mjs --external .build/freedive-driver`.
   Check a local, owner-only template file with
   `npm run test:p5:profile -- blender /absolute/path/to/profile.json`
   (or `zed`). This test validates structure only. It launches no application.
3. Only after independently verifying all isolation conditions, declare
   `FD_TEST_DESKTOP=dedicated-disposable-macOS`,
   `FD_TEST_APPS=unused-with-no-personal-data`,
   `FD_TEST_ACCOUNT` equal to the isolated account's short name and
   `FD_TEST_NETWORK=isolated-no-internet` in the control console.
   Re-run `npm run test:p5:apps`. A clean inventory does not grant approval.
4. From that separate TTY run
   `node tests/background/p5/dedicated.mjs --dedicated blender /absolute/path/to/profile.json`.
   Use `--dedicated-motion` in place of `--dedicated` to test the opt-in
   motion guard. Keep the same operator review and isolation requirements.
   Use `zed` for the second trial on a fresh machine snapshot. The runner
   asks before launching one child. Dismiss startup panels manually, arrange
   the single window to match the templates and keep it frontmost.
   Confirm readiness only if the initial state and window are correct.
   Recheck the exact approval text. Each action and the final result have
   separate IDs. Any other answer refuses. No existing PID can be supplied.
5. Check the resulting application state independently. Require `done`,
   one dispatch, one visual receipt and one verification. A runner timeout,
   delegation to a different process, a missing control, a newly exposed
   AX widget or a hidden effect is never success. A post may have reached
   the application even when there is no visual receipt. Never retry blindly.
   Review the private journal, retain only sanitized results and discard
   the isolated machine snapshot after inspection.

### Dedicated paired check

To exercise the initial pair on Blender or Zed, follow the same dedicated
setup and human checks above. Use a private profile and validate it first
with `node tests/background/p5/dedicated.mjs --check-paired-profile blender /absolute/path/to/profile.json`.
This command opens no application and checks both scenes locally. It
cannot establish that they belong to the intended target.

Use `--dedicated-paired` in step 4. The separate console accepts the new
child's current CGWindowID, or `AUTO` for unique-window selection. An
explicit ID lets the helper track eligible hidden auxiliary windows. The
child must still be frontmost. The operator must review each approval and
the independent result. The console reports the effect and any failure
stage. A profile cannot specify a PID, a window ID or an approval.

### Local template format

Use a JSON object with `app` (`blender` or `zed`), `button`, `before`,
`after` and optionally `buttonAfter`. Each pattern has integer `width` and
`height` from 6 through 128 and `bgra`, canonical base64 of exactly
`width × height × 4` opaque bytes in BGRA order, row-major, in sRGB. Include
`area` with integer `x`, `y`, `width` and `height` on all but `buttonAfter`.
Use the full window at one pixel per point, origin at top left. Areas must
fit their patches, start at least three pixels from the edge and be at
most 256 pixels on each side. Avoid title bars and resize edges.
Use an unchanged three-pixel border around each template. The indicator
has a fixed area and dimensions distinct from the button. Its two patterns
must be visually exclusive. For a toggle, include a different same-size
`buttonAfter` face. For dim text the original result pixels must match exactly. A change in the button alone cannot count. Avoid repeated
grid lines, solid empty areas or animated content. Profiles are local inputs
and are never bundled with the SDK. No stock-app template is certified yet.

For paired mode only, require `buttonAfter` and add `referenceFrames`
containing exactly `before` and `after`. Each is the entire trusted window
with `width`, `height` and canonical base64 `bgra`, without an area. Use
matching dimensions up to 4,096 × 2,160 pixels in total and at most 16,384
per axis. Both hits must clear the title bar (44 points) and the other
three edges (8 points). The owner-only regular file (mode 0600) must fit in 96 MiB.
Keep all four patches and both frames local. Never commit or upload them.
The ordinary profile reader keeps its 400,000-byte limit and rejects
full-window fields.
