#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""评分与复核：机器建议、双人独立评分、终评、复核记录、待核登记与转交记录。"""
from __future__ import annotations

import numpy as np

from sim_lib import CE_CODES, EVENT_ITEMS, ITEMS, RATER_SEVERITY_SD, SYSTEM, TEXT_ITEMS, bern

CRITICAL_CODES = (0, 1, 2, 5, 6)      # 始终计入关键错误的代码；CE-04 仅紧急类转交计入


def build_scores(rng, ss, L, P, prm):
    """只对已交卷答卷评分。真实评分（truth）来自潜变量行为，机器建议与评分人评分围绕真实评分产生误差。"""
    rev, ms = prm["review"], prm["machine_scoring"]
    err = prm["design_targets"]["rater_item_error_rate"]
    s = np.flatnonzero(ss["submitted"])
    truth = L["truth"][s].astype(np.int8)
    n, ni = len(s), len(ITEMS)
    sysm = L["mode"][s] == SYSTEM

    # 机器建议：仅系统模式产生，-1 表示无机器建议。漏判与误判概率分开设定
    machine = np.full((n, ni), -1, dtype=np.int8)
    i = np.flatnonzero(sysm)
    if len(i):
        captured = bern(rng, np.full(len(i), ms["event_capture_rate"]))
        event_miss = np.where(captured, ms["event_item_miss_if_captured"], ms["event_item_miss_if_inferred"])
        event_false = np.where(captured, ms["event_item_false_pass_if_captured"], ms["event_item_false_pass_if_inferred"])
        correct = np.zeros((len(i), ni), dtype=bool)
        for c in EVENT_ITEMS:
            correct[:, c] = np.where(truth[i][:, c] == 1, rng.random(len(i)) >= event_miss, rng.random(len(i)) >= event_false)
        for c in TEXT_ITEMS:
            correct[:, c] = np.where(truth[i][:, c] == 1,
                                     rng.random(len(i)) >= ms["text_item_miss_rate"],
                                     rng.random(len(i)) >= ms["text_item_false_pass_rate"])
        machine[i] = np.where(correct, truth[i], 1 - truth[i])

    # 双人独立评分：系统模式下评分人可看机器建议与证据索引，传统模式下只有录音与纸面记录
    severity = np.exp(rng.normal(0.0, RATER_SEVERITY_SD, P["n_raters"]))
    item_mult = np.ones(ni)
    item_mult[EVENT_ITEMS] = rev["event_item_error_multiplier_traditional"]
    base = np.where(sysm[:, None], err["system"], err["traditional"] * item_mult[None, :])
    pid = ss["pid"][s]
    rater = {}
    for name in ("a", "b"):
        sev = severity[P[f"rater_{name}"][pid]][:, None]
        flip = rng.random((n, ni)) < np.clip(base * sev, 0.003, 0.6)
        rater[name] = np.where(flip, 1 - truth, truth)

    # 终评：两人一致则采信；不一致时由教员对照证据裁定
    agree = rater["a"] == rater["b"]
    accuracy = np.where(sysm, rev["adjudication_accuracy_system"], rev["adjudication_accuracy_traditional"])[:, None]
    take_truth = rng.random((n, ni)) < accuracy
    a_is_truth = rater["a"] == truth
    final = np.where(agree, rater["a"], np.where(take_truth, truth, np.where(a_is_truth, rater["b"], rater["a"])))

    # 关键错误记录带有裁定误差：可能漏记真实错误，也可能在适用题卡上误记；不适用的代码不会出现
    truth_ce = L["ce"][s]
    miss = np.where(sysm, rev["critical_error_miss_rate"]["system"], rev["critical_error_miss_rate"]["traditional"])[:, None]
    false_record = np.where(sysm, rev["critical_error_false_record_rate"]["system"],
                            rev["critical_error_false_record_rate"]["traditional"])[:, None]
    recorded = (truth_ce & ~(rng.random(truth_ce.shape) < miss)) | (~truth_ce & L["ce_applicable"][s] & (rng.random(truth_ce.shape) < false_record))
    critical = np.zeros_like(recorded)
    for code in CRITICAL_CODES:
        critical[:, code] = recorded[:, code]
    critical[:, 3] = recorded[:, 3] & L["flags"]["xfer_critical"][s]
    process = np.zeros_like(recorded)
    process[:, 3] = recorded[:, 3] & ~L["flags"]["xfer_critical"][s]
    process[:, 4] = recorded[:, 4]

    final_total = final.sum(axis=1)
    sheet_pass = (~critical.any(axis=1)) & (final_total >= prm["outcome"]["sheet_pass_min_total"]) & (final[:, 8] == 1)
    return {
        "sub_idx": s, "pid": pid, "sysm": sysm, "truth": truth, "machine": machine,
        "rater_a": rater["a"], "rater_b": rater["b"], "final": final, "agree": agree,
        "ce_recorded": recorded, "ce_final": critical, "ce_process": process,
        "final_total": final_total, "sheet_pass": sheet_pass, "severity": severity,
    }


