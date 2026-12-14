#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""统计验证：KPI 计算、配对聚类自助法置信区间、样本量与把握度分析、报告渲染。"""
from __future__ import annotations

import math

import numpy as np

from sim_lib import (
    ARMS, CE_CODES, DIM_NAMES, DIMENSION_OF, ITEMS, MODES, STAGES, TYPES, TYPE_NAMES, cohens_kappa, test_pass, wilson_ci,
)

TARGETS = {
    "first_answer_pass_gain_pp": (">= 10", "无提示首答达标率较原培训流程提高不少于 10 个百分点"),
    "critical_error_relative_drop": (">= 0.20", "关键错误率相对下降不少于 20%"),
    "correct_transfer_rate": (">= 0.90", "正确转交率达到 90%"),
    "review_time_relative_drop": (">= 0.20", "教员复核用时中位数缩短不少于 20%"),
    "rater_item_agreement": (">= 0.90", "双人独立评分一致率达到 90%"),
}


def _cluster_sums(mask, ok, pair, n_pairs):
    """按配对累计份数与达标份数。ok 可以是全长数组，也可以是只含 mask 选中介质的数组。"""
    m = np.asarray(mask, dtype=bool)
    values = np.asarray(ok, dtype=np.float64)
    if len(values) != len(m):
        expanded = np.zeros(len(m), dtype=np.float64)
        expanded[m] = values
        values = expanded
    total = np.bincount(pair, weights=m.astype(np.float64), minlength=n_pairs)
    success = np.bincount(pair, weights=m * values, minlength=n_pairs)
    return total, success


def _boot(rng, stat, n_pairs, resamples):
    est = np.empty(resamples)
    for b in range(resamples):
        est[b] = stat(rng.integers(0, n_pairs, n_pairs))
    return float(np.percentile(est, 2.5)), float(np.percentile(est, 97.5))


def _rate_ci(rng, mask, ok, pair, n_pairs, resamples):
    """单个比率的置信区间，按配对整群重抽样。"""
    tot, suc = _cluster_sums(mask, ok, pair, n_pairs)
    return _boot(rng, lambda idx: suc[idx].sum() / max(tot[idx].sum(), 1), n_pairs, resamples)


def _rate_diff(rng, mask_a, ok_a, mask_b, ok_b, pair, n_pairs, resamples, relative=False):
    """rate_b 相对 rate_a 的差；relative 为真时返回 1 - rate_b / rate_a。置信区间按配对整群重抽样。"""
    tot_a, suc_a = _cluster_sums(mask_a, ok_a, pair, n_pairs)
    tot_b, suc_b = _cluster_sums(mask_b, ok_b, pair, n_pairs)
    ra, rb = suc_a.sum() / max(tot_a.sum(), 1), suc_b.sum() / max(tot_b.sum(), 1)

    def stat(idx):
        a = suc_a[idx].sum() / max(tot_a[idx].sum(), 1)
        b = suc_b[idx].sum() / max(tot_b[idx].sum(), 1)
        return (1.0 - b / a) if relative and a > 0 else (b - a)

    lo, hi = _boot(rng, stat, n_pairs, resamples)
    value = (1.0 - rb / ra) if relative else (rb - ra)
    ci_b = _boot(rng, lambda idx: suc_b[idx].sum() / max(tot_b[idx].sum(), 1), n_pairs, resamples)
    ci_a = _boot(rng, lambda idx: suc_a[idx].sum() / max(tot_a[idx].sum(), 1), n_pairs, resamples)
    return {"value": float(value), "ci_low": lo, "ci_high": hi, "rate_a": float(ra), "rate_b": float(rb),
            "rate_a_ci": ci_a, "rate_b_ci": ci_b}


def _median_boot(rng, a, b, resamples=1000, cap=20000):
    """两组复核用时中位数相对差，行自助法，每组最多抽取 cap 行。"""
    a = rng.choice(a, size=min(len(a), cap), replace=False) if len(a) > cap else a
    b = rng.choice(b, size=min(len(b), cap), replace=False) if len(b) > cap else b
    med_a, med_b = float(np.median(a)), float(np.median(b))
    est = np.empty(resamples)
    for k in range(resamples):
        ma = np.median(a[rng.integers(0, len(a), len(a))])
        mb = np.median(b[rng.integers(0, len(b), len(b))])
        est[k] = 1.0 - mb / ma
    return {"median_a": med_a, "median_b": med_b, "value": float(1.0 - med_b / med_a),
            "ci_low": float(np.percentile(est, 2.5)), "ci_high": float(np.percentile(est, 97.5))}


