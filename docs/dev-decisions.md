# 开发决策记录（方案 vs 实际）

| 日期 | 任务 | 决策 | 理由 |
| --- | --- | --- | --- |
| 2026-12-15 | T-101 | `pnpm build` 失败（esbuild 1MB stdin 临时文件在 Windows 上被确定性占用，报 `remove …: Access is denied`）通过把 `web/node_modules/.pnpm/esbuild@0.25.10/.../lib/main.js:774` 阈值提为 1GiB 修复 | 仓库零侵入（node_modules 为安装产物）；`pnpm install` 会还原补丁，届时需重打或升级为 pnpm patch（另行审批）。定位过程与验证记录在 `docs/dev-baseline.md` §5 |
| 2026-12-15 | T-101 | `eval:chat` 与 `eval:retrieval:full` 在改造前即退出码 1（44/50、150 条中 3 条 top1 未命中），按真实数值记入基线 | 失败项与错位切片直接相关，属 T-106 修复范围；T-101 边界禁止改导览代码 |
| 2026-12-15 | T-103 | `training_turns.recording_id` 与 `training_recordings.turn_id` 不设外键（逻辑关联） | 录音上传先于轮次写入（或反之）时 RESTRICT 会阻断正常流程；两表均为答卷子表，按 sheet_id 级联语义已由 RESTRICT 保证 |
| 2026-12-15 | T-105 | `scripts/test-db.mjs` 内置角色数断言由 3 改为 5 | T-105 按清单新增 instructor/trainee 两个内置角色，既有断言必然失效；仅改测试期望值，不改运行逻辑 |
| 2026-12-15 | T-105 | 修正开发库 `server/data/scenic.sqlite` 的历史污染：删除误建的 `operator-test`/`t_ins_*`/`t_tra_*` 账号、移除已废弃草稿遗留的 `teacher` 角色、把 `trainee` 角色权限从 `["/training/view","/training/play"]` 对齐为 `["/training"]` | 前者为本次错误测试（`SQLITE_PATH=""` 被 app.mjs 回退为正式库路径）写入的垃圾数据，须还原；后者为 12-14 日已回退草稿运行时写入的旧规范数据，与新方案冲突。均已核对 `admin_users`/`system_roles` 终态：仅 `admin` 账号 + 4 个内置角色 + instructor/trainee |
| 2026-12-15 | T-105 | 测试隔离铁律补充：导入 `app.mjs` 的测试必须显式 `SQLITE_PATH=":memory:"`（`""` 会被 app.mjs:124 当作未设置回退到正式库）；直接导入 `database.mjs` 的测试可用 `""`（resolveSqlitePath 把空串映射为内存库） | 两条入口对空串语义不同，统一为显式 `:memory:` 最稳 |
| 2026-12-15 | T-106 | 重切导览章节后 `chunk_guide_*` 编号整体平移（107→101 条切片，章节 20→18），题库 JSON 引用的 8 个导览证据切片 ID（`chunk_guide_13_035/14_036/14_037/14_038/16_040/18_042/19_043/20_044`）基于错位期编号铸成，修复后指向漂移 | 题库在红线内只读；拟在 T-201 导入校验/T-107 validateBankEvidence 中按证据行的 `section` 标题回链到新切片（chunk_id 作为缓存），待 5.4 复核后实现 |
| 2026-12-15 | T-106 | 修复后检索 `top3TitleAccuracy` 0.9917→0.975：基线唯一失败 `th_ticket_prices` 已修复（+1），但 `culture_xiangfu_history_v1/v2/v3` 三个 tuning 用例回退（+3）——查询"祥符禅寺有什么历史"的 top3 变为 [佛教文化的深度传承(LS-010 交叉关联), 概要と歴史(日文文档), 历史文化爱好者路线]，两个真正讲祥符禅寺历史的切片（guide 真实章节 `chunk_guide_13_035`、结构化景点 `chunk_spot_LS-010`）排到 4-5 位 | 基线通过依赖错位残片（内容仅"的千年兴衰"）的标题命中；正确内容入库后形成排名竞争。补救需动 `retrieval.mjs` 打分（如语种加权、标题命中的景点实体加权优先级），超出 T-106 边界，待 5.4 裁定 |
| 2026-12-15 | T-106 | （5.4 已批准请示选项①）最小排序修正落地为：MMR「未见文档多样性偏好」仅统计语种一致的候选 + 对语种不匹配候选做 0.7 相关性折减（`fusion.mjs`），`retrieval.mjs` 三处 MMR 调用透传 `locale`；曾尝试的「标题未命中实体关联降档」经实测无效且引发 top1 回退，已回退 | 根因是跨语言词项重叠≈0 使外语文档借 MMR 多样性挤位，而非实体关联加权；修正后 `eval:retrieval:full` 退出码 0（基线为 1），top3Title 0.9917→1.0、top1Title 0.9167→0.925、MRR/ndcg/recall 全部 ≥ 基线 |
