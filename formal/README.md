# 第二层筛选的离线验证

在仓库根目录使用 Node 24.24.0 执行 `npm run verify:lean`。该入口独立于 npm test 和产品构建，只读合成数据，不访问 NEXT、模型或桌面。首次需准备本地 Lean 4.22.0。脚本依次选用 LEAN_BIN 指定的可执行文件、项目 .build 下的 macOS ARM64 工具链、PATH 中的 lean。离线使用 elan 时应预先安装 [固定版本](lean-toolchain)，或直接指定真实二进制。

本机用[官方发行包](https://github.com/leanprover/lean4/releases/download/v4.22.0/lean-4.22.0-darwin_aarch64.tar.zst)，SHA256 为 `84b21a78dc2d3b08b235178faeee4da5c650dad5a9fcafb121022a697d6c56e2`，校验后解压到 .build。无需 Mathlib 或额外 npm 依赖。

## 已证明的范围

[Lean 规格](TaskFilter.lean)直接用于执行对照。输入是当前帧、可选旧帧、任意普通候选编号列表。每帧行号独立，组键编码角色、规范化标签、层级和弹层提示。仅跟踪具有状态标记的行，状态编码 enabled、selected、value 三元组，未知值和 false 不等价。

| 性质 | 主要定理 |
|---|---|
| 任意候选列表下，弹层、带编号风险线索、新增或变化组内全部受跟踪行均进入结果 | protected_survives、new_group、changed_group |
| 合并结果恰为保护集与候选集并集，编号不重复 | combined_iff、unique_nodup |
| 非空同范围下，两帧均有该组且状态多重集不同才报状态变化。只有当前帧有该组时报新增 | changed_iff、added_iff、signal_iff、state_event、new_event |
| 同组重排不报变化。空范围、范围不一致或无历史时不生成跨帧状态、缺失或告警变化 | reordered、emptyScope、scopeMismatch、reset_events |
| 弹层集合按重数比较，变化时按当前是否为空区分两个信号。告警、范围变化和未再见到的组分别报告 | overlay_event、overlay_absent、warning_event、scope_event、missing_event |

首帧可报弹层出现。未编号的风险文本仅参与告警比较。未再观察到控件不证明它已删除。同组两个控件互换状态时，多重集相同，无法推断单个控件身份。

## TypeScript 一致性检查

[对照程序](check.mjs)调用真实 [buildControlBase](../src/host/control-base.ts) 和 [filterTask](../src/host/task-filter.ts)。每组旧帧先通过 TypeScript 生成基线，Lean 独立从合成原始行构造状态组。TypeScript 对序列化值排序再比较，Lean 使用 List.Perm。按帧内 rank 比较保护集合、合并集合和全部变化标识，忽略顺序，保留重复次数。Lean 接收实际普通候选，因此验证不依赖具体排序算法。

本机通过 25 个当前帧 × 26 种历史 × 3 种任务与预算组合，加 20 个重新编号案例，共 1,970 组，覆盖全部 7 类信号。Lean 警告视为错误，19 份定理依赖报告只允许 propext、Classical.choice、Quot.sound。另在隔离副本分别注入两处错误，漏保菜单被案例 #33 捕获，只比较状态数量被 #156 捕获。原实现未修改。

## 操作意图与版本

在单个会话和观察器生命周期内，版本由任务修订、帧序号、观察范围和快照标识构成。carry_bounds、single_use、old_read_invalid 证明只有同修订同范围的下一帧且快照变化时可以传递提示，旧读数不能因此仍然有效，连续两次合法推进不能复用首帧提示。revision_reset 和 no_displacement 分别证明改口后不引入原提示、额外候选不会挤掉原结果。

另加 3 种修订 × 4 种帧号 × 2 种范围 × 2 种快照共 48 组，与 [TypeScript 版本判断](../src/host/next-observer.ts) 和实际筛选器对照，合计 2,018 组。假设已在同一会话内取得合法的成功回执，版本字段有效且计数未溢出。事件配对、父链筛选和双读者生命周期由 Node 测试覆盖，未对宿主调度或跨进程执行作证明。

这些对照为有限样本证据。未对 TypeScript 源码全输入等价性、AX 采集完整性、风险正则、自然语言解析、排序质量或输出顺序作形式证明。新增风险文本或树样本时须同步维护合成样本的风险标注。若更改组键、状态定义或保护规则，需复查两端和反例后重新运行。