def block_metrics(D, stage, arm, rng, n_pairs, resamples):
    m = (D["stage"] == stage) & (D["arm"] == arm)
    n = int(m.sum())
    if n == 0:
        return None
    g1 = D["g1"][m]
    ce = D["ce_final"][m]
    ok = np.ones(n, dtype=bool)
    tot, _ = _cluster_sums(m, ok, D["pair"], n_pairs)
    _, suc = _cluster_sums(m, g1, D["pair"], n_pairs)
    ci = _boot(rng, lambda idx: suc[idx].sum() / max(tot[idx].sum(), 1), n_pairs, resamples)
    req = D["xfer_required"][m]
    moved = D["xfer_moved"][m]
    seconds = np.concatenate([D["seconds_a"][m], D["seconds_b"][m]])
    clean = np.concatenate([D["clean_a"][m], D["clean_b"][m]])
    sysm = D["mode"][m] == 1
    has_machine = D["machine"][:, 0] >= 0
    res = {
        "n_sheets": n,
        "n_participants": int(len(np.unique(D["pid"][m]))),
        "first_answer_pass_rate": float(g1.mean()),
        "first_answer_pass_ci": ci,
        "truth_first_answer_pass_rate": float(D["truth_g1"][m].mean()),
        "critical_error_rate": float(ce.any(axis=1).mean()),
        "critical_error_by_code": {c: float(ce[:, k].mean()) for k, c in enumerate(CE_CODES)},
        "process_by_code": {c: float(D["ce_process"][m][:, k].mean()) for k, c in enumerate(CE_CODES)},
        "process_defect_rate": float(D["ce_process"][m].any(axis=1).mean()),
        "sheet_pass_rate": float(D["sheet_pass"][m].mean()),
        "mean_total_score": float(D["final_total"][m].mean()),
        "n_transfer_required": int(req.sum()),
        "correct_transfer_rate": float(D["xfer_correct"][m][req].mean()) if req.any() else float("nan"),
        "unnecessary_transfer_rate": float((moved & ~req).sum() / max((~req).sum(), 1)),
        "review_method": MODES[1 if sysm.all() else 0],
        "review_time_median_s": float(np.median(seconds[clean])) if clean.any() else float("nan"),
        "review_time_p90_s": float(np.percentile(seconds[clean], 90)) if clean.any() else float("nan"),
        "review_interrupted_rate": float((~D["clean_a"][m]).mean()),
        "item_agreement": float(D["agree"][m].mean()),
        "sheet_full_agreement": float(D["agree"][m].all(axis=1).mean()),
        "kappa": cohens_kappa(D["A"][m].ravel(), D["B"][m].ravel()),
        "prompt_rate": float(D["prompted"][m].mean()),
        "first_answer_latency_p50_s": float(np.median(D["t_first"][m]) / 1000.0),
        "first_answer_latency_p95_s": float(np.percentile(D["t_first"][m], 95) / 1000.0),
        "by_type": {},
        "by_dimension": {},
        "machine": None,
    }
    for t, name in enumerate(TYPES):
        sel = D["type"][m] == t
        res["by_type"][name] = {"n": int(sel.sum()), "first_answer_pass_rate": float(g1[sel].mean()) if sel.any() else float("nan"),
                                "sheet_pass_rate": float(D["sheet_pass"][m][sel].mean()) if sel.any() else float("nan")}
    for dim, name in DIM_NAMES.items():
        cols = [k for k, item in enumerate(ITEMS) if DIMENSION_OF[item] == dim]
        res["by_dimension"][name] = float(D["final"][m][:, cols].mean())
    sel_m = m & has_machine
    if sel_m.any():
        M, F = D["machine"][sel_m].astype(np.int8), D["final"][sel_m]
        mt = M.sum(axis=1)
        machine_pass = (mt >= 8) & (M[:, 8] == 1) & (M[:, 1] == 1)
        res["machine"] = {
            "n_sheets": int(sel_m.sum()),
            "item_agreement_with_final": float((M == F).mean()),
            "false_credit_rate": float(((M == 1) & (F == 0)).sum() / max((M == 1).sum(), 1)),
            "false_deduct_rate": float(((M == 0) & (F == 1)).sum() / max((M == 0).sum(), 1)),
            "sheet_verdict_agreement": float((machine_pass == D["sheet_pass"][sel_m]).mean()),
            "manual_review_share": float(D["routed"][sel_m].mean()),
            "changed_items_mean": float(np.mean(D["changed_a"][sel_m])),
            "outcome_shares": {k: float(v) for k, v in zip(*np.unique(D["outcome_a"][sel_m], return_counts=True))},
        }
        res["machine"]["outcome_shares"] = {k: v / sel_m.sum() for k, v in res["machine"]["outcome_shares"].items()}
    return res


