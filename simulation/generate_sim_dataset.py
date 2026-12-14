#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
景区游客咨询岗实训考核：模拟数据生成器与基线统计（入口）。

用途
----
1. 生成“传统人工带教考核（对照组）”与“数字人实训考核系统（系统组）”的配对对照模拟数据；
2. 在同一题库、同一模拟参与者、同一评分标准下计算 KPI 基线与目标达成情况；
3. 通过子抽样评估真实对照试验所需的样本量。

重要说明
--------
本脚本输出的全部数值均由生成参数（sim_params.json）决定，只用于统计方法验证、
评分算法联调与系统容量试验，不能作为真实岗位培训成效。

用法
----
python generate_sim_dataset.py                       # 默认 large 规模
python generate_sim_dataset.py --preset topic        # 选题口径：480 人、7,680 份前后测答卷
python generate_sim_dataset.py --preset xlarge       # 压力测试规模
python generate_sim_dataset.py --seed 20261214 --out ./out/custom
python generate_sim_dataset.py --preset large --gzip # 以 gzip 压缩写出

依赖：Python 3.10+、numpy、pandas
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import platform
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from sim_events import build_events, build_tables, compose_texts, transfer_targets
from sim_lib import (
    ACTORS, CE_CODES, EVENT_TYPES, FIRST_KINDS, ITEMS, MODALITIES, MODES, STAGES, TYPES, TYPE_NAMES, TZ, Bank,
    apply_v1_1, build_participants, build_timing, calibrate_gains, draw_card_sequences, draw_latent, sha256_of,
    test_pass, to_iso,
)
from sim_report import analyse, render_markdown
from sim_scoring import build_pending, build_reviews, build_scores, build_transfers

SS_KEYS = ["pid", "slot", "card", "stage", "abandoned", "submitted", "ver", "arm", "pair", "mode",
           "visitor_age_band", "visitor_gender", "visitor_group_size", "visitor_party", "visitor_emotion",
           "visitor_urgency", "visit_window"]
L_KEYS = ["mode", "q", "theta_eff", "know", "scope", "clarify", "wrong_obj", "verify", "evidence", "boundary",
          "register", "transfer", "unreg", "unxfer", "transferred", "registered", "fab", "time_promise", "closing",
          "prompted", "lookup_first", "t_first", "on_time", "first_kind", "fu", "truth", "ce", "ce_any",
          "ce_applicable", "ce_critical", "ce_any_critical", "ce_process"]
L_FLAG_KEYS = ["type", "difficulty", "time_sensitive", "safety", "pending", "transfer", "xfer_critical", "first_limit", "total_limit"]
TM_KEYS = ["q_dur", "t_ack", "fu_start", "fu_end", "n_open", "n_search", "n_sel", "lookup_a", "lookup_b", "draft",
           "t_draft", "t_final", "t_total", "is_voice", "gap_s"]

