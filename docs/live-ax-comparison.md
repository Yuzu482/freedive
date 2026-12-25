# When did the first checkbox actually change?

In a macOS experiment with a stable window layout, the median first checkbox
change took **1.51 s** with Freedive’s dual-engine configuration. Stock NEXT
Computer Use took **4.36 s**. These are historical measurements from a test
host with automatic approval replies. They do not predict a user's wait for a
prompt, a model or a specific app.

[90 anonymized trials](live-ax.csv) · [Recalculate the summary](../tests/visual-offline.test.mjs) · [Project status](STATUS.md#en)

## Stable windows

We ran four explicit checkbox tasks six times each. All three configurations
completed 21 of the 24 blocks. The medians and totals below use exactly those
21 matched blocks. The completion column includes **all** attempts.

| Configuration | Completed | First change, median | Final response, median | Total response time |
| --- | ---: | ---: | ---: | ---: |
| N · stock NEXT Computer Use | 21/24 | 4.363 s | 11.311 s | 239.807 s |
| S · Freedive, single engine | 24/24 | 1.694 s | 6.857 s | 149.048 s |
| D · Freedive, dual engine | 24/24 | 1.511 s | 4.307 s | 93.969 s |

Total response time fell by **60.81%** from N to D across the paired blocks.
This uses the sums in the last column. Comparing only medians gives a different
percentage. N stopped on a denied read in one block and stale references in two.
The CSV keeps those rows, including elapsed time to the response.

## Where the advantage disappeared

| Additional test | N | S | D |
| --- | ---: | ---: | ---: |
| Move the next target after the first action | 3/3 | 3/3 | **0/3** |
| Offer 12 checkboxes | 2/3 | 3/3 | 3/3, all via fallback |

When a target moved, D stopped after its first verified change. The shorter
time to that stop is a failure, never a successful speedup. In the large
window the planner exceeded its candidate limit and used the single engine.
These observations describe the tested configuration on 2026-12-22.

## How the comparison worked

- **Environment.** A local macOS AppKit fixture, real Accessibility (AX) reads
  and writes, DSH NEXT 2.0.29-next, DSH 0.3.0-rc.3 and live DeepSeek Flash.
  The test adapter restricted discovery to the isolated app and window.
  The app stayed in the background. No foreground switch was measured.
- **Inputs.** Each block used the same task and visible controls for N, S and D.
  S added prefetching, task filtering and shorter tool commands. D also
  allowed independent first steps, compact requests, a concurrent planner and
  a verified reply without another model summary when eligible. This compares
  whole configurations. It cannot isolate the contribution of any one change.
- **Timing.** The host, window and model catalog were already ready. The clock
  started at task submission and included agent creation, observation,
  inference, per-action approval with an automated reply and execution.
  The fixture timestamped the actual first change. Verification required a
  fresh AX read agreeing with the fixture. Timing ended when the agent
  completed or Freedive returned its response.
- **Data.** Blocks 1–24 are the stable cases. Blocks 25–30 alternate layout
  changes and large windows. Empty cells indicate unavailable milestones.
  Token totals include cache reads. The CSV omits prompts, private session
  data, window identifiers and credentials.

Run `node --test tests/visual-offline.test.mjs` to check the reported values
from the exported rows. This local check uses no live account. Repeating a
live benchmark would require an isolated host and the original app fixture.

## 中文摘要

这次测量从收到任务起算，首步取 AppKit 复选框实际变化的时间。三组都使用真实
DeepSeek Flash、NEXT 和 AX，并由测试端逐次应答审批。稳定布局共 24 组，
表中耗时只计算三方都完成的 21 组。累计耗时从 239.807 秒降至 93.969 秒，
减少 60.81%。窗口重排时，当时的双引擎配置三次都停在第一步。窗口有 12 个
候选控件时，三次都回退到单引擎。数据不包含人工确认或冷启动耗时。
[返回首页](../README.md)