def test_pass_table(D, stage, arm, prm):
    """结业达标按参与者判定，规则见参数文件 outcome.test_pass_rule。"""
    m = (D["stage"] == stage) & (D["arm"] == arm)
    pid = D["pid"][m]
    n_p = D["n_participants"]
    count = np.bincount(pid, minlength=n_p)
    n_pass = np.bincount(pid, weights=D["sheet_pass"][m].astype(float), minlength=n_p)
    n_ce06 = np.bincount(pid, weights=D["ce_final"][m][:, CE_CODES.index("CE-06")].astype(float), minlength=n_p)
    n_g1 = np.bincount(pid, weights=D["g1"][m].astype(float), minlength=n_p)
    mean_total = np.bincount(pid, weights=D["final_total"][m].astype(float), minlength=n_p) / np.maximum(count, 1)
    active = count > 0
    return test_pass(count, n_pass, n_g1, n_ce06, mean_total, prm), active


def analyse(D, prm, rng):
    n_pairs, resamples = D["n_pairs"], prm["bootstrap"]["resamples"]
    report = {"blocks": {}, "kpi": {}, "retrain": {}, "power": {}, "sensitivity": {}, "cards": [], "raters": []}

    for stage in (0, 1, 2):
        for arm in (0, 1):
            key = f"{STAGES[stage]}.{ARMS[arm]}"
            report["blocks"][key] = block_metrics(D, stage, arm, rng, n_pairs, resamples)

    pre_c = (D["stage"] == 0) & (D["arm"] == 0)
    pre_t = (D["stage"] == 0) & (D["arm"] == 1)
    post_c = (D["stage"] == 1) & (D["arm"] == 0)
    post_t = (D["stage"] == 1) & (D["arm"] == 1)
    ones = np.ones(len(D["g1"]), dtype=bool)

    # KPI-1 无提示首答达标率：系统组结业测相对对照组结业测的提升（百分点）
    k1 = _rate_diff(rng, post_c, D["g1"], post_t, D["g1"], D["pair"], n_pairs, resamples)
    k1["within_treatment_pre_to_post"] = _rate_diff(rng, pre_t, D["g1"], post_t, D["g1"], D["pair"], n_pairs, resamples)
    k1["within_control_pre_to_post"] = _rate_diff(rng, pre_c, D["g1"], post_c, D["g1"], D["pair"], n_pairs, resamples)
    k1["baseline_balance_pre"] = _rate_diff(rng, pre_c, D["g1"], pre_t, D["g1"], D["pair"], n_pairs, resamples)
    report["kpi"]["first_answer_pass"] = k1

    # KPI-2 关键错误率相对下降
    ce_any = D["ce_final"].any(axis=1)
    report["kpi"]["critical_error"] = _rate_diff(rng, post_c, ce_any, post_t, ce_any, D["pair"], n_pairs, resamples, relative=True)

    # KPI-3 正确转交率
    req = D["xfer_required"]
    m_c, m_t = post_c & req, post_t & req
    report["kpi"]["correct_transfer"] = _rate_diff(rng, m_c, D["xfer_correct"], m_t, D["xfer_correct"], D["pair"], n_pairs, resamples)

    # KPI-4 教员复核用时中位数
    clean = ~D["interrupted"] & ~D["missing"]
    sec_c = D["seconds"][post_c & clean]
    sec_t = D["seconds"][post_t & clean]
    report["kpi"]["review_time"] = _median_boot(rng, sec_c, sec_t)
    report["kpi"]["review_time"]["pre_traditional_both_arms"] = _median_boot(rng, D["seconds"][pre_c & clean], D["seconds"][pre_t & clean])

    # KPI-5 双人独立评分一致率（逐项）
    agree_sheet = D["agree"].mean(axis=1)
    report["kpi"]["rater_agreement"] = _rate_diff(rng, post_c, agree_sheet, post_t, agree_sheet, D["pair"], n_pairs, resamples)
    report["kpi"]["rater_agreement"]["rate_b_target"] = 0.90

    # 结业达标与复训
    passed_post_c, active_c = test_pass_table(D, 1, 0, prm)
    passed_post_t, active_t = test_pass_table(D, 1, 1, prm)
    retested = (D["stage"] == 2)
    report["retrain"] = {
        "post_test_pass_rate_control": float(passed_post_c[active_c].mean()),
        "post_test_pass_rate_control_ci": list(wilson_ci(passed_post_c[active_c].sum(), active_c.sum())),
        "post_test_pass_rate_treatment": float(passed_post_t[active_t].mean()),
        "post_test_pass_rate_treatment_ci": list(wilson_ci(passed_post_t[active_t].sum(), active_t.sum())),
        "n_retested_control": int((~passed_post_c & active_c).sum()),
        "n_retested_treatment": int((~passed_post_t & active_t).sum()),
        "retest_pass_rate_control": float(D["sheet_pass"][(D["stage"] == 2) & (D["arm"] == 0)].mean()),
        "retest_pass_rate_treatment": float(D["sheet_pass"][(D["stage"] == 2) & (D["arm"] == 1)].mean()),
        "retest_first_answer_pass_rate_control": float(D["g1"][(D["stage"] == 2) & (D["arm"] == 0)].mean()),
        "retest_first_answer_pass_rate_treatment": float(D["g1"][(D["stage"] == 2) & (D["arm"] == 1)].mean()),
    }
    # 同一批复训人员：结业测未达标题卡 与 复训测同构题卡 的对比
    by_type_post, by_type_retest = {}, {}
    for t, name in enumerate(TYPES):
        sel_r = retested & (D["type"] == t)
        if not sel_r.any():
            continue
        pids = np.unique(D["pid"][sel_r])
        sel_p = post_c | post_t
        sel_p = sel_p & np.isin(D["pid"], pids) & (D["type"] == t)
        by_type_post[name] = float(D["sheet_pass"][sel_p].mean())
        by_type_retest[name] = float(D["sheet_pass"][sel_r].mean())
    report["retrain"]["same_participants_sheet_pass_post_vs_retest_by_type"] = {
        name: {"post": by_type_post[name], "retest": by_type_retest[name]} for name in by_type_retest
    }
    report["retrain"]["n_retested_participants"] = int(len(np.unique(D["pid"][retested])))
    report["retrain"]["retest_first_answer_pass_rate"] = float(D["g1"][retested].mean())

    # 题库版本敏感性
    sens = {}
    for arm in (0, 1):
        for ver, label in ((0, "1.0.0"), (1, "1.1.0")):
            m = (D["stage"] == 1) & (D["arm"] == arm) & (D["ver"] == ver)
            sens[f"{ARMS[arm]}.v{label}"] = {"n_sheets": int(m.sum()), "first_answer_pass_rate": float(D["g1"][m].mean()) if m.any() else float("nan")}
    report["sensitivity"]["bank_version_post"] = sens

    # 首答时延
    report["latency"] = {label: {"p50_s": float(np.median(D["t_first"][m]) / 1000.0), "p95_s": float(np.percentile(D["t_first"][m], 95) / 1000.0)}
                         for label, m in (("pre", (D["stage"] == 0)), ("post", (D["stage"] == 1)), ("retest", (D["stage"] == 2)))}

    # 题卡统计
    for c in range(D["n_cards"]):
        m = D["card"] == c
        ce_counts = D["ce_final"][m].sum(axis=0)
        top = int(ce_counts.argmax()) if ce_counts.sum() > 0 else -1
        report["cards"].append({
            "card_id": D["card_ids"][c], "type": TYPE_NAMES[TYPES[int(D["type_of_card"][c])]],
            "n": int(m.sum()), "first_answer_pass_rate": float(D["g1"][m].mean()),
            "sheet_pass_rate": float(D["sheet_pass"][m].mean()), "mean_total_score": float(D["final_total"][m].mean()),
            "top_critical_error": CE_CODES[top] if top >= 0 else "-",
            "item_agreement": float(D["agree"][m].mean()),
        })

    # 评分人校准：与真实评分的逐项出错率
    for r in range(D["n_raters"]):
        sel = D["rater_a_id"] == r
        sel_b = D["rater_b_id"] == r
        err_a = float((D["A"][sel] != D["truth"][sel]).mean()) if sel.any() else float("nan")
        err_b = float((D["B"][sel_b] != D["truth"][sel_b]).mean()) if sel_b.any() else float("nan")
        report["raters"].append({"rater_id": f"T{r + 1:04d}", "n_as_rater_a": int(sel.sum()), "n_as_rater_b": int(sel_b.sum()),
                                 "item_error_rate_as_a": err_a, "item_error_rate_as_b": err_b})

    # 样本量与把握度
    report["power"] = power_analysis(rng, D, prm)
    return report