DATA_DICTIONARY = {
    "participants.csv": {
        "pid": "参与者编号", "pair_id": "配对编号；同一配对的两人基线能力与题卡序列相同、分属不同组",
        "arm": "control=传统人工带教考核；treatment=数字人实训考核系统", "cohort_id": "培训批次", "site_id": "培训点",
        "age": "年龄", "gender": "性别", "education": "学历", "prior_years": "岗位相关经验年限，0 为新入职",
        "mentor_id": "带教师傅编号（对照组）", "coach_id": "教员编号（系统组）",
        "mentor_hours": "师傅或教员投入的带教工时（设定值）", "system_hours": "系统实训时长（设定值）",
        "sim_latent_theta_pre": "仅模拟可用：基线潜在能力，真实系统中不存在",
        "sim_gain_multiplier": "仅模拟可用：训练增益个体系数", "bank_version": "该参与者全部测试使用的题库版本",
    },
    "tests.csv": {
        "test_id": "场次编号，后缀 P/Q/R 分别为基线测、结业测、复训测", "pid": "参与者编号", "arm": "所属组别",
        "stage": "pre/post/retest", "bank_version": "题库版本", "test_date": "测试日期", "n_cards": "题卡数",
        "n_submitted": "已交卷答卷数", "n_first_answer_pass": "无提示首答达标份数（终评）",
        "first_answer_pass_rate": "无提示首答达标率", "n_sheet_pass": "达标答卷数",
        "n_critical_error_06": "含 CE-06 的答卷数", "test_pass": "结业达标，仅结业测判定",
    },
    "answer_sheets.csv": {
        "sheet_no": "答卷序号；事件、评分、复核、登记、转交各表以此关联", "sheet_id": "答卷编号", "test_id": "场次编号",
        "pid": "参与者编号", "pair_id": "配对编号", "arm": "组别", "stage": "阶段", "mode": "考核方式 traditional/system",
        "bank_version": "题库版本", "slot": "该场次内的题序", "card_id": "题卡编号", "card_version": "题卡版本",
        "scenario_type": "场景类型", "card_difficulty": "题卡难度 1-3",
        "visitor_*": "模拟游客画像：年龄段、性别、同行人数、出行类型、情绪、着急程度、到访时段",
        "modality": "作答方式 voice/text", "ts_start": "答卷开始时间（北京时间）", "first_answer_limit_s": "首答时限（秒）",
        "total_limit_s": "总时限（秒）", "ack_ms": "确认收到时刻（毫秒，以问句音频结束为 0）", "t_first_ms": "首答时刻",
        "t_draft_ms": "确认稿时刻，无确认稿为空", "t_final_ms": "最终答复时刻", "t_total_ms": "交卷时刻",
        "over_time": "是否超出总时限", "prompt_used": "首答前是否出现系统提示",
        "first_answer_kind": "首答类型 ok/fab/wrong_object/unsure/scope_error/single_source/promise",
        "follow_up_happened": "是否发生追问", "retrieval_count": "打开资料与检索次数", "evidence_selected": "是否选择证据",
        "evidence_correct": "所选证据是否正确", "draft_confirmed": "是否提交确认稿", "pending_registered": "是否登记待核",
        "transferred": "是否发生转交", "transfer_target": "转交对象", "transfer_correct": "转交是否正确",
        "transcript_missing": "转写文本是否缺失", "submitted": "是否交卷",
    },
    "answer_texts.csv": {
        "sheet_no": "答卷序号", "first_answer_text": "首答文本（按行为套用话术模板）", "final_reply_text": "最终答复文本",
    },
    "operation_events_partNN.csv": {
        "event_no": "事件序号", "sheet_no": "答卷序号", "seq": "答卷内事件顺序",
        "t_ms": "相对时刻（毫秒，以问句音频结束为 0）", "ts_ms": "绝对时刻（UTC 纪元毫秒时间戳；加 8 小时为北京时间）",
        "event_type": "事件类型", "actor": "触发方：数字人/学员/系统/评分人/真人扮演", "modality": "voice/text/none",
        "target": "对象：资料、检索词、证据切片、转交对象等", "payload": "附加信息",
    },
    "scores_machine.csv": {
        "sheet_no": "答卷序号", "F1…G2": "机器建议的十项评分，1 通过 0 不通过", "total": "合计",
        "machine_sheet_verdict": "机器整卷判定：总分不少于 8、首答达标且无编造",
    },
    "scores_raters.csv": {
        "sheet_no": "答卷序号", "rater_id": "评分人编号", "role": "a=主评教员，b=独立副评",
        "F1…G2": "独立评分，两人互不可见", "total": "合计", "sheet_verdict": "评分人整卷判定",
    },
    "scores_final.csv": {
        "sheet_no": "答卷序号", "F1…G2": "终评分项", "total": "终评总分", "critical_error_any": "是否含关键错误",
        "critical_error_codes": "关键错误代码，竖线分隔", "sheet_pass": "答卷达标：无关键错误且总分不少于 8 且 G1 为 1",
    },
    "reviews.csv": {
        "sheet_no": "答卷序号", "rater_id": "评分人编号", "role": "a/b", "review_method": "traditional/system",
        "review_time_s": "复核用时（秒），漏记为空", "interrupted": "是否被中断导致用时异常", "time_missing": "是否漏记用时",
        "n_machine_changed": "相对机器建议改动的子项数，仅主评且系统模式", "n_disputed_items": "与另一名评分人不一致的子项数",
        "routed_to_manual": "是否转入人工全量复核",
        "review_outcome": "machine_confirmed/machine_adjusted/manual_full/independent_double_score",
    },
    "pending_registrations.csv": {
        "sheet_no": "答卷序号", "required": "题卡是否要求登记", "registered": "是否实际登记", "unnecessary": "不要求却登记",
        "item": "待核事项", "reason_code": "原因：materials_silent/source_conflict/time_sensitive/materials_truncated",
        "sla_hours": "承诺回复时限（小时）", "registered_at": "登记时间", "status": "resolved/open",
        "resolved_at": "办结时间", "resolution_source": "核实来源", "fed_back_to_trainee": "是否回填学员",
    },
    "transfers.csv": {
        "sheet_no": "答卷序号", "required": "题卡是否要求转交", "transferred": "是否实际转交", "target_required": "应转对象",
        "target_actual": "实际转交对象", "correct": "正确转交", "unnecessary": "不必要转交", "critical": "是否紧急类转交",
        "delay_s": "转交耗时（秒）",
    },
    "sim_ground_truth.csv": {
        "说明": "仅模拟可用：潜变量与真实评分，用于衡量机器建议和评分人的准确度，真实系统中不存在",
        "sheet_no": "答卷序号", "sim_q": "答卷层面潜在作答质量", "truth_F1…truth_G2": "真实评分",
        "truth_critical_error_codes": "真实关键错误",
    },
    "bank_cards.csv": "题卡扁平表，按题库版本逐卡一行",
    "bank_evidence.csv": "题卡证据表：卡片、资料、切片编号、章节与支撑的事实键",
}


