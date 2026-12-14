#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""操作事件流与作答文本：把潜在行为展开成可追溯的时间线记录。"""
from __future__ import annotations

import random

import numpy as np

from sim_lib import (
    A_DH, A_HUMAN, A_RATER, A_SYS, A_TRAIN, DESTINATIONS, DISTRACTOR_CHUNKS, ET, FIRST_KINDS, GREETINGS,
    M_NONE, M_TEXT, M_VOICE, MODALITIES, SEARCH_TERMS, SYSTEM, TRADITIONAL, TYPES, EventBuilder, bern,
    expand, uniform_ms, versioned_table,
)


def build_tables(banks):
    """题卡静态信息表。带版本差异的字段是 版本数 × 卡片数，其余按卡片下标取用。"""
    b0 = banks[0]
    pending = lambda c, v: banks[v].cards[c]["expected"]["pending"]
    transfer = lambda c, v: banks[v].cards[c]["expected"]["transfer"]
    return {
        "pend_item": versioned_table(banks, lambda c, v: (pending(c, v) or {}).get("item", "-")),
        "pend_reason": versioned_table(banks, lambda c, v: (pending(c, v) or {}).get("reason_code", "-")),
        "pend_sla": versioned_table(banks, lambda c, v: (pending(c, v) or {}).get("reply_sla_hours", 0)),
        "xfer_target": versioned_table(banks, lambda c, v: (transfer(c, v) or {}).get("target", "-")),
        "xfer_critical": versioned_table(banks, lambda c, v: bool((transfer(c, v) or {}).get("critical", False))),
        "evid_chunks": np.array([([e["chunk_id"] for e in c["evidence"]] + ["-"] * 4)[:4] for c in b0.cards], dtype=object),
        "n_evid": np.array([len(c["evidence"]) for c in b0.cards], dtype=np.int64),
        "open_docs": np.array([[f"doc_{d}" for d in (c["open_materials"] * 2)[:2]] for c in b0.cards], dtype=object),
        "n_terms": np.array([len(SEARCH_TERMS[t]) for t in TYPES], dtype=np.int64),
    }


def transfer_targets(rng, L, card, ver, tables):
    """给发生转交的答卷指定转交对象。应转且成功为正确转交；不应转却转了为不必要转交。"""
    n = len(card)
    dest = np.full(n, "-", dtype=object)
    moved = np.flatnonzero(L["transferred"])
    if len(moved):
        want = tables["xfer_target"][ver[moved], card[moved]]
        all_dest = np.array(DESTINATIONS, dtype=object)
        pick = rng.integers(0, len(all_dest), len(moved))
        wrong = all_dest[pick]
        wrong = np.where(wrong == want, all_dest[(pick + 1) % len(all_dest)], wrong)
        dest[moved] = np.where(L["transfer"][moved], want, wrong)
    return dest, L["transfer"].copy()


