# Can a second clock prevent long gaps in desktop observation?

**Sometimes.** When the main sampler paused frequently, a reserve worker
reduced the number of slots lost in consecutive gaps from 2,581 to 122.
The longest gap grew from **19 to 29 slots**. With no injected pauses, the
reserve worker missed more targets in both runs. The plugin does not enable
this experiment.

[Try a synthetic replay](../experiments/README.md) · [Clip-level rows](cadence.csv) · [Target-level rows](cadence-targets.csv) · [Checks](../tests/visual-offline.test.mjs)

## Results from recorded desktop demos

Each cell compares **single clock → dual clock**. Each row below covers
13,104 display slots and 144 target events per arm. The same recordings and
annotations recur across rounds. CPU is the whole process as a percentage of
one logical core. P95 measures successful target recognition, including wait
time. A missed target contributes to the hit count denominator.

| Condition | Missed slots | Retained keyframes | Target hits | Hit P95, ms | CPU, % |
| --- | ---: | ---: | ---: | ---: | ---: |
| No injected pauses | 119 → 88 | 143 → 141 | 139 → 137 | 58.31 → 84.32 | 20.25 → 20.17 |
| Intermittent pauses | 893 → 94 | 130 → 142 | 124 → 138 | 58.31 → 62.79 | 18.73 → 19.87 |
| Frequent long pauses | 2,591 → 146 | 112 → 142 | 107 → 142 | 83.21 → 68.21 | 18.05 → 19.79 |
| Partially overlapping pauses | 2,608 → 507 | 114 → 140 | 108 → 134 | 85.23 → 71.92 | 17.93 → 20.31 |
| No pauses, reversed order | 56 → 67 | 143 → 143 | 141 → 140 | 63.47 → 72.36 | 21.05 → 20.45 |
| Long pauses, strict timing recheck | 2,746 → 137 | 110 → 143 | 102 → 143 | 74.99 → 72.75 | 18.98 → 22.31 |

The main heavy run had 389 → 21 gaps of two or more slots. The 95.27%
reduction applies to **slots inside such gaps**, not every missed slot,
desktop latency or model tokens. The initial single-clock arm sampled once
across a pause boundary. A stricter repeat rechecked that boundary and
reversed run order. Lost slots in consecutive gaps fell from 2,717 to 126.
If both clocks stall, or if the source stops producing frames, neither
clock can recover missing images.

## Scope and reproducibility

- On macOS arm64 with Node 24.24.0 and FFmpeg 9.1, we replayed
  [12 public demos](../tests/visual-recorded/media.json) at their original
  speed, four each from browsers, editors and Blender. Frames used 115%
  spatial scaling and a 30 Hz display clock. We limited when the sampler
  could run, without saturating the machine.
- Each arm used five workers. A reserve worker could acquire the **current**
  slot after a 4 ms grace period, or 1 ms for a continuing takeover.
  Per-generation checks reject late frames. A missed sample stays missing.
- An annotated keyframe counted as retained if it reached ordered history
  within 250 ms of its source image. A target hit required an eligible
  before/after comparison, intersection over union of at least 0.5 and
  a readable result before the freshness deadline. Carrying a delayed
  hint between frames had a tighter 140 ms limit. The P95 uses nearest rank
  on the earliest successful hit per target.
- The CSVs contain **624 clip runs and 936 paired target observations**,
  including two smaller `recorded` comparisons replaying a prior gap pattern.
  A blank hit time means a miss. `base` is single clock and `both` is dual.
  Divide summed `cpu_us` by summed `wall_us` for the process CPU fraction.
  Each clip is identified by batch, load, round and clip ID.
- The [offline example](../experiments/try.mjs) runs the sampler and measures
  publication to display. It uses the stricter single-clock check. The
  historical experiment also scored annotations. The two latency measures
  answer different questions. Run `node --test tests/visual-offline.test.mjs`
  to check the exported numbers without downloading recordings.

## 中文摘要

备用时钟只在还能取得当前画面时有用。频繁长停顿下，两帧及以上连续缺口涉及的
时隙减少 95.27%，目标命中从 107/144 提高到 142/144。最长缺口却从 19 增至
29 个时隙。两次普通负载回放的命中数都略低，识别 P95 都更高。示例使用合成帧，
只测采集和显示。录像实验的目标命中率按标注另算。视觉实验保持离线，未接入插件。