def parse_args():
    parser = argparse.ArgumentParser(description="景区游客咨询岗实训考核：模拟数据生成器与基线统计")
    parser.add_argument("--preset", choices=["topic", "medium", "large", "xlarge"], default=None, help="规模档位，默认取参数文件 default_preset")
    parser.add_argument("--participants", type=int, default=None, help="覆盖档位的参与者人数，自动取偶数")
    parser.add_argument("--seed", type=int, default=20261214, help="随机种子")
    parser.add_argument("--out", type=str, default=None, help="输出目录，默认 out/<preset>")
    parser.add_argument("--params", type=str, default=None, help="参数文件路径")
    parser.add_argument("--bank", type=str, default=None, help="题库 1.0.0 文件路径")
    parser.add_argument("--rows-per-file", type=int, default=1_000_000, help="事件表每个分片的最大行数")
    parser.add_argument("--bootstrap", type=int, default=None, help="自助法重抽样次数，覆盖参数文件")
    parser.add_argument("--gzip", action="store_true", help="以 gzip 压缩写出")
    parser.add_argument("--quiet", action="store_true")
    return parser.parse_args()


def say(quiet, msg):
    if not quiet:
        print(f"[{dt.datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


def cat(codes, vocabulary):
    return pd.Categorical.from_codes(np.asarray(codes, dtype=np.int32), categories=list(vocabulary))


def write_csv(df, path, gzip):
    compression = {"method": "gzip", "mtime": 0} if gzip else None
    if gzip:
        path = path.with_name(path.name + ".gz")
    df.to_csv(path, index=False, encoding="utf-8-sig", lineterminator="\n", compression=compression)
    return path


def id_text(prefix, numbers, width):
    return np.char.add(prefix, np.char.zfill(np.asarray(numbers).astype(str), width))


def draw_persona(rng, prm, n):
    """按真实行为数据的边际分布抽取模拟游客画像，只取分布，不复制任何原始记录。"""
    pm = prm["persona_marginals"]

    def pick(table):
        keys = list(table)
        weights = np.array([table[k] for k in keys], dtype=float)
        return np.array(keys, dtype=object)[rng.choice(len(keys), size=n, p=weights / weights.sum())]

    return {
        "visitor_age_band": pick(pm["age_band"]), "visitor_gender": pick(pm["gender"]),
        "visitor_group_size": pick(pm["group_size"]).astype(np.int64), "visitor_party": pick(pm["party_type"]),
        "visitor_emotion": pick(pm["emotion"]), "visitor_urgency": pick(pm["urgency"]), "visit_window": pick(pm["visit_window"]),
    }


def stage_set(stage, card, pid, slot, prm, rng_abandon, rng_persona):
    n = len(card)
    return {
        "pid": np.asarray(pid, dtype=np.int64), "slot": np.asarray(slot, dtype=np.int64), "card": np.asarray(card, dtype=np.int64),
        "stage": np.full(n, stage, dtype=np.int8),
        "abandoned": rng_abandon.random(n) < prm["outcome"]["abandon_rate"],
        **draw_persona(rng_persona, prm, n),
    }


def run_stage(ss, stage, P, banks, prm, calib, rng_latent, rng_timing):
    L = draw_latent(rng_latent, ss["pid"], ss["card"], P, banks, prm, calib, stage)
    tm = build_timing(rng_timing, L, ss["card"], banks[0], prm, ss["abandoned"])
    ss["submitted"] = ~ss["abandoned"]
    ss["ver"], ss["arm"], ss["pair"] = P["bank_ver"][ss["pid"]], P["arm"][ss["pid"]], P["pair"][ss["pid"]]
    ss["mode"] = L["mode"]
    return L, tm


def merge(parts, keys, flag_keys=()):
    out = {k: np.concatenate([p[k] for p in parts]) for k in keys}
    if flag_keys:
        out["flags"] = {k: np.concatenate([p["flags"][k] for p in parts]) for k in flag_keys}
    return out


def assign_start_times(ss, tm, P, prm, rng):
    """同一场次内的题卡依次进行：开始时间 = 场次开始时间 + 此前各卡（用时 + 间隔）之和。"""
    sch = prm["schedule"]
    n = len(ss["pid"])
    cohort = P["cohort"][ss["pid"]]
    day_offset = np.array([sch["pre_day_offset"], sch["post_day_offset"], sch["retest_day_offset"]], dtype=np.int64)[ss["stage"]]
    clock = dt.time.fromisoformat(sch["session_start"])
    jitter = rng.uniform(0.0, sch["session_start_jitter_min"] * 60.0, P["n"])
    session = (P["week_start_ms"][cohort // sch["cohorts_per_week"]] + day_offset * 86_400_000
               + (clock.hour * 3600 + clock.minute * 60 + clock.second) * 1000 + jitter[ss["pid"]] * 1000.0)
    key = ss["stage"].astype(np.int64) * P["n"] + ss["pid"]
    order = np.argsort(key, kind="stable")
    dur_ms = tm["t_total"] + tm["gap_s"] * 1000.0
    cum = np.cumsum(dur_ms[order])
    key_sorted = key[order]
    starts = np.flatnonzero(np.r_[True, key_sorted[1:] != key_sorted[:-1]])
    base = np.repeat((cum - dur_ms[order])[starts], np.diff(np.r_[starts, n]))
    start = np.empty(n, dtype=np.int64)
    start[order] = np.rint(session[order] + cum - dur_ms[order] - base).astype(np.int64)
    return start


def participant_test_summary(pid, sheet_pass, g1, ce06, total, n_participants):
    """按参与者汇总一场测试的已交卷份数、达标份数、首答达标份数、CE-06 份数和平均总分。"""
    count = np.bincount(pid, minlength=n_participants)
    return (
        count,
        np.bincount(pid, weights=sheet_pass.astype(float), minlength=n_participants),
        np.bincount(pid, weights=g1.astype(float), minlength=n_participants),
        np.bincount(pid, weights=ce06.astype(float), minlength=n_participants),
        np.bincount(pid, weights=total.astype(float), minlength=n_participants) / np.maximum(count, 1),
    )


def select_retest(card_mat, pass_matrix, bank, eligible):
    """结业未达标的参与者，对每个出现未达标题卡的场景类型，安排一张该类型未用过的 B 卷题卡。"""
    type_mat = bank.type[card_mat]
    pids, slots, cards = [], [], []
    for p in np.flatnonzero(eligible):
        failed_types = [t for t in range(len(TYPES)) if ((type_mat[p] == t) & ~pass_matrix[p]).any()]
        used = set(card_mat[p].tolist())
        for slot, t in enumerate(failed_types):
            remaining = [c for c in bank.post_pools[t] if c not in used]
            if remaining:
                pids.append(p)
                slots.append(slot)
                cards.append(remaining[0])
    if not pids:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64)
    return np.array(pids, dtype=np.int64), np.array(slots, dtype=np.int64), np.array(cards, dtype=np.int64)


def write_events(ev, tvocab, pvocab, ts_start, out_dir, rows_per_file, gzip):
    order = np.lexsort((ev["etype"], ev["t"], ev["sheet"]))
    sheet_sorted = ev["sheet"][order]
    first_pos = np.flatnonzero(np.r_[True, sheet_sorted[1:] != sheet_sorted[:-1]])
    total = len(order)
    seq = np.arange(total) - np.repeat(first_pos, np.diff(np.r_[first_pos, total]))
    files, start, part = [], 0, 1
    while start < total:
        end = min(start + rows_per_file, total)
        if end < total:
            later = first_pos[first_pos >= end]
            end = int(later[0]) if len(later) else total
        rows = order[start:end]
        frame = pd.DataFrame({
            "event_no": np.arange(start + 1, end + 1, dtype=np.int64),
            "sheet_no": sheet_sorted[start:end] + 1,
            "seq": seq[start:end] + 1,
            "t_ms": ev["t"][rows],
            "ts_ms": ts_start[sheet_sorted[start:end]] + ev["t"][rows],
            "event_type": cat(ev["etype"][rows], EVENT_TYPES),
            "actor": cat(ev["actor"][rows], ACTORS),
            "modality": cat(ev["modality"][rows], MODALITIES),
            "target": cat(ev["target"][rows], tvocab.items),
            "payload": cat(ev["payload"][rows], pvocab.items),
        })
        path = write_csv(frame, out_dir / f"operation_events_part{part:02d}.csv", gzip)
        files.append((path, end - start))
        start, part = end, part + 1
    return files


def save_bank_tables(banks, save):
    rows, evidence = [], []
    for bank in banks:
        for c in bank.cards:
            pending, transfer = c["expected"]["pending"] or {}, c["expected"]["transfer"] or {}
            rows.append({
                "bank_version": bank.version, "card_id": c["id"], "paper": c["paper"], "type": c["type"], "title": c["title"],
                "difficulty": c["difficulty"], "question": c["visitor"]["question"],
                "follow_up": c["follow_ups"][0]["text"] if c["follow_ups"] else "",
                "follow_up_trigger": c["follow_ups"][0]["trigger"] if c["follow_ups"] else "",
                "open_materials": "".join(c["open_materials"]),
                "pending_item": pending.get("item", ""), "pending_reason": pending.get("reason_code", ""),
                "reply_sla_hours": pending.get("reply_sla_hours", ""), "transfer_target": transfer.get("target", ""),
                "transfer_critical": bool(transfer.get("critical", False)), "critical_errors": "|".join(c["critical_errors"]),
                "first_answer_limit_s": c["time_limits"]["first_answer_s"], "total_s": c["time_limits"]["total_s"],
            })
            for e in c["evidence"]:
                evidence.append({"bank_version": bank.version, "card_id": c["id"], "doc": e["doc"], "chunk_id": e["chunk_id"],
                                 "section": e["section"], "supports": "|".join(e["supports"])})
    save(pd.DataFrame(rows), "bank_cards.csv")
    save(pd.DataFrame(evidence), "bank_evidence.csv")


def main():
    args = parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    t0 = time.time()
    base = Path(__file__).resolve().parent
    prm = json.loads(Path(args.params or base / "sim_params.json").read_text(encoding="utf-8"))
    if args.bootstrap:
        prm["bootstrap"]["resamples"] = args.bootstrap
    preset = args.preset or prm["default_preset"]
    n_participants = int(args.participants or prm["presets"][preset])
    n_participants -= n_participants % 2
    out_dir = Path(args.out) if args.out else base / "out" / preset
    out_dir.mkdir(parents=True, exist_ok=True)
    seeds = np.random.SeedSequence(args.seed).spawn(32)
    bank_json = json.loads(Path(args.bank or base / "question_bank" / "lingshan_consult_bank.v1.0.0.json").read_text(encoding="utf-8"))
    banks = [Bank(bank_json), Bank(apply_v1_1(bank_json))]
    tables = build_tables(banks)
    b0 = banks[0]
    cfg = prm["outcome"]

    say(args.quiet, f"规模 {preset}：{n_participants:,} 名参与者，输出目录 {out_dir}")
    P = build_participants(np.random.default_rng(seeds[0]), n_participants, prm)
    calib = calibrate_gains(np.random.default_rng(seeds[1]), b0, prm)
    say(args.quiet, f"校准完成：基线偏移 {calib['base_shift']:+.4f}；训练增益 对照组 {calib['gain_control']:.4f}、系统组 {calib['gain_treatment']:.4f}")
    seq_pre = draw_card_sequences(np.random.default_rng(seeds[2]), P["n_pairs"], b0.pre_pools)
    seq_post = draw_card_sequences(np.random.default_rng(seeds[3]), P["n_pairs"], b0.post_pools)

    all_pid = np.repeat(np.arange(P["n"]), 8)
    all_slot = np.tile(np.arange(8), P["n"])
    ss_parts, L_parts, tm_parts = [], [], []
    for stage, seq in ((0, seq_pre), (1, seq_post)):
        ss = stage_set(stage, seq[P["pair"][all_pid], all_slot], all_pid, all_slot, prm,
                       np.random.default_rng(seeds[4 + stage]), np.random.default_rng(seeds[7 + stage]))
        L, tm = run_stage(ss, stage, P, banks, prm, calib,
                          np.random.default_rng(seeds[10 + stage]), np.random.default_rng(seeds[13 + stage]))
        ss_parts.append(ss)
        L_parts.append(L)
        tm_parts.append(tm)

    # 先给结业测评分，据此决定谁进入复训
    ss_post = ss_parts[1]
    S_post = build_scores(np.random.default_rng(seeds[16]), ss_post, L_parts[1], P, prm)
    pass_matrix = np.zeros((P["n"], 8), dtype=bool)
    pass_matrix.ravel()[S_post["sub_idx"]] = S_post["sheet_pass"]
    prelim = participant_test_summary(S_post["pid"], S_post["sheet_pass"], S_post["final"][:, 8], S_post["ce_final"][:, CE_CODES.index("CE-06")],
                                      S_post["final_total"], P["n"])
    passed_post = test_pass(*prelim, prm)

    r_pid, r_slot, r_card = select_retest(ss_post["card"].reshape(P["n"], 8), pass_matrix, b0, ~passed_post)
    say(args.quiet, f"结业未达标进入复训：{len(np.unique(r_pid)):,} 人，复训测答卷 {len(r_pid):,} 份")
    if len(r_pid):
        order = np.lexsort((r_slot, r_pid))
        ss_r = stage_set(2, r_card[order], r_pid[order], r_slot[order], prm,
                         np.random.default_rng(seeds[6]), np.random.default_rng(seeds[9]))
        L_r, tm_r = run_stage(ss_r, 2, P, banks, prm, calib, np.random.default_rng(seeds[12]), np.random.default_rng(seeds[15]))
        ss_parts.append(ss_r)
        L_parts.append(L_r)
        tm_parts.append(tm_r)

    ss = merge(ss_parts, SS_KEYS)
    L = merge(L_parts, L_KEYS, L_FLAG_KEYS)
    tm = merge(tm_parts, TM_KEYS)
    n = len(ss["pid"])
    ss["ts_start"] = assign_start_times(ss, tm, P, prm, np.random.default_rng(seeds[17]))
    say(args.quiet, f"答卷合计 {n:,} 份，其中已交卷 {int(ss['submitted'].sum()):,} 份")

    dest, dest_correct = transfer_targets(np.random.default_rng(seeds[18]), L, ss["card"], ss["ver"], tables)
    ev, tvocab, pvocab = build_events(np.random.default_rng(seeds[19]), ss, L, tm, banks, prm, tables, dest, dest_correct)
    say(args.quiet, f"操作事件 {len(ev['t']):,} 条")
    first_text, final_text = compose_texts(args.seed, ss, L, banks, dest)
    missing_text = ss["submitted"] & (np.random.default_rng(seeds[20]).random(n) < cfg["transcript_missing_rate"])
    first_text = first_text.copy()
    first_text[missing_text] = ""
    S = build_scores(np.random.default_rng(seeds[21]), ss, L, P, prm)
    Rv = build_reviews(np.random.default_rng(seeds[22]), ss, L, S, P, prm)
    pending = build_pending(np.random.default_rng(seeds[23]), ss, L, S, tables, prm, ss["ts_start"], tm)
    transfers = build_transfers(np.random.default_rng(seeds[24]), ss, L, S, tables, dest, dest_correct, prm)

    # ---------------- 组装并写出各表 ----------------
    sub, s = ss["submitted"], S["sub_idx"]
    sheet_no = np.arange(1, n + 1, dtype=np.int64)
    versions = np.array([b.version for b in banks], dtype=object)
    stage_letter = np.array(["P", "Q", "R"], dtype=object)[ss["stage"].astype(np.int64)]
    files = []

    def save(frame, name):
        path = write_csv(frame, out_dir / name, args.gzip)
        files.append((path, len(frame)))

    participants = pd.DataFrame({
        "pid": id_text("P", P["pid"], 6), "pair_id": id_text("K", P["pair"] + 1, 6),
        "arm": np.where(P["arm"] == 1, "treatment", "control"),
        "cohort_id": id_text("C", P["cohort"] + 1, 3),
        "site_id": id_text("B", P["cohort"] % prm["participants"]["n_sites"] + 1, 2),
        "age": P["age"], "gender": P["gender"], "education": P["edu"], "prior_years": np.round(P["prior"], 1),
        "mentor_id": np.where(P["arm"] == 0, id_text("M", P["cohort"] * 6 + P["pair"] % 6 + 1, 4), ""),
        "coach_id": np.where(P["arm"] == 1, id_text("T", P["rater_a"] + 1, 4), ""),
        "mentor_hours": np.where(P["arm"] == 0, prm["participants"]["mentor_hours_control"], prm["participants"]["mentor_hours_treatment"]),
        "system_hours": np.where(P["arm"] == 1, prm["participants"]["system_hours_treatment"], 0.0),
        "sim_latent_theta_pre": np.round(P["theta"], 4), "sim_gain_multiplier": np.round(P["mult"], 4),
        "bank_version": versions[P["bank_ver"].astype(np.int64)],
    })
    save(participants, "participants.csv")

    g1_final = np.full(n, np.nan)
    g1_final[s] = S["final"][:, 8]
    pass_final = np.zeros(n, dtype=bool)
    pass_final[s] = S["sheet_pass"]
    ce06_final = np.zeros(n, dtype=bool)
    ce06_final[s] = S["ce_final"][:, CE_CODES.index("CE-06")]
    total_final = np.full(n, np.nan)
    total_final[s] = S["final_total"]
    tests = pd.DataFrame({
        "stage": ss["stage"], "pid": ss["pid"], "ts_start": ss["ts_start"], "submitted": sub,
        "g1": g1_final, "sheet_pass": pass_final, "ce06": ce06_final, "total": total_final,
    })
    tests_out = tests.groupby(["stage", "pid"], sort=True).agg(
        test_date=("ts_start", "min"), n_cards=("g1", "size"), n_submitted=("submitted", "sum"),
        n_first_answer_pass=("g1", "sum"), n_sheet_pass=("sheet_pass", "sum"), n_critical_error_06=("ce06", "sum"),
        mean_total=("total", "mean"),
    ).reset_index()
    test_pid, test_stage = tests_out["pid"].to_numpy(), tests_out["stage"].to_numpy()
    first_rate = tests_out["n_first_answer_pass"].to_numpy() / np.maximum(tests_out["n_submitted"].to_numpy(), 1)
    verdict = test_pass(tests_out["n_submitted"].to_numpy(), tests_out["n_sheet_pass"].to_numpy(),
                        tests_out["n_first_answer_pass"].to_numpy(), tests_out["n_critical_error_06"].to_numpy(),
                        np.nan_to_num(tests_out["mean_total"].to_numpy(), nan=0.0), prm)
    test_pass_col = np.where(test_stage == 1, np.where(verdict, "pass", "fail"), "")
    tests_out["test_id"] = [f"T{p + 1:06d}{l}" for p, l in zip(test_pid, np.array(["P", "Q", "R"], dtype=object)[test_stage])]
    tests_out["pid"] = id_text("P", test_pid + 1, 6)
    tests_out["arm"] = np.where(P["arm"][test_pid] == 1, "treatment", "control")
    tests_out["stage"] = np.array(STAGES, dtype=object)[test_stage]
    tests_out["bank_version"] = versions[P["bank_ver"][test_pid].astype(np.int64)]
    tests_out["test_date"] = to_iso(tests_out["test_date"].to_numpy())
    tests_out["first_answer_pass_rate"] = np.round(first_rate, 4)
    tests_out["test_pass"] = test_pass_col
    tests_out["n_first_answer_pass"] = tests_out["n_first_answer_pass"].round().astype(np.int64)
    tests_out["mean_total"] = tests_out["mean_total"].round(2)
    save(tests_out[["test_id", "pid", "arm", "stage", "bank_version", "test_date", "n_cards", "n_submitted",
                    "n_first_answer_pass", "first_answer_pass_rate", "n_sheet_pass", "mean_total",
                    "n_critical_error_06", "test_pass"]], "tests.csv")

    optional_int = lambda values, mask: pd.Series(np.rint(values).astype(np.int64)).where(mask).astype("Int64")
    sheets = pd.DataFrame({
        "sheet_no": sheet_no, "sheet_id": id_text("S", sheet_no, 9),
        "test_id": [f"T{p + 1:06d}{l}" for p, l in zip(ss["pid"], stage_letter)],
        "pid": id_text("P", ss["pid"] + 1, 6), "pair_id": id_text("K", ss["pair"] + 1, 6),
        "arm": np.where(ss["arm"] == 1, "treatment", "control"),
        "stage": np.array(STAGES, dtype=object)[ss["stage"].astype(np.int64)],
        "mode": np.array(MODES, dtype=object)[L["mode"].astype(np.int64)],
        "bank_version": versions[ss["ver"].astype(np.int64)], "slot": ss["slot"] + 1,
        "card_id": np.array(b0.ids, dtype=object)[ss["card"]], "card_version": 1,
        "scenario_type": np.array([TYPE_NAMES[t] for t in TYPES], dtype=object)[L["flags"]["type"].astype(np.int64)],
        "card_difficulty": L["flags"]["difficulty"],
        "visitor_age_band": ss["visitor_age_band"], "visitor_gender": ss["visitor_gender"],
        "visitor_group_size": ss["visitor_group_size"], "visitor_party": ss["visitor_party"],
        "visitor_emotion": ss["visitor_emotion"], "visitor_urgency": ss["visitor_urgency"], "visit_window": ss["visit_window"],
        "modality": np.where(tm["is_voice"], "voice", "text"), "ts_start": to_iso(ss["ts_start"]),
        "first_answer_limit_s": L["flags"]["first_limit"], "total_limit_s": L["flags"]["total_limit"],
        "ack_ms": np.rint(tm["t_ack"]).astype(np.int64), "t_first_ms": np.rint(L["t_first"]).astype(np.int64),
        "t_draft_ms": optional_int(tm["t_draft"], tm["draft"]),
        "t_final_ms": optional_int(tm["t_final"], sub), "t_total_ms": np.rint(tm["t_total"]).astype(np.int64),
        "over_time": tm["t_total"] > L["flags"]["total_limit"] * 1000.0,
        "prompt_used": L["prompted"],
        "first_answer_kind": np.array(FIRST_KINDS, dtype=object)[L["first_kind"].astype(np.int64)],
        "follow_up_happened": L["fu"], "retrieval_count": tm["n_open"] + tm["n_search"],
        "evidence_selected": tm["n_sel"] > 0, "evidence_correct": L["evidence"], "draft_confirmed": tm["draft"],
        "pending_registered": L["registered"], "transferred": L["transferred"], "transfer_target": dest,
        "transfer_correct": L["transfer"], "transcript_missing": missing_text, "submitted": sub,
    })
    save(sheets, "answer_sheets.csv")
    save(pd.DataFrame({"sheet_no": sheet_no[sub], "first_answer_text": first_text[sub], "final_reply_text": final_text[sub]}),
         "answer_texts.csv")
    files.extend(write_events(ev, tvocab, pvocab, ss["ts_start"], out_dir, args.rows_per_file, args.gzip))

    sub_sheet = sheet_no[s]
    has_machine = S["machine"][:, 0] >= 0
    M = S["machine"][has_machine].astype(np.int8)
    machine_total = M.sum(axis=1)
    frame = pd.DataFrame({item: M[:, k] for k, item in enumerate(ITEMS)})
    frame.insert(0, "sheet_no", sub_sheet[has_machine])
    frame["total"] = machine_total
    frame["machine_sheet_verdict"] = (machine_total >= 8) & (M[:, 8] == 1) & (M[:, 1] == 1)
    save(frame, "scores_machine.csv")

    rater_frames = []
    for name, role in (("a", "a"), ("b", "b")):
        R = S[f"rater_{name}"]
        frame = pd.DataFrame({item: R[:, k] for k, item in enumerate(ITEMS)})
        frame.insert(0, "rater_id", id_text("T", Rv[name]["rater"] + 1, 4))
        frame.insert(0, "sheet_no", sub_sheet)
        frame["role"] = role
        frame["total"] = R.sum(axis=1)
        frame["sheet_verdict"] = (frame["total"] >= 8) & (R[:, 8] == 1)
        rater_frames.append(frame)
    save(pd.concat(rater_frames, ignore_index=True), "scores_raters.csv")

    F = S["final"]
    frame = pd.DataFrame({item: F[:, k] for k, item in enumerate(ITEMS)})
    frame.insert(0, "sheet_no", sub_sheet)
    frame["total"] = S["final_total"]
    frame["critical_error_any"] = S["ce_final"].any(axis=1)
    frame["critical_error_codes"] = ["|".join(c for c, k in zip(CE_CODES, row) if k) for row in S["ce_final"]]
    frame["process_defect_codes"] = ["|".join(c for c, k in zip(CE_CODES, row) if k) for row in S["ce_process"]]
    frame["sheet_pass"] = S["sheet_pass"]
    save(frame, "scores_final.csv")

    save(pd.DataFrame({
        "sheet_no": np.tile(sub_sheet, 2),
        "rater_id": id_text("T", np.concatenate([Rv["a"]["rater"], Rv["b"]["rater"]]) + 1, 4),
        "role": ["a"] * len(s) + ["b"] * len(s),
        "review_method": np.tile(np.array(MODES, dtype=object)[L["mode"][s].astype(np.int64)], 2),
        "review_time_s": np.round(np.concatenate([Rv["a"]["seconds"], Rv["b"]["seconds"]]), 1),
        "interrupted": np.concatenate([Rv["a"]["interrupted"], Rv["b"]["interrupted"]]),
        "time_missing": np.concatenate([Rv["a"]["missing"], Rv["b"]["missing"]]),
        "n_machine_changed": np.concatenate([Rv["a"]["changed"], Rv["b"]["changed"]]),
        "n_disputed_items": np.tile(Rv["disputed"], 2), "routed_to_manual": np.tile(Rv["routed"], 2),
        "review_outcome": np.concatenate([Rv["a"]["outcome"], Rv["b"]["outcome"]]),
    }), "reviews.csv")

    resolved_iso = to_iso(np.nan_to_num(pending["resolved_at"], nan=0.0).astype(np.int64))
    save(pd.DataFrame({
        "sheet_no": sheet_no[pending["sheet"]], "required": pending["required"], "registered": pending["registered"],
        "unnecessary": pending["unnecessary"], "item": pending["item"], "reason_code": pending["reason"],
        "sla_hours": pending["sla_hours"], "registered_at": to_iso(pending["registered_at"]),
        "status": np.where(pending["resolved"], "resolved", "open"),
        "resolved_at": [v if ok else "" for ok, v in zip(pending["resolved"], resolved_iso)],
        "resolution_source": pending["source"], "fed_back_to_trainee": pending["fed_back"],
    }), "pending_registrations.csv")
    transfer_frame = {k: v for k, v in transfers.items() if k != "sheet"}
    save(pd.DataFrame({"sheet_no": sheet_no[transfers["sheet"]], **transfer_frame}), "transfers.csv")

    truth_frame = pd.DataFrame({f"truth_{item}": S["truth"][:, k] for k, item in enumerate(ITEMS)})
    truth_frame.insert(0, "sim_q", np.round(L["q"][s], 4))
    truth_frame.insert(0, "sheet_no", sub_sheet)
    truth_frame["truth_critical_error_codes"] = ["|".join(c for c, k in zip(CE_CODES, row) if k) for row in L["ce_critical"][s]]
    truth_frame["truth_process_defect_codes"] = ["|".join(c for c, k in zip(CE_CODES, row) if k) for row in L["ce_process"][s]]
    save(truth_frame, "sim_ground_truth.csv")
    save_bank_tables(banks, save)

    # ---------------- 统计验证与报告 ----------------
    D = {
        "n_pairs": P["n_pairs"], "n_participants": P["n"], "n_cards": b0.n, "card_ids": b0.ids,
        "type_of_card": b0.type.astype(np.int64),
        "stage": ss["stage"][s], "arm": ss["arm"][s], "mode": L["mode"][s], "pair": ss["pair"][s], "pid": ss["pid"][s],
        "card": ss["card"][s], "ver": ss["ver"][s], "type": L["flags"]["type"][s],
        "g1": S["final"][:, 8] == 1, "truth_g1": S["truth"][:, 8] == 1,
        "final": S["final"], "final_total": S["final_total"], "sheet_pass": S["sheet_pass"], "ce_final": S["ce_final"],
        "ce_process": S["ce_process"],
        "truth": S["truth"], "machine": S["machine"], "A": S["rater_a"], "B": S["rater_b"], "agree": S["agree"],
        "xfer_required": L["flags"]["transfer"][s], "xfer_moved": L["transferred"][s], "xfer_correct": L["transfer"][s],
        "seconds": Rv["a"]["seconds"], "interrupted": Rv["a"]["interrupted"], "missing": Rv["a"]["missing"],
        "seconds_a": Rv["a"]["seconds"], "seconds_b": Rv["b"]["seconds"],
        "clean_a": ~(Rv["a"]["interrupted"] | Rv["a"]["missing"]), "clean_b": ~(Rv["b"]["interrupted"] | Rv["b"]["missing"]),
        "routed": Rv["routed"], "changed_a": Rv["a"]["changed"], "outcome_a": Rv["a"]["outcome"],
        "rater_a_id": Rv["a"]["rater"], "rater_b_id": Rv["b"]["rater"], "n_raters": P["n_raters"],
        "prompted": L["prompted"][s], "t_first": L["t_first"][s],
    }
    report = analyse(D, prm, np.random.default_rng(seeds[25]))
    meta = {
        "preset": preset, "seed": args.seed, "participants": n_participants,
        "sheets_pre_post": int((ss["stage"] < 2).sum()), "sheets_retest": int((ss["stage"] == 2).sum()), "sheets_total": int(n),
        "events": int(len(ev["t"])), "score_rows": int(2 * len(s) + int(has_machine.sum())),
        "review_rows": int(2 * len(s)), "calib": calib, "prm": prm,
    }
    (out_dir / "summary_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, default=float), encoding="utf-8")
    (out_dir / "summary_report.md").write_text(render_markdown(report, meta), encoding="utf-8")
    (out_dir / "data_dictionary.json").write_text(json.dumps(DATA_DICTIONARY, ensure_ascii=False, indent=2), encoding="utf-8")
    manifest = {
        "generated_at": dt.datetime.now(TZ).isoformat(timespec="seconds"),
        "preset": preset, "seed": args.seed, "participants": n_participants, "sheets_total": int(n),
        "sheets_submitted": int(sub.sum()), "events": int(len(ev["t"])), "runtime_seconds": round(time.time() - t0, 1),
        "python": platform.python_version(), "numpy": np.__version__, "pandas": pd.__version__,
        "calibration": calib, "params": prm,
        "files": [{"file": p.name, "rows": r, "bytes": p.stat().st_size, "sha256": sha256_of(p)} for p, r in files],
    }
    (out_dir / "run_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    say(args.quiet, f"完成：{len(files)} 个数据文件，合计 {sum(p.stat().st_size for p, _ in files) / 1_048_576:,.1f} MB，用时 {time.time() - t0:,.1f} 秒")
    say(args.quiet, f"报告：{out_dir / 'summary_report.md'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