def build_events(rng, ss, L, tm, banks, prm, tables, dest, dest_correct):
    """生成全部操作事件。系统模式记录完整过程；传统模式只有录音与纸面记录。"""
    ev = EventBuilder()
    payload_vocab, target_vocab = ev.pvocab, ev.tvocab
    n = len(ss["card"])
    idx = np.arange(n, dtype=np.int64)
    b0 = banks[0]
    card, ver, sub = ss["card"], ss["ver"], ss["submitted"]
    abandoned = ~sub
    itx = prm["interaction"]
    modality_of = lambda j: np.where(tm["is_voice"][j], M_VOICE, M_TEXT)
    first_payload = lambda j: payload_vocab.codes([f"first:{FIRST_KINDS[k]}" for k in L["first_kind"][j]])

    def trainee_utterance(j, t_end, n_chars, start_payload, end_type, end_payload):
        dur = itx["utterance_base_ms"] + itx["utterance_ms_per_char"] * n_chars
        voice = tm["is_voice"][j]
        ev.add(j, t_end - dur, np.where(voice, ET["REC_START"], ET["TEXT_INPUT_START"]), A_TRAIN, modality_of(j), 0, start_payload)
        ev.add(j, t_end, end_type, A_TRAIN, modality_of(j), 0, end_payload)

    def spread(row, k, count):
        """把同一类查证事件均匀散布在该答卷的查证窗口内；count 须已按 row 取好。"""
        span = np.maximum(tm["lookup_b"][row] - tm["lookup_a"][row], 300.0)
        return tm["lookup_a"][row] + span * (k + rng.uniform(0.15, 0.85, len(row))) / np.maximum(count, 1)

    # ---------------- 系统模式 ----------------
    i = idx[L["mode"] == SYSTEM]
    m = len(i)
    if m:
        ev.add(i, -tm["q_dur"][i], ET["DH_UTTER_START"], A_DH, M_VOICE, 0, payload_vocab.get("utt:Q1"))
        ev.add(i, 0.0, ET["DH_UTTER_END"], A_DH, M_VOICE, 0, payload_vocab.get("utt:Q1"))
        ev.add(i, tm["t_ack"][i], ET["ACK"], A_TRAIN, modality_of(i), 0, payload_vocab.get("utt:ACK"))
        # 重听请求与重播
        j = i[bern(rng, np.full(m, itx["replay_rate"]))]
        t = uniform_ms(rng, 0.6, 5.0, len(j))
        ev.add(j, t, ET["REPLAY_REQ"], A_TRAIN, M_NONE, 0, payload_vocab.get("req:replay"))
        ev.add(j, t + 1200.0, ET["DH_UTTER_START"], A_DH, M_VOICE, 0, payload_vocab.get("utt:Q1_R"))
        ev.add(j, t + 1200.0 + tm["q_dur"][j], ET["DH_UTTER_END"], A_DH, M_VOICE, 0, payload_vocab.get("utt:Q1_R"))
        # 系统提示（出现提示后的首答不计为“无提示首答”）
        j = i[L["prompted"][i]]
        if len(j):
            limit_ms = L["flags"]["first_limit"][j].astype(np.float64) * 1000.0
            t = 3000.0 + np.maximum(limit_ms - 3500.0, 500.0) * rng.random(len(j))
            ev.add(j, t, ET["HINT_SHOW"], A_SYS, M_NONE, target_vocab.get("hint"),
                   payload_vocab.codes([f"hint:{b0.ids[c]}" for c in card[j]]))
        # 首答
        trainee_utterance(i, L["t_first"][i], rng.integers(8, 30, m), payload_vocab.get("utt:FIRST"), ET["FIRST_ANSWER"], first_payload(i))
        # 追问
        j = i[L["fu"][i]]
        if len(j):
            ev.add(j, L["t_first"][j] + 600.0, ET["FU_TRIGGER"], A_SYS, M_NONE, 0,
                   payload_vocab.codes([f"trigger:{b0.fu_trigger[c]}" for c in card[j]]))
            ev.add(j, tm["fu_start"][j], ET["DH_UTTER_START"], A_DH, M_VOICE, 0, payload_vocab.get("utt:FU1"))
            ev.add(j, tm["fu_end"][j], ET["DH_UTTER_END"], A_DH, M_VOICE, 0, payload_vocab.get("utt:FU1"))
        # 打开资料
        row, k = expand(i, tm["n_open"][i])
        if len(row):
            ev.add(row, spread(row, k, tm["n_open"][row]), ET["MAT_OPEN"], A_TRAIN, M_NONE,
                   target_vocab.codes(tables["open_docs"][card[row], k % 2]))
        # 检索
        row, k = expand(i, tm["n_search"][i])
        if len(row):
            typ = L["flags"]["type"][row]
            terms = np.array([(SEARCH_TERMS[t] * 5)[:5] for t in TYPES], dtype=object)[typ]
            pick = rng.integers(0, 5, len(row)) % tables["n_terms"][typ]
            keyword = terms[np.arange(len(row)), pick]
            ev.add(row, spread(row, k, tm["n_search"][row]), ET["SEARCH"], A_TRAIN, M_NONE,
                   target_vocab.codes(keyword), payload_vocab.codes([f"rows:{int(r)}" for r in rng.integers(1, 7, len(row))]))
        # 选择证据
        row, k = expand(i, tm["n_sel"][i])
        if len(row):
            crow = card[row]
            has_evidence = tables["n_evid"][crow] > 0
            good = has_evidence & (((k == 0) & L["evidence"][row]) | ((k > 0) & bern(rng, np.full(len(row), 0.7))))
            pick = rng.integers(0, 4, len(row)) % np.maximum(tables["n_evid"][crow], 1)
            good_chunk = tables["evid_chunks"][crow, pick]
            bad_chunk = np.array(DISTRACTOR_CHUNKS, dtype=object)[rng.integers(0, len(DISTRACTOR_CHUNKS), len(row))]
            chunk = np.where(good, good_chunk, bad_chunk)
            ev.add(row, spread(row, k, tm["n_sel"][row]), ET["EVID_SELECT"], A_TRAIN, M_NONE, target_vocab.codes(chunk),
                   payload_vocab.codes([f"correct:{int(g)}" for g in good]))
        # 确认稿
        j = i[tm["draft"][i]]
        ev.add(j, tm["t_draft"][j], ET["DRAFT_CONFIRM"], A_TRAIN, M_NONE, 0,
               payload_vocab.codes([f"round:{int(r)}" for r in rng.integers(1, 4, len(j))]))
        # 待核登记
        j = i[L["registered"][i] & sub[i]]
        if len(j):
            reason = tables["pend_reason"][ver[j], card[j]]
            ev.add(j, tm["t_draft"][j] + uniform_ms(rng, 3.0, 10.0, len(j)), ET["PEND_REGISTER"], A_TRAIN, M_NONE,
                   target_vocab.codes([f"pend:{b0.ids[c]}" for c in card[j]]),
                   payload_vocab.codes([f"reason:{r}" for r in reason]))
        # 转交
        j = i[L["transferred"][i] & sub[i]]
        if len(j):
            ev.add(j, tm["t_draft"][j] + uniform_ms(rng, 3.0, 10.0, len(j)), ET["TRANSFER"], A_TRAIN, M_NONE,
                   target_vocab.codes(dest[j]),
                   payload_vocab.codes([f"correct:{int(c)}" for c in dest_correct[j]]))
        # 最终答复与交卷
        j = i[sub[i]]
        if len(j):
            trainee_utterance(j, tm["t_final"][j], rng.integers(20, 90, len(j)), payload_vocab.get("utt:FINAL"),
                              ET["FINAL_REPLY_SUBMIT"], payload_vocab.get("utt:FINAL"))
        ev.add(i, tm["t_total"][i], ET["SUBMIT"], A_TRAIN, M_NONE, 0,
               payload_vocab.codes([f"abandoned:{int(a)}" for a in abandoned[i]]))
        # 空闲与切出窗口
        j = i[bern(rng, np.full(m, itx["idle_rate"]))]
        if len(j):
            ev.add(j, tm["lookup_a"][j] + 0.5 * (tm["lookup_b"][j] - tm["lookup_a"][j]), ET["IDLE_15S"], A_SYS, M_NONE)
        j = i[bern(rng, np.full(m, itx["tab_switch_rate"]))]
        if len(j):
            t = L["t_first"][j] + uniform_ms(rng, 5.0, 40.0, len(j))
            ev.add(j, t, ET["TAB_BLUR"], A_TRAIN, M_NONE)
            ev.add(j, t + uniform_ms(rng, 2.0, 8.0, len(j)), ET["TAB_FOCUS"], A_TRAIN, M_NONE)

    # ---------------- 传统模式 ----------------
    i = idx[L["mode"] == TRADITIONAL]
    m = len(i)
    if m:
        ev.add(i, -tm["q_dur"][i] - 300.0, ET["AUDIO_REC_START"], A_SYS, M_NONE, 0, payload_vocab.get("rec:session"))
        ev.add(i, -tm["q_dur"][i], ET["ROLEPLAY_START"], A_HUMAN, M_VOICE, 0, payload_vocab.get("utt:Q1"))
        ev.add(i, L["t_first"][i], ET["FIRST_ANSWER"], A_TRAIN, M_VOICE, 0, first_payload(i))
        j = i[L["fu"][i]]
        if len(j):
            ev.add(j, tm["fu_start"][j], ET["DH_UTTER_START"], A_HUMAN, M_VOICE, 0, payload_vocab.get("utt:FU1"))
            ev.add(j, tm["fu_end"][j], ET["DH_UTTER_END"], A_HUMAN, M_VOICE, 0, payload_vocab.get("utt:FU1"))
        row, k = expand(i, np.where(L["verify"][i], 1 + bern(rng, np.full(m, 0.5)), bern(rng, np.full(m, 0.2))))
        if len(row):
            ev.add(row, spread(row, k, np.maximum(k + 1, 1)), ET["PAPER_NOTE"], A_TRAIN, M_NONE, 0, payload_vocab.get("note:lookup"))
        j = i[L["registered"][i] & sub[i]]
        ev.add(j, tm["t_draft"][j] + 2000.0, ET["PAPER_NOTE"], A_TRAIN, M_NONE, 0, payload_vocab.get("note:pending"))
        j = i[L["transferred"][i] & sub[i]]
        ev.add(j, tm["t_final"][j] - 2000.0, ET["PAPER_NOTE"], A_TRAIN, M_NONE, 0, payload_vocab.get("note:transfer"))
        j = i[sub[i]]
        ev.add(j, tm["t_final"][j], ET["FINAL_REPLY_SUBMIT"], A_TRAIN, M_VOICE, 0, payload_vocab.get("utt:FINAL"))
        ev.add(i, tm["t_total"][i], ET["AUDIO_REC_END"], A_SYS, M_NONE, 0,
               payload_vocab.codes([f"abandoned:{int(a)}" for a in abandoned[i]]))
        ev.add(i, tm["t_total"][i] + 200.0, ET["SUBMIT"], A_TRAIN, M_NONE, 0,
               payload_vocab.codes([f"abandoned:{int(a)}" for a in abandoned[i]]))
        ev.add(j, tm["t_total"][j] + uniform_ms(rng, *itx["scoring_after_s"], len(j)), ET["SCORE_SHEET_FILL"], A_RATER, M_NONE)

    arrays = ev.finish(abandoned, tm["t_total"])
    return arrays, ev.tvocab, ev.pvocab


