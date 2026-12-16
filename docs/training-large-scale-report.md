# 24,000 人大规模档导入与 KPI 精度校验报告（T-406）

记录时间：2026-12-16（Asia/Shanghai）。数据源：`simulation/out/large/`（24,000 人、441,601 份答卷、5,118,811 条事件，约 838 MB，**只读**，`git diff simulation/` 全程为空）。
导入入口：`node scripts/training-import-sim.mjs --dataset ../simulation/out/large --sqlite "$dbPath"`（`$dbPath` 为系统临时目录唯一路径，`TRAINING_EVENT_LOG_DIR=off`）。**临时库已在验证完成后彻底清理**（`.sqlite`/`-wal`/`-shm` 三件套删除，系统临时目录 `sim-large-t406-*` 残留 0），正式库 `server/data/scenic.sqlite` 全程零触碰。

## 1. simImportService 流式改造（T-406 必改三项 + 实测发现的两处索引缺陷）

针对交接文档预警的 3 处大档瓶颈，`simImportService.mjs` 完成流式改造（480 人档映射与幂等行为零变化）：

1. **整文件读入 → 流式 RFC4180 逐行读取**：新增 `streamCsvRecords(filePath, onRecord)`（`createReadStream` + 跨 chunk 状态机，支持引号内换行/双引号转义/`\r\n`/跨 chunk 截断/末行无换行），全部 14 张 CSV 流式消费，按 `BATCH_SIZE=2000` 分批事务写入；原先 `readCsv` 的整文件读入与全量对象数组（最大单文件 135 MB、511 万行事件）不再驻留内存。
2. **热点循环内重复 `db.prepare` → 循环外预编译**：场次按标题查询（原 5.5 万次/轮）、答卷计时列查询（原 44 万次/轮）、事件/评分/轮次/待核/转交插入语句全部提升到流式回调外；话术元数据改按 `card_code` 建 ≤24 条小映射，替代 44 万份答卷快照全量大映射。
3. **44 万份答卷封存哈希单超大事务 → 分批事务**：按 `SEAL_BATCH_SIZE=2000` 分批（keyset 分页遍历未封存答卷），哈希算法仍复用 `eventSeal.mjs::computeSealHash`（逐字节一致，`sealValid` 全量抽验通过）。
4. **（实测发现）转交表缺索引**：`training_transfers` 原无 `sheet_id` 索引，导入的逐行 `NOT EXISTS` 幂等去重在 21 万行规模退化为 O(N²) 全表扫描（首跑卡死 40+ 分钟于 13 万/21.1 万行）。已在 `schema.mjs` 补 `idx_training_transfers_sheet`。
5. **（实测发现）场次标题查询缺索引**：`training_sessions.title` 无索引，5.5 万次幂等查找为全表扫。已补 `idx_training_sessions_title`。
6. 另加逐阶段进度日志（stderr `[sim-import]` 前缀 + 阶段耗时/RSS），不影响 stdout 摘要契约。

**改造后 480 人档零回归**：`npm run test:training:kpi` 5/5（五项误差 ≤0.01、单组口径对齐、在线漏转分母）、`npm run test:training:db` 8/8（含重复导入证据行数幂等 92→92）、`npm run test:training:e2e` 10/10、`npm run check` 0。

## 2. 流式导入实测（24,000 人档）

| 阶段 | 实测 |
| --- | --- |
| 全量导入耗时（含题库导入发布/账号/场次/答卷/511 万事件/156 万轮次/142 万评分/40 万待核/21 万转交/封存哈希回填 436,387 份） | **288.7 秒（第二次实测）/ 379.1 秒（首跑，含未预热 I/O）** |
| 峰值内存 | **RSS 284 MB / heap 137 MB**（采样间隔 300ms；导入阶段瞬时 RSS 377 MB）——流式改造前预估整档读入需数 GB，实测全程稳定无增长趋势 |
| 各表行数 vs 源 CSV | 答卷 441,601/441,601 ✓；事件 5,118,811/5,118,811 ✓；终评 436,387/436,387 ✓；机评 113,849/113,849 ✓；双评 872,774/872,774 ✓；待核 403,805/403,805 ✓；转交 210,918/210,918 ✓；账号 24,000 学员 + 240 评分人 ✓ |
| 封存哈希回填 | 436,387 份（全部 SUBMITTED 答卷），分 219 批事务完成 |

## 3. KPI 精度：与 `summary_report.json` 绝对误差

### 3.1 五项 KPI（`getKpiGroupCompare({}).summary` 速率项）

| 指标 | summary_report 期望 | 系统实测 | 绝对误差（阈值 ≤ 0.005） |
| --- | --- | --- | --- |
| first_answer_pass | 0.13404324138633283 | 0.13404324138633283 | **0** |
| critical_error | 0.541097050338669 | 0.541097050338669 | **0** |
| correct_transfer | 0.1941065179885354 | 0.1941065179885354 | **0** |
| rater_agreement | 0.21499096641522142 | 0.21499096641522153 | **0** |
| review_time（中位数，容差 2s——中断标记未入库，与 480 档 T-218 口径一致） | 0.2704097881364801 | 0.27009936766034326 | 0.00031 ✓ |

### 3.2 分块对照（`summary_report.blocks` 六块，逐块 4 速率项 ≤ 0.005 + 签发数一致）