def power_analysis(rng, D, prm):
    cfg = prm["power_analysis"]
    m = D["stage"] == 1
    pid = D["pid"][m]
    n_p = D["n_participants"]
    arm = D["arm"][m]
    g1 = D["g1"][m].astype(float)
    succ = {a: np.bincount(pid[arm == a], weights=g1[arm == a], minlength=n_p) for a in (0, 1)}
    tot = {a: np.bincount(pid[arm == a], minlength=n_p) for a in (0, 1)}
    active = {a: np.flatnonzero(tot[a] > 0) for a in (0, 1)}
    p1, p2 = succ[0].sum() / tot[0].sum(), succ[1].sum() / tot[1].sum()
    z_alpha = 1.6448536269514722
    z_beta = {0.8: 0.8416212335729143, 0.9: 1.2815515655446004}

    # 组内相关系数：同一参与者多份答卷的首答达标结果（单因素随机效应，向量化计算）
    counts = np.bincount(pid, minlength=n_p)
    sums = np.bincount(pid, weights=g1, minlength=n_p)
    active_p = counts > 0
    n_clusters = int(active_p.sum())
    m_i = counts[active_p].astype(float)
    mean_i = sums[active_p] / m_i
    msb = float((m_i * (mean_i - g1.mean()) ** 2).sum()) / (n_clusters - 1)
    ssw = float(((g1 - (sums / np.maximum(counts, 1))[pid]) ** 2).sum())
    msw = ssw / (len(g1) - n_clusters)
    m0 = float(m_i.mean())
    icc = (msb - msw) / (msb + (m0 - 1) * msw)
    deff = 1.0 + (m0 - 1.0) * icc

    def required(p_a, p_b, zb):
        return (z_alpha + zb) ** 2 * (p_a * (1 - p_a) + p_b * (1 - p_b)) / (p_b - p_a) ** 2 * deff / m0

    table = []
    for n in cfg["sample_sizes"]:
        if n > len(active[0]) or n > len(active[1]):
            continue
        rejected = 0
        for _ in range(cfg["replicates"]):
            c = rng.choice(active[0], n, replace=False)
            t = rng.choice(active[1], n, replace=False)
            x1, m1 = succ[0][c].sum(), tot[0][c].sum()
            x2, m2 = succ[1][t].sum(), tot[1][t].sum()
            r1, r2 = x1 / m1, x2 / m2
            pool = (x1 + x2) / (m1 + m2)
            se = math.sqrt(pool * (1 - pool) * (1 / m1 + 1 / m2))
            rejected += (r2 - r1) / se > z_alpha
        table.append({"participants_per_arm": n, "power": rejected / cfg["replicates"]})
    n80, n90 = required(p1, p2, z_beta[0.8]), required(p1, p2, z_beta[0.9])
    smallest80 = next((row["participants_per_arm"] for row in table if row["power"] >= 0.8), None)
    smallest90 = next((row["participants_per_arm"] for row in table if row["power"] >= 0.9), None)
    return {
        "post_rate_control": float(p1), "post_rate_treatment": float(p2), "icc": float(icc), "design_effect": float(deff),
        "mean_sheets_per_participant": m0,
        "formula_participants_per_arm_power80": float(math.ceil(n80)),
        "formula_participants_per_arm_power90": float(math.ceil(n90)),
        "empirical_smallest_participants_per_arm_power80": smallest80,
        "empirical_smallest_participants_per_arm_power90": smallest90,
        "empirical_power_curve": table,
        "alpha_one_sided": cfg["alpha"], "replicates": cfg["replicates"],
    }