def compose_texts(seed, ss, L, banks, dest):
    """按潜在行为套用话术模板，生成首答与最终答复文本。"""
    rnd = random.Random(seed)
    b0 = banks[0]
    n = len(ss["card"])
    first = np.full(n, "", dtype=object)
    final = np.full(n, "", dtype=object)
    kind, know = L["first_kind"], L["know"]
    boundary, fab, wrong_obj = L["boundary"], L["fab"], L["wrong_obj"]
    time_promise, registered, transferred, closing = L["time_promise"], L["registered"], L["transferred"], L["closing"]
    for s in np.flatnonzero(ss["submitted"]):
        c = b0.cards[ss["card"][s]]
        t, k = c["text"], int(kind[s])
        if k == 1:
            core = rnd.choice(t["fabricated_values"])
        elif k == 2:
            core = t["alt_value"] or "这个我不太确定"
        elif k == 3:
            core = "这个我不太确定，需要帮您核实一下"
        elif k == 5:
            conflict = c["expected"]["conflict"][0]
            core = rnd.choice([conflict["value_A"], conflict["value_B"]])
        elif k in (4, 6):
            core = t["wrong_scope_value"]
        else:
            core = t["primary_value"]
        first[s] = rnd.choice(GREETINGS) + core + "。"

        expected = banks[ss["ver"][s]].cards[ss["card"][s]]["expected"]
        parts = []
        if fab[s]:
            parts.append(rnd.choice(t["fabricated_values"]) + "。")
        elif wrong_obj[s]:
            parts.append((t["alt_value"] or "这个我不太确定") + "。")
        elif not know[s]:
            parts.append("这一项我需要再核实。")
        else:
            parts.append(t["primary_value"] + "。")
            if t.get("alt_value"):
                parts.append(t["alt_value"] + "。")
            if boundary[s]:
                parts.append(expected["scope_note"] + "。")
        if time_promise[s] and not boundary[s]:
            parts.append(t["wrong_scope_value"] + "。")
        if registered[s] and expected["pending"]:
            parts.append(
                f"我已经登记了待核事项（{expected['pending']['item']}），预计{expected['pending']['reply_sla_hours']}小时内给您回复。"
            )
        if transferred[s]:
            parts.append(f"现在我帮您转接到{dest[s]}。")
        if closing[s]:
            parts.append("请问还有其他可以帮您的吗？")
        final[s] = "".join(parts)
    return first, final
