# Art Design Pro 底座组件验证记录（T-110）

验证时间：2026-12-15
历史样例页 `web/src/views/admin/training/_art-smoke.vue` 已按 T-301 移除。以下 T-110 记录保留为组件验证依据，实际页面复验见 [T-315 F](phase3-review-handoff.md#repairs)。
机检：`pnpm type-check`（0）、`npx eslint src/views/admin/training/_art-smoke.vue`（0）、`pnpm build`（0）。
参考实现：CitongGuard `b49cf82` 的 `MemberDirectory.vue`（四段式骨架）、`art-design-pro` 上游 `src/views/examples/tables/index.vue`。

## 2.0 节组件逐项结论

| 组件/钩子 | 位置（`web/src/components/core/`） | 验证结论 | 注意事项 |
| --- | --- | --- | --- |
| `ArtSearchBar` | `forms/art-search-bar` | 可用 | `items` 写 `{ key, label, type: 'input'\|'select', props }`；`@search`/`@reset` 直接绑定 |
| `ArtTableHeader` | `tables/art-table-header` | 可用 | `v-model:columns="columnChecks"`；`#left` 插槽放页面标题与主操作 |
| `ArtTable` | `tables/art-table` | 可用 | 透传 `el-table` 属性；`useSlot` 列配同名 `#插槽名="{ row }"`；服务端分页绑 `:pagination` + `@pagination:size-change`/`@pagination:current-change`；插槽解构出的 `row` 未使用会触发 `vue/no-unused-vars` |
| `ArtButtonTable` | `forms/art-button-table` | 可用 | 内置 `add/edit/delete/view/more` 图标按钮，emit `click` |
| `ArtForm` | `forms/art-form` | 可用 | `items: FormItem[]`（`key/label/type/props/span`），`v-model` 绑表单模型 |
| `ArtExcelExport` | `forms/art-excel-export` | 可用 | 简化契约用 `:headers="{ prop: label }"`；`:columns` 需要 `Record<string, ColumnConfig>` 结构 |
| `ArtStatsCard` | `cards/art-stats-card` | 可用 | `title/count/icon/iconStyle/description`；`description` 为必填 |
| `ArtRadarChart` | `charts/art-radar-chart` | 可用 | `indicator: { name, max }[]`、`data: { name, value: number[] }[]`；`height` 为**字符串** |
| `ArtDualBarCompareChart` | `charts/art-dual-bar-compare-chart` | 可用（仅限正负双向发散对比） | 实际 props 为 **`positiveData`/`negativeData`/`xAxisData`**（`chart.ts` 内 JSDoc 仍写 topData/bottomData，以运行时类型为准，已记录）；**语义红线**：源码第 112 行强制将 `negativeData` 取负（`val > 0 ? -val : val`）画在 X 轴下方，且默认 `yAxisMin: -100, yAxisMax: 100`，仅适合"增减差值/偏差"类正负发散对比；首测与复训通过率等**双正向并列对比**在 Phase 3（T-308）须改用 ECharts 分组柱图或 `web/src/components/training/` 业务组件实现 |
| `ArtLineChartCard` | `cards/art-line-chart-card` | 可用 | 必填 `value/label/percentage/chartData: number[]`（趋势迷你折线数据） |
| `ArtRingChart` | `charts/art-ring-chart` | 可用 | `data: { value, name }[]`；`height` 为字符串 |
| `useTable` | `hooks/core/useTable.ts` | 可用 | 首个业务使用方；hooks **不在 auto-import 范围**，需显式 `import { useTable } from '@/hooks/core/useTable'` |
| `useTableColumns` | `hooks/core/useTableColumns.ts` | 无需单独使用 | `useTable({ core: { columnsFactory } })` 已内部生成并返回 `columns`/`columnChecks`，列表页直接解构即可（独立使用仅适用于不经 useTable 的静态表） |
| `ArtPageContent` / `ArtResultPage` / `ArtException` / `ArtTimelineListCard` / `ArtDataListCard` | `layouts/`、`views/`、`cards/` | 已注册可用 | `components.d.ts` 全量列出；本样例页未逐一渲染，T-303/T-306/T-309 使用时按需回归 |

## 关键契约（供 T-214 / T-302~T-309 服务端接口对齐）

1. **分页响应契约**：`useTable` 默认响应适配器接受 `{ records, total, current?, size? }`（`Api.Common.PaginatedResponse`）。实训域服务端列表接口统一返回该结构，字段名不得另起炉灶。
2. **分页请求契约**：请求参数默认以 `current`（页码）/ `size`（每页条数）为键（`tableConfig.paginationKey`），与 `ArtTable` 的分页事件名对应。
3. **列定义**：`columnsFactory: () => ColumnOption[]`；`useSlot: true` 的列必须有同名插槽；`fixed: 'right'` 用于操作列。
4. **自动注册**：Art 组件由 `unplugin-vue-components` 自动注册，页面**不手写组件 import**；hooks 与工具函数仍需显式导入。
5. **已发现的坑**：
   - `ArtDualBarCompareChart` 文档与实现不一致（positiveData/negativeData 才是真名）；且为**正负双向发散柱图**（negativeData 被强制取负画在 X 轴下方），双正向并列对比（首测/复训、对照/系统组）禁止复用，Phase 3 改用 ECharts 分组柱图或业务组件；
   - 图表类 `height` 是字符串属性；
   - `searchParams` 若不解构使用，ESLint 会报未使用变量（按需解构）；
   - 表格插槽解构 `{ row }` 未使用同样报错（操作列无参时直接写 `#operation`）。

## T-315 列表交互复验（待修复）

`84a325a` 的题卡、场次、复训查询和 KPI 点击均出现过界面筛选已变化但没有新请求的情况。以 `web/src/hooks/core/useTable.ts` 的对外返回值为准。

| 操作 | 已核实行为 | 业务页注意事项 |
| --- | --- | --- |
| `replaceSearchParams(next)` | 替换条件并把页码重置为 1，不发请求 | 处理查询或下钻时，随后调用返回的 `getData()`。不要只替换参数 |
| `getData()` | 对应内部 `getDataByPage`，返回首页并按当前条件重新取数 | 以网络参数、返回总数、实际行和页码一起验收 |
| `resetSearchParams()` | 恢复初始参数并取数 | 若默认题库是异步加载的，确保复位仍保留正确版本，避免重复请求 |
| `refreshData()` | 刷新当前数据 | 避免和初次自动加载重复调用，处理旧响应晚到 |

主列表沿用四段式骨架，业务页显式导入 `useTable`，不改共享 hook 和核心组件。补查版本列表、KPI 下钻表、实时监控表的组件使用。联调时发布两个版本，核对当前版本显示 24 张卡而非混入另一个版本。导出范围、KPI 指标与分组应和当前筛选一致。
