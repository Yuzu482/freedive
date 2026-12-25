# Help test desktop frame capture

**Can your machine keep observing a changing window when the sampler pauses?**
This experiment runs the same five workers twice, first with one sampling
clock and then with a reserve clock. The order reverses for the heavy case.

All you need is **Git and Node.js 24.24.0**. No npm install, NEXT account,
desktop permissions or API key. After cloning, the example runs offline.
It uses generated frames, never your screen.

```sh
git clone --depth 1 https://github.com/Yuzu482/freedive.git
cd freedive
node experiments/try.mjs
```

## Read your result

Each character is one slot on a 30 Hz display. `.` means the primary clock
captured it, `R` means the reserve clock captured it and `-` means a miss.
A possible outcome during the simulated pause looks like this.

```text
heavy   one |..........---------------.........|
heavy   two |..........RRRRRRRRRRRRRRRR........|
```

The heavy case deliberately pauses the main clock for about half a second.
It does not put the machine under sustained CPU load. Look at both the normal
case and the heavy case, especially if the reserve made a result worse.

| Field | Meaning |
| --- | --- |
| `missed` | Missed display slots out of all scheduled slots |
| `burst` and `max` | Slots inside gaps of two or more, and the longest gap in slots |
| `reserve` | Frames actually published by the reserve clock |
| `drawn` | Frames delivered to the in-memory display sink |
| `draw-p95` | 95th percentile from publication to that sink, for drawn frames only |
| `cpu%` | CPU time of the process including workers, relative to one logical core |

The test has no timing pass mark. Even zero misses can coexist with a
skipped redraw. This short run cannot establish control recognition accuracy,
native capture performance or model speed.

[Share your result](https://github.com/Yuzu482/freedive/issues/8) in the test thread, including ties or regressions.
**[Report a reproducible problem](https://github.com/Yuzu482/freedive/issues/new?template=offline.md)**
with your OS, architecture, Node version and the six-line result block.
If it fails before printing the table, a short redacted error is enough.
Leave out paths, screenshots, hostnames and raw logs. Disclose any AI help
you used to prepare a report.

## What runs

| Stage | Source |
| --- | --- |
| Frame provenance, regional anchors and slow changes | [Packet decoder](visual-p1/protocol.ts), [tracker](visual-p1/tracker.ts) |
| Scrolling, motion layers and scheduling | [Scroll](visual-p2/scroll.ts), [motion](visual-p3/tracker.ts), [cadence](visual-adaptive/cadence.ts), [tiers](visual-tiered/monitor.ts) |
| Local controls and interference | [Task focus](visual-local/task.ts), [overlap](visual-overlap/observer.ts), [caret](visual-caret/observer.ts) |
| Ordered evidence and latest view | [History](visual-evidence/evidence.ts), [scheduler](visual-channels/scheduler.ts), [relay](visual-ingress/relay.ts) |
| Worker reuse and stale result checks | [Crew](visual-dispatch/crew.ts), [continuity](visual-continuity/continuity.ts) |
| Current-slot takeover and bounded frame sharing | [Clock](visual-cadence/clock.ts), [exchange](visual-cadence/exchange.ts), [leases](visual-cadence/leases.ts) |

This source snapshot combines the measured pixel optimizations and the two
reader paths into directly importable modules. It needs no historical
build cache. The optional Swift encoder handles synthetic bytes only.
Nothing in this directory is loaded by the NEXT plugin or authorized to
issue desktop actions.

## Additional checks

```sh
node --test tests/visual-offline.test.mjs
node --test --test-concurrency=1 "tests/visual-cadence/*.test.mjs"
```

With Swift installed on macOS, `sh tests/visual-p1/check.sh` exercises the
packet encoder and decoder. After a development install, run
`npx --no-install tsc -p experiments/tsconfig.json` to type-check the lab.

For a recording you already have permission to use, match its file name
and checksum in the [manifest](../tests/visual-recorded/media.json). Place
that file under `.build/visual-recorded/media/` and install FFmpeg and
ffprobe (the study used 9.1). For example, with `sticky0.gif` present run
`node experiments/try.mjs --clip sticky0` from the repository root.
The command verifies the original file, decoded pixels and presentation
times. No recordings are bundled or fetched. No annotations are scored in
this quick replay. See the [recording study](../docs/visual-cadence.md)
and the separate [desktop action benchmark](../docs/live-ax-comparison.md).

<a id="zh"></a>

## 中文说明

用 Git 和 Node.js 24.24.0 运行页首三条命令即可。无需安装依赖或登录 NEXT，
不会读取或操作当前桌面。程序用合成帧比较普通情况和主采集线程停顿约半秒时的表现。
`.` 表示主时钟采到，`R` 表示备用时钟接管，`-` 表示漏采。可以对比两组的漏采数、
最长连续缺口、显示 P95 和 CPU。没有固定的合格线，普通负载下的退步也很有价值。

[分享测试结果](https://github.com/Yuzu482/freedive/issues/8)，包括没有改善的情况。
[反馈可复现的问题](https://github.com/Yuzu482/freedive/issues/new?template=offline.md)
时，请只贴脱敏后的六行结果或简短报错。若用 AI 辅助整理，请注明工具和用途。
视觉实验未接入正式插件。[返回中文首页](../README.md)
