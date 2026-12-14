# 模拟数据生成器

景区游客咨询岗实训考核的模拟数据生成与统计验证。用于统计方法验证、评分算法联调和系统容量试验。

**全部数值由生成参数决定，不能作为真实岗位培训成效。**

## 运行

```bash
# 默认 large 档：24,000 名参与者
python generate_sim_dataset.py

# 选题口径：480 名参与者，7,680 份前后测答卷
python generate_sim_dataset.py --preset topic

# 指定种子与输出目录
python generate_sim_dataset.py --preset large --seed 20261214 --out ./out/custom
```

依赖 Python 3.10+、numpy、pandas。固定种子 `20261214` 可完整复现。

## 文件

| 文件 | 说明 |
| --- | --- |
| `generate_sim_dataset.py` | 入口：编排生成流程、写出各表 |
| `sim_lib.py` | 题库、参与者、设计目标校准、潜变量行为、作答时间线 |
| `sim_events.py` | 操作事件流与作答文本 |
| `sim_scoring.py` | 机器建议、双人独立评分、终评、复核、待核登记、转交 |
| `sim_report.py` | KPI 计算、置信区间、样本量与把握度、报告渲染 |
| `sim_params.json` | 全部生成参数，修改后须与种子一并记录 |
| `question_bank/lingshan_consult_bank.v1.0.0.json` | 题库 1.0.0：24 张题卡，A 卷基线测、B 卷结业测与复训测 |
| `inspect_sheet.py` | 按答卷编号或题卡、阶段、组别、首答类型、关键错误抽取一份答卷的完整记录 |
| `out/<preset>/` | 生成结果：数据表、`summary_report.md`、`run_manifest.json`、`data_dictionary.json` |

## 规模档位

| 档位 | 参与者 | 前后测答卷 | 说明 |
| --- | --- | --- | --- |
| topic | 480 | 7,680 | 选题文档口径 |
| medium | 4,800 | 76,800 | 快速联调 |
| large | 24,000 | 384,000 | 默认档位 |
| xlarge | 96,000 | 1,536,000 | 压力测试，建议 16GB 以上内存 |

复训测答卷在前后测答卷之外另行生成，数量取决于结业未达标人数。