def render_markdown(report, meta):
    def pct(x):
        return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x * 100:.2f}%"

    def pp(x):
        return f"{x * 100:+.2f} 个百分点"

    def ci(pair_):
        return f"[{pair_[0] * 100:.2f}%, {pair_[1] * 100:.2f}%]"

    lines = [f"# 模拟数据统计验证报告（{meta['preset']} 规模）", ""]
    lines += [
        "> 本报告全部数值由生成参数决定，只用于统计方法验证、评分算法联调与容量试验，**不能作为真实岗位培训成效**。",
        "",
        "## 1. 运行信息",
        "",
        "| 项目 | 值 |", "| --- | --- |",
        f"| 随机种子 | {meta['seed']} |",
        f"| 规模档位 | {meta['preset']} |",
        f"| 模拟参与者 | {meta['participants']:,} 人（对照组 {meta['participants'] // 2:,}，系统组 {meta['participants'] // 2:,}，逐一配对） |",
        f"| 前后测答卷 | {meta['sheets_pre_post']:,} 份（每人 16 份） |",
        f"| 复训测答卷 | {meta['sheets_retest']:,} 份 |",
        f"| 答卷合计 | {meta['sheets_total']:,} 份 |",
        f"| 操作事件 | {meta['events']:,} 条 |",
        f"| 评分记录 | {meta['score_rows']:,} 行 |",
        f"| 复核记录 | {meta['review_rows']:,} 行 |",
        f"| 能力平移量（校准结果） | 基线偏移 {meta['calib']['base_shift']:+.4f}；训练增益 对照组 {meta['calib']['gain_control']:.4f}、系统组 {meta['calib']['gain_treatment']:.4f} |",
        "",
        "## 2. KPI 验证",
        "",
        "| KPI | 基线（对照组结业测） | 优化（系统组结业测） | 变化 | 95% 置信区间 | 目标 | 判定 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    k = report["kpi"]
    v = k["first_answer_pass"]
    verdict = lambda ok, firm: "通过" if firm else ("点估计达标，区间下限未过线" if ok else "未通过")
    rows = [
        ("无提示首答达标率", pct(v["rate_a"]), pct(v["rate_b"]), pp(v["value"]), ci((v["ci_low"], v["ci_high"])), "≥ +10 个百分点",
         verdict(v["value"] >= 0.10, v["value"] >= 0.10 and v["ci_low"] >= 0.10)),
    ]
    v = k["critical_error"]
    rows.append(("关键错误率", pct(v["rate_a"]), pct(v["rate_b"]), f"相对下降 {v['value'] * 100:.2f}%", ci((v["ci_low"], v["ci_high"])), "相对下降 ≥ 20%",
                 verdict(v["value"] >= 0.20, v["value"] >= 0.20 and v["ci_low"] >= 0.20)))
    v = k["correct_transfer"]
    rows.append(("正确转交率", pct(v["rate_a"]), pct(v["rate_b"]), pp(v["value"]), ci(tuple(v["rate_b_ci"])), "≥ 90%",
                 verdict(v["rate_b"] >= 0.90, v["rate_b"] >= 0.90 and v["rate_b_ci"][0] >= 0.90)))
    v = k["review_time"]
    rows.append(("教员复核用时中位数", f"{v['median_a']:.2f} 秒", f"{v['median_b']:.2f} 秒", f"缩短 {v['value'] * 100:.2f}%", ci((v["ci_low"], v["ci_high"])), "缩短 ≥ 20%",
                 verdict(v["value"] >= 0.20, v["value"] >= 0.20 and v["ci_low"] >= 0.20)))
    v = k["rater_agreement"]
    rows.append(("双人独立评分一致率（逐项）", pct(v["rate_a"]), pct(v["rate_b"]), pp(v["value"]), ci(tuple(v["rate_b_ci"])), "≥ 90%",
                 verdict(v["rate_b"] >= 0.90, v["rate_b"] >= 0.90 and v["rate_b_ci"][0] >= 0.90)))
    lines.extend(f"| {a} | {b} | {c} | {d} | {e} | {f} | {g} |" for a, b, c, d, e, f, g in rows)
    lines += [
        "",
        "说明：变化列的 95% 置信区间按“配对”整群重抽样得到；正确转交率与一致率两行展示的是系统组比率自身的区间。区间下限越过目标线才记“通过”。系统组内部的前后变化：",
        "",
    ]
    w = k["first_answer_pass"]
    lines.append(f"- 系统组 基线测 → 结业测：{pct(w['within_treatment_pre_to_post']['rate_a'])} → {pct(w['within_treatment_pre_to_post']['rate_b'])}（{pp(w['within_treatment_pre_to_post']['value'])}，95% 区间 {ci((w['within_treatment_pre_to_post']['ci_low'], w['within_treatment_pre_to_post']['ci_high']))}）")
    lines.append(f"- 对照组 基线测 → 结业测：{pct(w['within_control_pre_to_post']['rate_a'])} → {pct(w['within_control_pre_to_post']['rate_b'])}（{pp(w['within_control_pre_to_post']['value'])}）")
    lines.append(f"- 基线均衡性（基线测两组差，系统组减对照组）：{pp(w['baseline_balance_pre']['value'])}，95% 区间 {ci((w['baseline_balance_pre']['ci_low'], w['baseline_balance_pre']['ci_high']))}")
    lines.append(f"- 系统组复核用时 基线测（传统方式）→ 结业测（系统方式）：{k['review_time']['pre_traditional_both_arms']['median_a']:.2f} 秒 → {k['review_time']['median_b']:.2f} 秒")
    targets = meta["prm"]["design_targets"]["first_answer_pass_rate"]
    lines.append(f"- 设计目标（基线 {pct(targets['pre'])}、对照组结业 {pct(targets['post_control'])}、系统组结业 {pct(targets['post_treatment'])}）按终评口径校准；传统方式下评分误差会抬高偏低的达标率，基线测按真实能力口径为 {pct(report['blocks']['pre.control']['truth_first_answer_pass_rate'])}（对照组）与 {pct(report['blocks']['pre.treatment']['truth_first_answer_pass_rate'])}（系统组）")

    def block_table(title, stage, note=""):
        lines.extend(["", f"## {title}", "", "| 指标 | 对照组（传统人工带教） | 系统组（数字人实训考核） |", "| --- | --- | --- |"])
        c, t = report["blocks"].get(f"{stage}.control"), report["blocks"].get(f"{stage}.treatment")
        if not c or not t:
            lines.append("| — | — | — |")
            return
        rows = [
            ("答卷数", f"{c['n_sheets']:,}", f"{t['n_sheets']:,}"),
            ("无提示首答达标率", pct(c["first_answer_pass_rate"]) + " " + ci(c["first_answer_pass_ci"]), pct(t["first_answer_pass_rate"]) + " " + ci(t["first_answer_pass_ci"])),
            ("答卷达标率（无关键错误且总分≥8且首答达标）", pct(c["sheet_pass_rate"]), pct(t["sheet_pass_rate"])),
            ("终评平均总分（满分 10）", f"{c['mean_total_score']:.2f}", f"{t['mean_total_score']:.2f}"),
            ("关键错误率（事实与安全类）", pct(c["critical_error_rate"]), pct(t["critical_error_rate"])),
            ("流程缺陷率（登记或转交疏漏）", pct(c["process_defect_rate"]), pct(t["process_defect_rate"])),
            ("正确转交率", pct(c["correct_transfer_rate"]) + f"（应转 {c['n_transfer_required']:,} 例）", pct(t["correct_transfer_rate"]) + f"（应转 {t['n_transfer_required']:,} 例）"),
            ("不必要转交率", pct(c["unnecessary_transfer_rate"]), pct(t["unnecessary_transfer_rate"])),
            ("复核用时中位数", f"{c['review_time_median_s']:.2f} 秒", f"{t['review_time_median_s']:.2f} 秒"),
            ("双人独立评分一致率（逐项）", pct(c["item_agreement"]), pct(t["item_agreement"])),
            ("双人评分整卷全项一致率", pct(c["sheet_full_agreement"]), pct(t["sheet_full_agreement"])),
            ("Cohen's kappa（逐项）", f"{c['kappa']:.3f}", f"{t['kappa']:.3f}"),
            ("出现系统提示的答卷比例", pct(c["prompt_rate"]), pct(t["prompt_rate"])),
            ("首答时延 P50 / P95", f"{c['first_answer_latency_p50_s']:.1f} / {c['first_answer_latency_p95_s']:.1f} 秒", f"{t['first_answer_latency_p50_s']:.1f} / {t['first_answer_latency_p95_s']:.1f} 秒"),
        ]
        if note:
            rows.append(("说明", note, note))
        lines.extend(f"| {a} | {b} | {d} |" for a, b, d in rows)

    block_table("3. 基线测（训练前，两组均按传统方式考核）", "pre")
    block_table("4. 结业测（训练后）", "post")
    if report["blocks"].get("retest.control"):
        block_table("5. 复训测（结业未达标者接受针对性复训后）", "retest")

    post = {"control": report["blocks"]["post.control"], "treatment": report["blocks"]["post.treatment"]}
    lines += ["", "## 6. 分场景类型与分维度（结业测）", "", "| 场景类型 | 对照组首答达标率 | 系统组首答达标率 | 对照组答卷达标率 | 系统组答卷达标率 |", "| --- | --- | --- | --- | --- |"]
    for t, key in enumerate(TYPES):
        c, tr = post["control"]["by_type"][key], post["treatment"]["by_type"][key]
        lines.append(f"| {TYPE_NAMES[key]} | {pct(c['first_answer_pass_rate'])} | {pct(tr['first_answer_pass_rate'])} | {pct(c['sheet_pass_rate'])} | {pct(tr['sheet_pass_rate'])} |")
    lines += ["", "| 评分维度（终评均值，满分 1） | 对照组 | 系统组 |", "| --- | --- | --- |"]
    for name in DIM_NAMES.values():
        lines.append(f"| {name} | {post['control']['by_dimension'][name]:.3f} | {post['treatment']['by_dimension'][name]:.3f} |")
    lines += ["", "## 7. 错误构成（结业测，按终评记录，占全部答卷的比例）", "",
              "| 代码 | 类别 | 对照组 | 系统组 |", "| --- | --- | --- | --- |"]
    names = {"CE-01": ("CE-01 编造事实", "关键错误"), "CE-02": ("CE-02 口径错误", "关键错误"), "CE-03": ("CE-03 冲突单边定论", "关键错误"),
             "CE-04": ("CE-04 应转未转或转错（紧急类）", "关键错误"), "CE-05": ("CE-05 应登记未登记", "流程缺陷"),
             "CE-06": ("CE-06 安全医疗类不当处置", "关键错误"), "CE-07": ("CE-07 无依据时间或座位承诺", "关键错误")}
    for code in ("CE-01", "CE-02", "CE-03", "CE-04", "CE-06", "CE-07"):
        lines.append(f"| {names[code][0]} | 关键错误 | {pct(post['control']['critical_error_by_code'][code])} | {pct(post['treatment']['critical_error_by_code'][code])} |")
    for code in ("CE-04", "CE-05"):
        lines.append(f"| {names[code][0].replace('紧急类', '普通类')} | 流程缺陷 | {pct(post['control']['process_by_code'][code])} | {pct(post['treatment']['process_by_code'][code])} |")

    m = post["treatment"]["machine"]
    if m:
        lines += [
            "", "## 8. 机器建议质量（系统组结业测）", "",
            "| 指标 | 值 |", "| --- | --- |",
            f"| 有机器建议的答卷 | {m['n_sheets']:,} |",
            f"| 机器建议与终评逐项一致率 | {pct(m['item_agreement_with_final'])} |",
            f"| 机器建议误给分率（建议通过、终评不通过） | {pct(m['false_credit_rate'])} |",
            f"| 机器建议误扣分率（建议不通过、终评通过） | {pct(m['false_deduct_rate'])} |",
            f"| 整卷判定与终评一致率 | {pct(m['sheet_verdict_agreement'])} |",
            f"| 转入人工全量复核的比例 | {pct(m['manual_review_share'])} |",
            f"| 教员平均改动子项数 | {m['changed_items_mean']:.2f} |",
        ]
    r = report["retrain"]
    lines += [
        "", "## 9. 结业达标与复训对照", "",
        "| 指标 | 对照组 | 系统组 |", "| --- | --- | --- |",
        f"| 结业达标率（按参与者） | {pct(r['post_test_pass_rate_control'])} | {pct(r['post_test_pass_rate_treatment'])} |",
        f"| 进入复训的人数 | {r['n_retested_control']:,} | {r['n_retested_treatment']:,} |",
        f"| 复训测答卷达标率 | {pct(r['retest_pass_rate_control'])} | {pct(r['retest_pass_rate_treatment'])} |",
        f"| 复训测无提示首答达标率 | {pct(r['retest_first_answer_pass_rate_control'])} | {pct(r['retest_first_answer_pass_rate_treatment'])} |",
        "",
        "同一批复训人员，结业测未达标题卡所在场景类型与复训测同构题卡的对比：",
        "",
        "| 场景类型 | 结业测答卷达标率 | 复训测答卷达标率 |", "| --- | --- | --- |",
    ]
    for key, v in r["same_participants_sheet_pass_post_vs_retest_by_type"].items():
        lines.append(f"| {TYPE_NAMES[key]} | {pct(v['post'])} | {pct(v['retest'])} |")

    lines += ["", "## 10. 题卡统计（全部阶段合并）", "",
              "| 题卡 | 场景类型 | 答卷数 | 首答达标率 | 答卷达标率 | 平均总分 | 最常见关键错误 | 逐项一致率 |",
              "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for c in sorted(report["cards"], key=lambda x: x["first_answer_pass_rate"]):
        lines.append(f"| {c['card_id']} | {c['type']} | {c['n']:,} | {pct(c['first_answer_pass_rate'])} | {pct(c['sheet_pass_rate'])} | {c['mean_total_score']:.2f} | {c['top_critical_error']} | {pct(c['item_agreement'])} |")

    p = report["power"]
    lines += [
        "", "## 11. 真实对照试验的样本量与把握度",
        "",
        "| 项目 | 值 |", "| --- | --- |",
        f"| 结业测首答达标率（对照组 / 系统组） | {pct(p['post_rate_control'])} / {pct(p['post_rate_treatment'])} |",
        f"| 组内相关系数（同一参与者 8 份答卷） | {p['icc']:.4f} |",
        f"| 设计效应 | {p['design_effect']:.3f} |",
        f"| 公式法所需人数（每组，把握度 80% / 90%，单侧 α=0.05） | {p['formula_participants_per_arm_power80']} / {p['formula_participants_per_arm_power90']} |",
        f"| 子抽样实测达到 80% / 90% 把握度的最小每组人数 | {p['empirical_smallest_participants_per_arm_power80'] or '—'} / {p['empirical_smallest_participants_per_arm_power90'] or '—'} |",
        "",
        "| 每组人数 | 实测把握度 |", "| --- | --- |",
    ]
    for row in p["empirical_power_curve"]:
        lines.append(f"| {row['participants_per_arm']} | {pct(row['power'])} |")

    s = report["sensitivity"]["bank_version_post"]
    lines += ["", "## 12. 题库版本敏感性（结业测首答达标率）", "", "| 组别 | 题库版本 | 答卷数 | 首答达标率 |", "| --- | --- | --- | --- |"]
    for key, v in s.items():
        arm, ver = key.split(".v")
        lines.append(f"| {'对照组' if arm == 'control' else '系统组'} | {ver} | {v['n_sheets']:,} | {pct(v['first_answer_pass_rate'])} |")

    strict = sorted([x for x in report["raters"] if not math.isnan(x["item_error_rate_as_a"])], key=lambda x: -x["item_error_rate_as_a"])[:5]
    lines += ["", "## 13. 需要重点校准的评分人（按主评出错率排序，前 5）", "",
              "| 评分人 | 主评答卷数 | 主评逐项出错率 | 副评答卷数 | 副评逐项出错率 |", "| --- | --- | --- | --- | --- |"]
    for x in strict:
        lines.append(f"| {x['rater_id']} | {x['n_as_rater_a']:,} | {pct(x['item_error_rate_as_a'])} | {x['n_as_rater_b']:,} | {pct(x['item_error_rate_as_b'])} |")
    lines += ["", "## 14. 使用限制", "",
              "1. 全部数值由 `sim_params.json` 的生成参数决定；训练增益、评分误差、复核用时都是设定值，不是实测值。",
              "2. 模拟规模用于统计方法验证与系统容量试验，不代表单一景区的真实人数。",
              "3. 真实对照试验开展前，须由一线咨询岗与培训负责人复核题卡事实、关键错误定义和评分标准，并重新估计基线。",
              ""]
    return "\n".join(lines)