def build_reviews(rng, ss, L, S, P, prm):
    """教员复核记录：每位评分人对每份答卷的复核用时、是否被中断、是否漏记、改动了多少机器建议。"""
    rev, ms = prm["review"], prm["machine_scoring"]
    s, n = S["sub_idx"], len(S["sub_idx"])
    sysm = S["sysm"]
    median = prm["design_targets"]["review_time_median_s"]
    speed = np.exp(rng.normal(0.0, rev["rater_speed_sd"], P["n_raters"]))
    disputed = (~S["agree"]).sum(axis=1)
    has_machine = S["machine"][:, 0] >= 0
    machine_total = np.where(has_machine, S["machine"].clip(0).sum(axis=1), -1)
    lo, hi = ms["uncertain_band"]
    # 转入人工全量复核：两人分歧达到两项以上、机器总分落在不确定区间、或紧急类题卡的登记转交被判不通过
    suspected = has_machine & L["flags"]["safety"][s] & (S["machine"][:, 7] == 0)
    routed = np.where(sysm, (disputed >= rev["manual_review_min_disputed_items"])
                      | ((machine_total >= lo) & (machine_total <= hi)) | suspected, True)
    pid = ss["pid"][s]
    out = {"routed": routed, "disputed": disputed}
    for name in ("a", "b"):
        rater = P[f"rater_{name}"][pid]
        mult = speed[rater]
        mult = mult * np.where(disputed > 0, np.where(sysm, rev["disagreement_multiplier_system"], rev["disagreement_multiplier_traditional"]), 1.0)
        mult = mult * np.where(L["ce_any_critical"][s], rev["critical_error_multiplier"], 1.0)
        base = np.where(sysm, median["system"], median["traditional"])
        seconds = np.exp(rng.normal(np.log(base * mult), rev["sigma_log"], n))
        interrupted = bern(rng, np.full(n, rev["interrupted_rate"]))
        seconds = np.where(interrupted, seconds * rng.uniform(*rev["interrupted_factor"], n), seconds)
        missing = bern(rng, np.full(n, rev["missing_time_rate"]))
        # 以设计目标中位数为准，按考核方式在干净记录上整体校准
        clean = ~interrupted & ~missing
        for flag in (sysm, ~sysm):
            pick = flag & clean
            if pick.any():
                seconds = np.where(flag, seconds * (base[flag][0] / np.median(seconds[pick])), seconds)
        seconds = np.where(missing, np.nan, seconds)
        changed = np.where(has_machine & (name == "a"), (S[f"rater_{name}"] != S["machine"].clip(0)).sum(axis=1), -1)
        if name == "a":
            outcome = np.where(~sysm, "manual_full",
                               np.where(routed, "manual_full", np.where(changed > 0, "machine_adjusted", "machine_confirmed")))
        else:
            outcome = np.where(~sysm, "manual_full", "independent_double_score")
        out[name] = {"rater": rater, "seconds": seconds, "interrupted": interrupted, "missing": missing,
                     "changed": changed, "outcome": outcome}
    return out


def build_pending(rng, ss, L, S, tables, prm, ts_start, tm):
    """待核事项登记：应登记与实际登记不一致的答卷也保留，用于核对“应登记未登记”。"""
    out = prm["outcome"]
    s = S["sub_idx"]
    keep = L["flags"]["pending"][s] | L["registered"][s]
    j = s[keep]
    ver, card = ss["ver"][j], ss["card"][j]
    required = L["flags"]["pending"][j]
    registered = L["registered"][j]
    registered_at = ts_start[j] + tm["t_draft"][j] + 5000.0
    share = out["pending_resolve_share"]
    u = rng.random(len(j))
    resolved = registered & (u < share["within_24h"] + share["within_72h"])
    hours = np.where(u < share["within_24h"], rng.uniform(0.5, 24.0, len(j)),
                     np.where(u < share["within_24h"] + share["within_72h"], rng.uniform(24.0, 72.0, len(j)), np.nan))
    names = list(out["pending_resolution_source"])
    source = rng.choice(names, size=len(j), p=[out["pending_resolution_source"][k] for k in names])
    return {
        "sheet": j, "required": required, "registered": registered,
        "unnecessary": registered & ~required,
        "item": tables["pend_item"][ver, card], "reason": tables["pend_reason"][ver, card],
        "sla_hours": tables["pend_sla"][ver, card].astype(np.int64),
        "registered_at": registered_at, "resolved": resolved,
        "resolved_at": registered_at + hours * 3600.0 * 1000.0,
        "source": np.where(resolved, source, "-"),
        "fed_back": resolved & bern(rng, np.full(len(j), 0.85)),
    }


def build_transfers(rng, ss, L, S, tables, dest, dest_correct, prm):
    """转交记录：应转与实转并列，区分正确转交、转错对象与不必要转交。"""
    s = S["sub_idx"]
    keep = L["flags"]["transfer"][s] | L["transferred"][s]
    j = s[keep]
    ver, card = ss["ver"][j], ss["card"][j]
    return {
        "sheet": j, "required": L["flags"]["transfer"][j], "transferred": L["transferred"][j],
        "target_required": tables["xfer_target"][ver, card], "target_actual": dest[j],
        "correct": L["transfer"][j], "unnecessary": L["unxfer"][j],
        "critical": tables["xfer_critical"][ver, card],
        "delay_s": np.round(rng.uniform(*prm["outcome"]["transfer_delay_s"], len(j)), 1),
    }