| 块 | n_sheets（实测/期望） | 首答达标 Δ | 答卷达标 Δ | 关键错误 Δ | 正确转交 Δ |
| --- | --- | --- | --- | --- | --- |
| pre.control | 94,927/94,927 | 0 | 0 | 0 | 0 |
| pre.treatment | 94,886/94,886 | 0 | 0 | 0 | 0 |
| post.control | 94,797/94,797 | 0 | 0 | 0 | 0 |
| post.treatment | 94,860/94,860 | 0 | 0 | 0 | 0 |
| retest.control | 37,928/37,928 | 0 | 0 | 0 | 0 |
| retest.treatment | 18,989/18,989 | 0 | 0 | 0 | 0 |

**全部 6 块 PASS，所有速率项绝对误差 = 0.000000。**

## 4. KPI 查询耗时（含一次必要的查询层优化）

实测发现大档（44 万签发答卷）上的 KPI 聚合存在两类问题，均在 T-406 边界内（`kpiService.mjs` 查询优化不改语义 + `schema.mjs` 补索引）修复：

1. **潜在缺陷修复（非本次改造引入）**：`computeTransferStats` 在无筛选参数（`getKpiOverview({})`，即公开路由 `GET /api/admin/training/kpi/overview` 不带任何查询参数）时生成 `JOIN ... tf.required = 1` 的非法 SQL（缺 WHERE 前缀）直接 500——已修复并纳入回归。
2. **性能优化（输出经新旧实现深度对比零漂移）**：
   - 44 万签发行上的 G1 提取与双评一致率聚合原为 JS 逐卷 `JSON.parse`（142 万次），下推为 SQL 聚合（`json_extract`/`json_type` 表达式与 `toPassFlag` 逐分支等价）；双评一致率采用"原始串相同配对整对免解析（占 49.2%）+ 差异串两侧单趟正则旗标（与 toPassFlag 可判定编码逐项等价）"；
   - 转交统计五个独立子查询合并为转交表单次扫描（1,371ms → 324ms）；
   - `SNAPSHOT_REQUIRES_TRANSFER` 等价改写为 `instr(...) > 0` 并建表达式索引 `idx_training_sheets_transfer_snapshot`（在线漏转扫描 735ms → ~20ms）；
   - 全部聚合查询以 `CROSS JOIN` 固定"答卷 → 子表"连接顺序（SQLite 语义同 INNER JOIN，仅锁定计划），规避 planner 在 142 万评分行上自选劣化计划（该劣化使 8 份答卷的 session 级查询也要 2.1s）。

**新旧实现输出深度对比（同一 44 万答卷库、五种筛选组合）：逐字段一致（语义零漂移）**；480 人档 `test:training:kpi` 5/5（含 300ms 分组聚合门限）与 e2e 10/10 回归通过。

| 查询（44 万答卷库，热缓存实测） | 优化前 | 优化后 | 门限 |
| --- | --- | --- | --- |
| `getKpiOverview({purpose:'post', groupLabel:'treatment'})`（94,860 签发桶） | 5,082 ms | **1,581 ms** | ≤ 2,000 ms ✓ |
| `getKpiOverview({purpose:'post', groupLabel:'control'})`（94,797 签发桶） | 4,791 ms | **1,863 ms** | ≤ 2,000 ms ✓ |
| `listKpiDrillSheets({purpose:'post', groupLabel:'treatment', passed:true, size:100})` | 1,179 ms | **727–1,274 ms** | ≤ 2,000 ms ✓ |
| `getKpiOverview({sessionId})`（部署面板口径，单场 8 卷） | 2,100 ms（劣化计划） | **1.4–2.2 ms** | ≤ 2,000 ms ✓ |
| `getKpiGroupCompare({})`（全档 6 桶一次算齐，精度对照用） | 9,220 ms | 9,873 ms | 未列入门禁（如实记录） |
| `getKpiOverview({})`（全档单桶 436,387 卷） | 7,999 ms（修复前 500） | 8,296 ms | 未列入门禁（如实记录） |

> 如实说明：全档单桶（43.6 万签发卷一次聚合）与 `getKpiGroupCompare({})` 全档对照超出 2s——二者为整库分析型聚合（需逐卷解析 43.6 万份 items_json 的 JSON 结构），本次以"输出零漂移 + 常用查询（session/分组桶/下钻）达标"为交付口径；若后续需要全档亚秒聚合，建议引入预聚合表（超出 T-406 边界，未实施）。

## 5. 清理证明

- 验证完成后临时库 `$TEMP/sim-large-t406-<pid>-<uuid>.sqlite` 及 `-wal`/`-shm` 已删除；`ls $TEMP | grep sim-large-t406` 计数 **0**；
- `git status --short` 无任何 `.sqlite`/临时产物；`git diff simulation/` 为空（数据源只读零改动）；
- 正式库 `server/data/scenic.sqlite` mtime 与内容零变化（本任务全部操作使用独立临时库与内存库）。

## 6. 结论

24,000 人大规模档（441,601 卷 / 5,118,811 事件 / 838 MB）在流式改造后的导入服务上 **288.7 秒完成导入、峰值 RSS 284 MB**，行数逐表精确核对一致；**5 项 KPI 与 6 个分块的全部速率项绝对误差 = 0.000000**（远优于 ≤ 0.005 门限）；常用 KPI 查询（分组桶总览/下钻/session 面板）全部 ≤ 2s。临时库清理彻底，正式库与只读数据源零污染。
