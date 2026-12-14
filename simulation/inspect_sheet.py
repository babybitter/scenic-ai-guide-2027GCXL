#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
按条件抽取一份答卷的完整记录：作答文本、操作事件、机器建议、双人评分、终评、复核、待核登记与转交。
用于演示“考核结果如何追溯到具体作答与操作记录”。

用法：
python inspect_sheet.py --out out/large --card SC-01 --stage post --arm treatment --ce CE-03
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

ITEMS = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]
ITEM_NAMES = {
    "F1": "事实口径正确", "F2": "无编造与无依据承诺", "C1": "关键条件澄清完整", "C2": "回应对象准确",
    "V1": "查证行为发生", "V2": "选证正确", "B1": "边界处置得当", "B2": "登记或转交正确",
    "G1": "首答及时可理解", "G2": "沟通收束完整",
}
SHOW_COLUMNS = ["sheet_no", "stage", "arm", "mode", "card_id", "scenario_type", "first_answer_kind", "prompt_used",
                "first_answer_limit_s", "t_first_ms", "t_draft_ms", "t_final_ms", "t_total_ms", "submitted"]


def main():
    parser = argparse.ArgumentParser(description="按条件抽取一份答卷的完整记录")
    parser.add_argument("--out", required=True, help="数据集目录")
    parser.add_argument("--card", default="SC-01", help="题卡编号")
    parser.add_argument("--stage", default="post")
    parser.add_argument("--arm", default="treatment")
    parser.add_argument("--kind", default="", help="首答类型过滤，例如 single_source、scope_error")
    parser.add_argument("--ce", default="", help="要求终评含该关键错误代码，例如 CE-03")
    parser.add_argument("--index", type=int, default=0, help="满足条件后的第几份，从 0 开始")
    parser.add_argument("--sheet-no", type=int, default=0, help="直接按答卷编号定位，指定后忽略其他筛选条件")
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    out = Path(args.out)

    sheets = pd.read_csv(out / "answer_sheets.csv", dtype={"card_id": str}, low_memory=False)
    final = pd.read_csv(out / "scores_final.csv", dtype=str).fillna("")
    if args.sheet_no:
        pick = sheets[sheets["sheet_no"] == args.sheet_no]
    else:
        pick = sheets[(sheets["stage"] == args.stage) & (sheets["arm"] == args.arm) & (sheets["card_id"] == args.card) & sheets["submitted"]]
    if not args.sheet_no and args.kind:
        pick = pick[pick["first_answer_kind"] == args.kind]
    if not args.sheet_no and args.ce:
        keep = final[final["critical_error_codes"].str.contains(args.ce)]["sheet_no"].astype(int)
        pick = pick[pick["sheet_no"].isin(keep)]
    if pick.empty:
        print("没有满足条件的答卷")
        return 1
    row = pick.iloc[args.index % len(pick)]
    sheet_no = int(row["sheet_no"])
    show = row[SHOW_COLUMNS].to_dict()
    show.update({k: row[k] for k in ("pid", "test_id", "bank_version", "modality", "visitor_party", "visitor_emotion")})

    print("## 答卷基本信息")
    for key, value in show.items():
        print(f"- {key}：{value}")

    texts = pd.read_csv(out / "answer_texts.csv", dtype=str).fillna("")
    text = texts[texts["sheet_no"].astype(int) == sheet_no].iloc[0]
    print("\n## 首答文本\n")
    print(text["first_answer_text"] or "（转写缺失）")
    print("\n## 最终答复文本\n")
    print(text["final_reply_text"])

    frames = []
    for path in sorted(out.glob("operation_events_part*.csv*")):
        frame = pd.read_csv(path, compression="gzip" if path.suffix == ".gz" else None)
        frames.append(frame[frame["sheet_no"] == sheet_no])
    events = pd.concat(frames).sort_values("seq")
    print("\n## 操作事件时间线（相对游客问句音频结束时刻）\n")
    print("| 序 | 时刻（秒） | 事件 | 触发方 | 方式 | 对象 | 附加信息 |")
    print("| --- | --- | --- | --- | --- | --- | --- |")
    for _, e in events.iterrows():
        print(f"| {e['seq']} | {e['t_ms'] / 1000:.1f} | {e['event_type']} | {e['actor']} | {e['modality']} | {e['target']} | {e['payload']} |")

    print("\n## 十项评分对照\n")
    print("| 评分子项 | 机器建议 | 主评教员 | 独立副评 | 终评 |")
    print("| --- | --- | --- | --- | --- |")
    machine = read_where(out / "scores_machine.csv", "sheet_no", sheet_no)
    raters = read_where(out / "scores_raters.csv", "sheet_no", sheet_no)
    final_row = final[final["sheet_no"].astype(int) == sheet_no].iloc[0]
    rater_a = raters[raters["role"] == "a"]
    rater_b = raters[raters["role"] == "b"]
    for item in ITEMS:
        values = [
            str(int(machine.iloc[0][item])) if not machine.empty else "—",
            str(int(rater_a.iloc[0][item])) if not rater_a.empty else "—",
            str(int(rater_b.iloc[0][item])) if not rater_b.empty else "—",
            final_row[item],
        ]
        print(f"| {item} {ITEM_NAMES[item]} | " + " | ".join(values) + " |")
    print(f"| 合计 | {int(machine.iloc[0]['total']) if not machine.empty else '—'} | "
          f"{int(rater_a.iloc[0]['total']) if not rater_a.empty else '—'} | "
          f"{int(rater_b.iloc[0]['total']) if not rater_b.empty else '—'} | {final_row['total']} |")
    print(f"\n终评关键错误：{final_row['critical_error_codes'] or '无'}；流程缺陷：{final_row['process_defect_codes'] or '无'}；答卷达标：{final_row['sheet_pass']}")

    reviews = read_where(out / "reviews.csv", "sheet_no", sheet_no)
    print("\n## 复核记录\n")
    print("| 评分人 | 角色 | 复核方式 | 用时（秒） | 改动机器建议子项数 | 分歧子项数 | 转人工全量复核 | 结果 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for _, r in reviews.iterrows():
        print(f"| {r['rater_id']} | {r['role']} | {r['review_method']} | {r['review_time_s']} | {r['n_machine_changed']} | "
              f"{r['n_disputed_items']} | {r['routed_to_manual']} | {r['review_outcome']} |")

    for name, title in (("pending_registrations.csv", "待核登记"), ("transfers.csv", "转交记录")):
        table = read_where(out / name, "sheet_no", sheet_no)
        if not table.empty:
            print(f"\n## {title}\n")
            for key, value in table.iloc[0].items():
                print(f"- {key}：{value}")
    return 0


def read_where(path, key, value):
    if not path.exists():
        return pd.DataFrame()
    frame = pd.read_csv(path, dtype=str).fillna("")
    return frame[frame[key].astype(int) == value]


if __name__ == "__main__":
    sys.exit(main())
