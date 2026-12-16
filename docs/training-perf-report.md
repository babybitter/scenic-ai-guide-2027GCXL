# 实训域性能压测报告（T-403）

记录时间：2026-12-16（Asia/Shanghai）。压测入口：`npm run bench:training`（`server/scripts/bench-training-perf.mjs`）。
重复运行策略：每次运行在系统临时目录创建唯一独立 SQLite 库（`bench-training-t403-<pid>-<uuid>.sqlite`），`finally` 中停服、断开全部 SSE、`closeDb()` 并仅删除本次库与 `-wal`/`-shm` 旁文件；实测三次运行后系统临时目录 `bench-training-t403-*` 残留为 0。全程未触碰 `server/data/scenic.sqlite` 与 `simulation/out/**`。

## 1. 压测环境

| 项 | 值 |
| --- | --- |
| 主机 | Windows 10 x64（10.0.19045） |
| Node.js / npm | v25.8.0 / 11.11.0 |
| 运行模式 | 离线 mock（`DEMO_MODE=true`、`LLM_PROVIDER=mock`、`ASR/TTS_PROVIDER=mock`，`.env` 默认配置） |
| 数据库 | 独立临时 SQLite 文件（WAL 默认），加载 `app.mjs` 前显式 `process.env.SQLITE_PATH=<tmp>` |
| 事件镜像 | `TRAINING_EVENT_LOG_DIR=off`（不写 NDJSON 镜像） |
| 题库 | `simulation/question_bank/lingshan_consult_bank.v1.0.0.json`（24 卡，导入 → 校验 → 发布） |
| 服务端口 | 回环随机端口（`port: 0`） |

## 2. 压测 1：50 并发 SSE 推送延迟与连接回收

**构造**：25 名学员 + 1 名教员；25 个独立结业测场次（每场 1 学员 × `SC-05` 单卡，显式 `cardIds`）；25 个学员连接订阅 `GET /api/training/sheets/:id/stream`，25 个教员连接订阅 `GET /api/admin/training/sessions/:id/stream`；每份答卷以单批 `POST /api/training/sheets/:id/events` 写入 200 条事件（100 SEARCH + 50 EVID_SELECT + 20 MAT_OPEN + 30 FIRST_ANSWER，共 5,000 条），25 批并发提交。延迟口径 = SSE 帧客户端到达时刻 − 该答卷批次 POST 发起时刻。

| 指标 | 答卷频道（5,000 帧） | 会话频道（750 关键事件帧） |
| --- | --- | --- |
| P50 | 186.65 ms | 186.83 ms |
| **P95** | **195.21 ms（阈值 ≤ 1,000 ms）** | **195.44 ms** |
| P99 | 196.54 ms | 196.78 ms |
| max | 196.67 ms | 196.79 ms |
| avg | 184.94 ms | 185.39 ms |

- 5,000 条事件端到端写入 + 推送总耗时 261 ms；帧序连续无空洞（断言各答卷帧覆盖全部 200 条 seq）。
- **连接回收**：全部 50 个连接 `abort()` 后轮询 `countSubscribers()`，残留订阅数 = **0**（无句柄/内存泄漏）。
- 说明：P50≈avg≈185ms 为批量 200 条事件的整批写路径耗时（单事务批量入库后整批推送），非单帧发送瓶颈；远低于 1,000 ms 阈值。

## 3. 压测 2：单卷评分引擎（100 次，4 类场景轮转）

**构造**：从题库构造 `SC-05`（source_conflict）/ `IG-02`（info_gap）/ `FC-01`（fact_clarify）/ `RC-01`（route_constraint）四份完整 `ScoreInput`（含轮次、事件与处置），预热 1 次后轮转调用 `evaluateSheet()` 100 次；`sheetPass` 分布 75/100 达标（混合命中/缺陷路径，规则真实运算）。

| 指标 | 值 |
| --- | --- |
| P50 | 0.11 ms |
| **P95** | **0.38 ms（阈值 ≤ 50 ms）** |
| P99 | 0.70 ms |
| max | 0.80 ms |
| avg | 0.15 ms |

评分引擎保持确定性纯函数（零 DB/IO/网络/LLM），单卷耗时余量超过 100 倍。

## 4. 压测 3：10,000 份答卷 KPI 聚合与下钻

**造数**（程序化批量事务，每批 2,000 行）：2 个场次（control/treatment 各约 5,000 份）共 10,000 份 `SUBMITTED` 答卷（冻结快照含 ~30% 应转 / ~40% 应登记口径探针）+ 10,000 条 `final` 终评（~80% 达标、~10% CE-03、~4% CE-04 错转、G1 ~92% 通过）+ 转交/待核处置行 + 每卷 5 条共 50,000 条事件。

| 查询 | 路径 | n | P50 | P95 | max（阈值 ≤ 2,000 ms） |
| --- | --- | --- | --- | --- | --- |
| KPI 总览 | `GET /api/admin/training/kpi/overview?sessionId=…`（两场次各 5 次，预热另计） | 10 | 126.12 ms | 182.99 ms | **182.99 ms** |
| KPI 下钻 | `GET /api/admin/training/kpi/drill?sessionId=…&passed=true&size=100` | 10 | 7.19 ms | 12.36 ms | **12.36 ms** |

万卷规模下总览聚合（含转交分母/待核闭环/复核用时/双评一致率多表聚合）与下钻均远低于 2,000 ms 阈值，无需为 `server/src/domains/training/schema.mjs` 追加新索引（`idx_training_sheets_session`、`idx_training_scores_sheet_layer_rater`、`idx_training_pending_items_sheet` 既有索引已覆盖全部热点查询）。

## 5. 阈值判定汇总（本次实测 JSON 摘录）

```json
{
  "ssePushP95Ms":   { "value": 195.21, "limit": 1000, "pass": true },
  "scoringP95Ms":   { "value": 0.38,   "limit": 50,   "pass": true },
  "kpiOverviewMaxMs": { "value": 182.99, "limit": 2000, "pass": true },
  "kpiDrillMaxMs":    { "value": 12.36,  "limit": 2000, "pass": true },
  "residualSubscribers": { "value": 0, "limit": 0, "pass": true }
}
```

`npm run bench:training` 退出码 0。三次运行（含两次脚本草调期运行）P95 分别为 172.63 / 160.30 / 195.21 ms，波动来自本机负载，量级稳定。

## 6. 结论

1. **50 并发 SSE**（25 学员 + 25 教员）在 5,000 条事件突发写入下推送延迟 P95 ≈ 195 ms，满足 ≤ 1,000 ms 指标；断开后订阅数归零，无泄漏。
2. **单卷评分引擎** P95 ≈ 0.4 ms，满足 ≤ 50 ms 指标，确定性纯函数无外部依赖。
3. **10,000 份答卷 KPI** 总览与下钻 max ≈ 183 ms / 12 ms，满足 ≤ 2,000 ms 指标，无需补索引。
4. 全部临时产物（`.sqlite`/`-wal`/`-shm`）已在 `finally` 清理，正式库与只读数据源零触碰。
