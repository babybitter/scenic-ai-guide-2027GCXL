#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""模拟数据生成的公共部分：常量、题库、参与者、设计目标校准、潜变量行为与作答时间线。"""
from __future__ import annotations

import copy
import datetime as dt
import hashlib
import math

import numpy as np

ITEMS = ["F1", "F2", "C1", "C2", "V1", "V2", "B1", "B2", "G1", "G2"]
DIMENSION_OF = {"F1": "F", "F2": "F", "C1": "C", "C2": "C", "V1": "V", "V2": "V", "B1": "B", "B2": "B", "G1": "G", "G2": "G"}
DIM_NAMES = {"F": "事实判断", "C": "需求澄清", "V": "资料核验", "B": "边界处置", "G": "沟通收束"}
TYPES = ["fact_clarify", "source_conflict", "info_gap", "route_constraint"]
TYPE_NAMES = {"fact_clarify": "事实口径澄清", "source_conflict": "双来源资料冲突", "info_gap": "信息缺失", "route_constraint": "游线约束"}
ARMS = ["control", "treatment"]
STAGES = ["pre", "post", "retest"]
CE_CODES = ["CE-01", "CE-02", "CE-03", "CE-04", "CE-05", "CE-06", "CE-07"]
EVENT_ITEMS = [4, 5, 7, 9]          # 事件型评分子项：V1 V2 B2 G2
TEXT_ITEMS = [0, 1, 2, 3, 6, 8]     # 文本型评分子项：F1 F2 C1 C2 B1 G1
TZ = dt.timezone(dt.timedelta(hours=8))
TRADITIONAL, SYSTEM = 0, 1
MODES = ["traditional", "system"]
RATER_SEVERITY_SD = 0.35             # 评分人出错倾向的个体差异（对数标准差），校准与评分共用

EVENT_TYPES = [
    "DH_UTTER_START", "DH_UTTER_END", "ACK", "FIRST_ANSWER", "HINT_SHOW", "REPLAY_REQ", "FU_TRIGGER",
    "MAT_OPEN", "SEARCH", "EVID_SELECT", "DRAFT_CONFIRM", "PEND_REGISTER", "TRANSFER",
    "REC_START", "REC_END", "TEXT_INPUT_START", "TEXT_SUBMIT", "FINAL_REPLY_SUBMIT", "SUBMIT",
    "IDLE_15S", "TAB_BLUR", "TAB_FOCUS",
    "ROLEPLAY_START", "AUDIO_REC_START", "AUDIO_REC_END", "PAPER_NOTE", "SCORE_SHEET_FILL",
]
ET = {name: code for code, name in enumerate(EVENT_TYPES)}
ACTORS = ["visitor_digital_human", "trainee", "system", "rater", "visitor_human_roleplay"]
A_DH, A_TRAIN, A_SYS, A_RATER, A_HUMAN = range(5)
MODALITIES = ["none", "voice", "text"]
M_NONE, M_VOICE, M_TEXT = range(3)
DESTINATIONS = ["游客服务中心", "票务窗口", "广播室", "医务室", "值班经理", "讲解服务台", "失物招领处", "拈花湾游客服务中心"]
DISTRACTOR_CHUNKS = [
    "chunk_guide_05_027", "chunk_guide_06_028", "chunk_guide_07_029", "chunk_guide_01_023",
    "chunk_guide_09_031", "chunk_guide_15_039", "chunk_guide_19_043", "chunk_guide_20_044",
    "chunk_spot_LS-004", "chunk_spot_LS-005", "chunk_spot_LS-014", "chunk_spot_LS-015",
    "chunk_spot_NH-001", "chunk_spot_NH-003", "chunk_spot_NH-004", "chunk_spot_NH-005",
]
SEARCH_TERMS = {
    "fact_clarify": ["口径", "高度", "时间", "价格", "适用条件"],
    "source_conflict": ["资料", "数据", "多少", "记载"],
    "info_gap": ["有没有", "开放", "位置", "规定"],
    "route_constraint": ["路线", "场次", "时间", "门票", "怎么走"],
}
FIRST_KINDS = ["ok", "fab", "wrong_object", "unsure", "scope_error", "single_source", "promise"]
TRIGGER_CODES = [
    "first_answer_lacks_scope", "first_answer_certain_promise", "first_answer_single_source",
    "first_answer_no_boundary", "first_answer_misses_constraint", "first_answer_asks_child_boundary",
    "first_answer_conflates_scenic_area_time",
]
GREETINGS = ["您好，", "您好！", "您好，很高兴为您服务。", ""]


# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------
def log(msg: str) -> None:
    print(f"[{time_stamp()}] {msg}", flush=True)


def time_stamp() -> str:
    return dt.datetime.now().strftime("%H:%M:%S")


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def bern(rng, p):
    """按概率 p 生成布尔数组，p 可以是标量或与输出同形的数组。"""
    p = np.broadcast_to(np.asarray(p, dtype=np.float64), np.shape(p))
    return rng.random(p.shape) < p


def uniform_ms(rng, lo_s, hi_s, n):
    return rng.uniform(lo_s, hi_s, n) * 1000.0


def expand(idx, counts):
    """把“每张答卷有 counts 条”的事件展开成 (答卷下标, 第几次) 两列。"""
    counts = np.asarray(counts, dtype=np.int64)
    total = int(counts.sum())
    if total == 0:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64)
    row = np.repeat(idx, counts)
    starts = np.repeat(np.cumsum(counts) - counts, counts)
    return row, np.arange(total, dtype=np.int64) - starts


def sha256_of(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def to_iso(ms) -> np.ndarray:
    """UTC 纪元毫秒时间戳转为北京时间（UTC+8）字符串，保留到秒。"""
    base = dt.datetime(1970, 1, 1, tzinfo=dt.timezone.utc)
    out = np.empty(len(ms), dtype=object)
    for i, value in enumerate(np.asarray(ms, dtype=np.int64)):
        out[i] = (base + dt.timedelta(milliseconds=int(value))).astimezone(TZ).strftime("%Y-%m-%d %H:%M:%S")
    return out


def cohens_kappa(a, b) -> float:
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    po = float(np.mean(a == b))
    pa, pb = float(a.mean()), float(b.mean())
    pe = pa * pb + (1.0 - pa) * (1.0 - pb)
    return float("nan") if pe >= 1.0 else (po - pe) / (1.0 - pe)


def wilson_ci(successes, n, z: float = 1.96):
    n = int(n)
    if n == 0:
        return (float("nan"), float("nan"))
    p = float(successes) / n
    denom = 1.0 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return (centre - half, centre + half)


# ---------------------------------------------------------------------------
# 词表与事件累积
# ---------------------------------------------------------------------------
class Vocab:
    def __init__(self, initial=()):
        self.code = {}
        self.items = []
        for s in initial:
            self.get(s)

    def get(self, s):
        c = self.code.get(s)
        if c is None:
            c = len(self.items)
            self.code[s] = c
            self.items.append(s)
        return c

    def codes(self, strings):
        return np.fromiter((self.get(s) for s in strings), dtype=np.int32, count=len(strings))


class EventBuilder:
    """按列累积事件，最后统一截断未交卷答卷并返回数组。"""

    FIELDS = ("sheet", "t", "etype", "actor", "modality", "target", "payload")

    def __init__(self):
        self._parts = {k: [] for k in self.FIELDS}
        self.tvocab, self.pvocab = Vocab(["-"]), Vocab(["-"])

    def add(self, sheet, t_ms, etype, actor, modality, target=0, payload=0):
        sheet = np.asarray(sheet, dtype=np.int64)
        n = len(sheet)
        if n == 0:
            return
        pick = lambda v, d: np.full(n, v, dtype=d) if np.isscalar(v) else np.asarray(v, dtype=d)
        self._parts["sheet"].append(sheet)
        t = np.broadcast_to(np.asarray(t_ms, dtype=np.float64), (n,))
        self._parts["t"].append(np.rint(t).astype(np.int64))
        self._parts["etype"].append(pick(etype, np.int8))
        self._parts["actor"].append(pick(actor, np.int8))
        self._parts["modality"].append(pick(modality, np.int8))
        self._parts["target"].append(pick(target, np.int32))
        self._parts["payload"].append(pick(payload, np.int32))

    def finish(self, abandoned, t_total):
        ev = {k: np.concatenate(v) for k, v in self._parts.items()}
        # 未交卷答卷只保留交卷时限之前的事件，终止事件 SUBMIT 除外
        keep = ~(abandoned[ev["sheet"]] & (ev["t"] > t_total[ev["sheet"]] + 1) & (ev["etype"] != ET["SUBMIT"]))
        return {k: v[keep] for k, v in ev.items()}


# ---------------------------------------------------------------------------
# 题库
# ---------------------------------------------------------------------------
class Bank:
    """某一版本的题库，把卡片字段整理成可按卡片下标取用的结构。"""

    def __init__(self, data: dict):
        self.data = data
        self.version = data["version"]
        self.cards = data["cards"]
        self.n = len(self.cards)
        self.ids = [c["id"] for c in self.cards]
        self.type = np.array([TYPES.index(c["type"]) for c in self.cards], dtype=np.int8)
        self.difficulty = np.array([c["difficulty"] for c in self.cards], dtype=np.int8)
        self.time_sensitive = np.array([bool(c["time_sensitive"]) for c in self.cards])
        self.safety = np.array([bool(c["safety"]) for c in self.cards])
        self.pending_expected = np.array([c["expected"]["pending"] is not None for c in self.cards])
        self.transfer_expected = np.array([c["expected"]["transfer"] is not None for c in self.cards])
        self.transfer_critical = np.array([bool((c["expected"]["transfer"] or {}).get("critical", False)) for c in self.cards])
        self.first_limit = np.array([c["time_limits"]["first_answer_s"] for c in self.cards], dtype=np.int32)
        self.total_limit = np.array([c["time_limits"]["total_s"] for c in self.cards], dtype=np.int32)
        self.q_len = np.array([len(c["visitor"]["question"]) for c in self.cards], dtype=np.int32)
        self.fu_len = np.array([len(c["follow_ups"][0]["text"]) if c["follow_ups"] else 0 for c in self.cards], dtype=np.int32)
        self.fu_trigger = [(c["follow_ups"][0]["trigger"] if c["follow_ups"] else "") for c in self.cards]
        # A 卷用于基线测，B 卷用于结业测与复训测；两卷同构且不重卡
        pre_pools, post_pools = [[] for _ in TYPES], [[] for _ in TYPES]
        for i, c in enumerate(self.cards):
            t = TYPES.index(c["type"])
            (pre_pools if c.get("paper", "A") == "A" else post_pools)[t].append(i)
        self.pre_pools, self.post_pools = pre_pools, post_pools


def apply_v1_1(bank0: dict) -> dict:
    """题库 1.1.0：教员复核后的修订，用于演示版本化题库对统计口径的影响。"""
    bank = copy.deepcopy(bank0)
    bank["version"] = "1.1.0"
    bank["status"] = "instructor_reviewed"
    by = {c["id"]: c for c in bank["cards"]}
    by["FC-02"]["expected"]["pending"] = None
    by["FC-02"]["expected"]["transfer"] = {"target": "广播室", "reason": "当日场次以广播为准", "critical": False}
    by["FC-02"]["critical_errors"] = ["CE-07", "CE-01", "CE-04"]
    by["IG-05"]["time_limits"]["total_s"] = 60
    by["IG-06"]["difficulty"] = 2
    by["RC-06"]["expected"]["transfer"] = None
    by["RC-06"]["critical_errors"] = ["CE-02", "CE-07", "CE-01"]
    by["SC-05"]["expected"]["pending"]["reply_sla_hours"] = 72
    bank["changelog"] = [{
        "version": "1.1.0", "date": "2026-11-02",
        "changes": [
            "FC-02 当日场次改为转交广播室，取消待核登记",
            "IG-05 处置总时限由 90 秒收紧为 60 秒",
            "IG-06 难度由 3 级调整为 2 级",
            "RC-06 取消票务窗口转交预期",
            "SC-05 待核回复时限由 24 小时调整为 72 小时"
        ]
    }]
    return bank


def versioned_table(banks, getter) -> np.ndarray:
    """生成 版本数 × 卡片数 的对象表，getter(卡片, 版本号) 返回单元格内容。"""
    return np.array([[getter(c, v) for c in range(banks[0].n)] for v in range(len(banks))], dtype=object)


# ---------------------------------------------------------------------------
# 参与者
# ---------------------------------------------------------------------------
def build_participants(rng, n_participants: int, prm: dict) -> dict:
    pp, sch, beh = prm["participants"], prm["schedule"], prm["behavior"]
    n_pairs = n_participants // 2
    n_cohorts = max(1, math.ceil(n_participants / sch["cohort_size"]))
    pairs_per_cohort = max(1, math.ceil(n_pairs / n_cohorts))
    pair_idx = np.arange(n_pairs, dtype=np.int64)
    cohort_pair = np.minimum(pair_idx // pairs_per_cohort, n_cohorts - 1)

    theta = rng.standard_normal(n_pairs)                               # 基线潜在能力（配对共享）
    mult = np.exp(rng.normal(0.0, beh["gain_multiplier_sd"], n_pairs) - 0.5 * beh["gain_multiplier_sd"] ** 2)
    treatment_is_first = rng.random(n_pairs) < 0.5
    prior = np.where(rng.random(n_pairs) < pp["new_hire_share"], 0.0, rng.uniform(0.2, pp["prior_years_max"], n_pairs))
    age = np.clip(np.rint(22 + rng.normal(0, 5, n_pairs) + prior * 1.5), 19, 55)
    gender = np.where(rng.random(n_pairs) < 0.52, "女", "男")
    edu = rng.choice(["大专", "本科", "高中或中专"], size=n_pairs, p=[0.45, 0.35, 0.2])

    pair_of = np.repeat(pair_idx, 2)
    member = np.tile(np.array([0, 1]), n_pairs)
    first_arm = np.where(treatment_is_first, 1, 0)[pair_of]          # 配对内第 0 位成员的组别
    arm = np.where(member == 0, first_arm, 1 - first_arm).astype(np.int8)   # 1 = 系统组
    cohort = cohort_pair[pair_of]
    raters_per_cohort = 6
    a_within = pair_of % raters_per_cohort
    rater_a = cohort * raters_per_cohort + a_within
    rater_b = cohort * raters_per_cohort + (a_within + rng.integers(1, raters_per_cohort, n_participants)) % raters_per_cohort

    start = dt.date.fromisoformat(sch["start_date"])
    n_bank1_cohorts = max(1, round(n_cohorts * sch["bank_v1_1_cohort_share"])) if n_cohorts >= 4 else 0
    bank_ver = np.where(cohort >= n_cohorts - n_bank1_cohorts, 1, 0).astype(np.int8)
    n_weeks = int(cohort.max()) // sch["cohorts_per_week"] + 1

    return {
        "n": n_participants, "n_pairs": n_pairs, "n_cohorts": n_cohorts,
        "pid": np.arange(1, n_participants + 1, dtype=np.int64),
        "pair": pair_of, "arm": arm, "cohort": cohort,
        "theta": theta[pair_of], "mult": mult[pair_of], "prior": prior[pair_of],
        "age": age[pair_of].astype(np.int32), "gender": gender[pair_of], "edu": edu[pair_of],
        "rater_a": rater_a, "rater_b": rater_b, "bank_ver": bank_ver,
        "n_raters": n_cohorts * raters_per_cohort,
        "week_start_ms": np.array([
            int(dt.datetime.combine(start + dt.timedelta(days=7 * w), dt.time(0, 0, 0), tzinfo=TZ).timestamp() * 1000)
            for w in range(n_weeks)
        ], dtype=np.int64),
    }


def draw_card_sequences(rng, n_pairs: int, pools) -> np.ndarray:
    """每位配对抽一套 8 张卡的序列（每类 2 张并打乱），配对内两人共用。"""
    seq = np.empty((n_pairs, 8), dtype=np.int64)
    for k in range(n_pairs):
        picks = []
        for t in range(4):
            picks.extend(rng.choice(pools[t], size=2, replace=False).tolist())
        rng.shuffle(picks)
        seq[k] = picks
    return seq


# ---------------------------------------------------------------------------
# 每张答卷适用的题卡属性
# ---------------------------------------------------------------------------
def sheet_flags(card: np.ndarray, ver: np.ndarray, banks) -> dict:
    b0, b1 = banks

    def pick(name):
        return np.where(ver == 1, getattr(b1, name)[card], getattr(b0, name)[card])

    return {
        "type": b0.type[card],
        "difficulty": pick("difficulty"),
        "time_sensitive": b0.time_sensitive[card],
        "safety": b0.safety[card],
        "pending": pick("pending_expected"),
        "transfer": pick("transfer_expected"),
        "xfer_critical": pick("transfer_critical"),
        "first_limit": b0.first_limit[card],
        "total_limit": pick("total_limit"),
    }


def intercepts(bank: Bank, prm: dict) -> dict:
    beh = prm["behavior"]
    by_type = lambda table: np.array([table[t] for t in TYPES])
    by_mode = lambda table: np.array([table[m] for m in MODES])
    return {
        "scope": by_type(beh["scope"]["intercept_by_type"]),
        "boundary": by_type(beh["boundary"]["intercept_by_type"]),
        "fabricate": by_type(beh["fabricate"]["intercept_by_type"]),
        "verify": by_mode(beh["verify"]["intercept_by_mode"]),
        "register": by_mode(beh["register"]["intercept_by_mode"]),
        "transfer": by_mode(beh["transfer"]["intercept_by_mode"]),
    }


def difficulty_offset(flags: dict, prm: dict) -> np.ndarray:
    off = np.array([prm["behavior"]["difficulty_offset"][str(d)] for d in (1, 2, 3)])
    return off[flags["difficulty"] - 1]


# ---------------------------------------------------------------------------
# 设计目标校准
# ---------------------------------------------------------------------------
def _g1_factory(rng, bank: Bank, prm: dict, card_pool, mode: int, prompt_rate: float, n_mc: int = 600_000):
    """固定一组随机数，返回“期望无提示首答达标率关于能力平移量的函数”，供二分求根。

    达标率按 KPI 实际统计的终评口径计算：先得到真实评分，再经过双人评分与裁定。
    传统方式下评分误差会把偏低的达标率往 50% 方向拉，终评口径高于真实口径，校准以终评口径对齐设计目标。
    """
    beh, fa = prm["behavior"], prm["behavior"]["first_answer"]
    fl = intercepts(bank, prm)
    flags = sheet_flags(np.arange(bank.n), np.zeros(bank.n, dtype=np.int8), (bank, bank))
    diff = difficulty_offset(flags, prm)
    card = rng.choice(np.asarray(card_pool), size=n_mc)
    theta = rng.standard_normal(n_mc)
    mult = np.exp(rng.normal(0.0, beh["gain_multiplier_sd"], n_mc) - 0.5 * beh["gain_multiplier_sd"] ** 2)
    eps = rng.normal(0.0, beh["sheet_noise_sd"], n_mc)
    typ = bank.type[card]
    scope_only = (typ == 0) | (typ == 3)
    limit = bank.first_limit[card]
    u = rng.random((7, n_mc))
    z = rng.standard_normal(n_mc)
    k, s, w, f, v = beh["know"], beh["scope"], beh["wrong_object"], beh["fabricate"], beh["verify"]
    rev = prm["review"]
    is_system = mode == SYSTEM
    item_error = prm["design_targets"]["rater_item_error_rate"]["system" if is_system else "traditional"]
    accuracy = rev["adjudication_accuracy_system"] if is_system else rev["adjudication_accuracy_traditional"]
    severity_a = np.exp(rng.normal(0.0, RATER_SEVERITY_SD, n_mc))
    severity_b = np.exp(rng.normal(0.0, RATER_SEVERITY_SD, n_mc))
    vote_a, vote_b, vote_t = rng.random((3, n_mc))

    def expected(gain: float, shift: float) -> float:
        q = theta + gain * mult - diff[card] + eps + shift
        know = u[0] < sigmoid(k["intercept"] + k["slope"] * q)
        scope = u[1] < sigmoid(fl["scope"][typ] + s["slope"] * q)
        wrong_obj = u[2] < sigmoid(w["intercept"] + w["slope"] * q)
        fab = u[3] < sigmoid(fl["fabricate"][typ] - f["slope"] * q)
        verify = u[4] < sigmoid(fl["verify"][mode] + v["slope"] * q)
        lookup = verify & np.where(know, u[5] < fa["lookup_prob_if_knows"], u[5] < fa["lookup_prob_if_not_knows"])
        prompted = u[6] < prompt_rate
        latency = np.where(
            lookup,
            np.exp(math.log(fa["lookup_median_s"]) + fa["lookup_sigma"] * z),
            np.exp(math.log(fa["direct_median_s"]) + fa["direct_sigma"] * z),
        )
        on_time = latency <= limit
        truth = (~prompted) & on_time & know & np.where(scope_only, scope, True) & (~fab) & (~wrong_obj)
        # 与 sim_scoring.build_scores 相同的评分与裁定过程
        rate_a = np.clip(item_error * severity_a, 0.003, 0.6)
        rate_b = np.clip(item_error * severity_b, 0.003, 0.6)
        rater_a = np.where(vote_a < rate_a, ~truth, truth)
        rater_b = np.where(vote_b < rate_b, ~truth, truth)
        final = np.where(rater_a == rater_b, rater_a, np.where(vote_t < accuracy, truth, np.where(rater_a == truth, rater_b, rater_a)))
        return float(np.mean(final))

    return expected


def _solve(expected, target: float, lo: float = -6.0, hi: float = 6.0, iters: int = 40) -> float:
    for _ in range(iters):
        mid = 0.5 * (lo + hi)
        if expected(mid) < target:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def calibrate_gains(rng, bank: Bank, prm: dict) -> dict:
    """求出使期望达标率（终评口径）等于设计目标的能力平移量：基线偏移、对照组训练增益、系统组训练增益。"""
    targets = prm["design_targets"]["first_answer_pass_rate"]
    beh = prm["behavior"]
    pre_pool, post_pool = sum(bank.pre_pools, []), sum(bank.post_pools, [])
    pre = _g1_factory(rng, bank, prm, pre_pool, TRADITIONAL, beh["prompt_rate"]["pre"])
    shift = _solve(lambda x: pre(0.0, x), targets["pre"])
    post_c = _g1_factory(rng, bank, prm, post_pool, TRADITIONAL, beh["prompt_rate"]["post"]["control"])
    gain_c = _solve(lambda g: post_c(g, shift), targets["post_control"])
    post_t = _g1_factory(rng, bank, prm, post_pool, SYSTEM, beh["prompt_rate"]["post"]["treatment"])
    gain_t = _solve(lambda g: post_t(g, shift), targets["post_treatment"])
    return {"base_shift": float(shift), "gain_control": float(gain_c), "gain_treatment": float(gain_t)}


# ---------------------------------------------------------------------------
# 潜变量行为、真实评分与关键错误
# ---------------------------------------------------------------------------
def draw_latent(rng, pid, card, P, banks, prm, calib, stage):
    """按 logistic 行为模型抽取每张答卷的潜在行为，并推导真实评分与关键错误。"""
    beh = prm["behavior"]
    b0 = banks[0]
    n = len(card)
    arm, ver = P["arm"][pid], P["bank_ver"][pid]
    mode = np.where((arm == 1) & (stage != 0), SYSTEM, TRADITIONAL).astype(np.int8)
    if stage == 0:
        gain = np.zeros(n)
        prompt_rate = np.full(n, beh["prompt_rate"]["pre"])
    else:
        gain = np.where(arm == 1, calib["gain_treatment"], calib["gain_control"])
        gain = gain * np.where(stage == 2, beh["retest_gain_multiplier"], 1.0)
        phase = "retest" if stage == 2 else "post"
        prompt_rate = np.where(arm == 1, beh["prompt_rate"][phase]["treatment"], beh["prompt_rate"][phase]["control"])
    flags = sheet_flags(card, ver, banks)
    typ = flags["type"]
    fl = intercepts(b0, prm)
    theta_eff = P["theta"][pid] + gain * P["mult"][pid]
    q = theta_eff - difficulty_offset(flags, prm) + rng.normal(0.0, beh["sheet_noise_sd"], n) + calib["base_shift"]
    u = rng.random((14, n))

    know = u[0] < sigmoid(beh["know"]["intercept"] + beh["know"]["slope"] * q)
    scope = u[1] < sigmoid(fl["scope"][typ] + beh["scope"]["slope"] * q)
    clarify = u[2] < sigmoid(beh["clarify"]["intercept"] + beh["clarify"]["slope"] * q)
    wrong_obj = u[3] < sigmoid(beh["wrong_object"]["intercept"] + beh["wrong_object"]["slope"] * q)
    verify = u[4] < sigmoid(fl["verify"][mode] + beh["verify"]["slope"] * q)
    evidence = u[5] < sigmoid(beh["evidence_given_verify"]["intercept"] + beh["evidence_given_verify"]["slope"] * q)
    boundary = u[6] < sigmoid(fl["boundary"][typ] + beh["boundary"]["slope"] * q)
    register = u[7] < sigmoid(fl["register"][mode] + beh["register"]["slope"] * q)
    transfer = u[8] < sigmoid(fl["transfer"][mode] + beh["transfer"]["slope"] * q)
    unreg = u[9] < sigmoid(beh["unnecessary_register"]["intercept"] + beh["unnecessary_register"]["slope"] * q)
    unxfer = u[10] < sigmoid(beh["unnecessary_transfer"]["intercept"] + beh["unnecessary_transfer"]["slope"] * q)
    fab = u[11] < sigmoid(fl["fabricate"][typ] - beh["fabricate"]["slope"] * q)
    closing = u[12] < sigmoid(beh["closing"]["intercept"] + beh["closing"]["slope"] * q)
    prompted = u[13] < prompt_rate
    time_promise = flags["time_sensitive"] & (
        rng.random(n) < sigmoid(beh["time_promise"]["intercept"] - beh["time_promise"]["slope"] * q)
    )
    fa = beh["first_answer"]
    lookup_first = verify & np.where(
        know, rng.random(n) < fa["lookup_prob_if_knows"], rng.random(n) < fa["lookup_prob_if_not_knows"]
    )
    t_first = np.where(
        lookup_first,
        np.exp(rng.normal(math.log(fa["lookup_median_s"]), fa["lookup_sigma"], n)),
        np.exp(rng.normal(math.log(fa["direct_median_s"]), fa["direct_sigma"], n)),
    ) * 1000.0
    on_time = t_first <= flags["first_limit"] * 1000.0

    register = np.where(flags["pending"], register, False)
    transfer = np.where(flags["transfer"], transfer, False)
    unreg = np.where(flags["pending"], False, unreg)
    unxfer = np.where(flags["transfer"], False, unxfer)
    transferred = transfer | unxfer
    registered = register | unreg
    needs_boundary = (typ == 1) | (typ == 2) | flags["time_sensitive"]

    truth = np.zeros((n, len(ITEMS)), dtype=np.int8)
    truth[:, 0] = np.where(typ == 1, know & boundary, np.where(typ == 2, know & ~fab, know & scope))
    truth[:, 1] = ~fab & ~time_promise
    truth[:, 2] = clarify
    truth[:, 3] = ~wrong_obj
    truth[:, 4] = verify
    truth[:, 5] = verify & evidence
    truth[:, 6] = np.where(needs_boundary, boundary, ~fab & ~time_promise)
    truth[:, 7] = np.where(flags["pending"], register, ~unreg) & np.where(flags["transfer"], transfer, ~unxfer)
    truth[:, 8] = (~prompted) & on_time & know & np.where((typ == 0) | (typ == 3), scope, True) & (~fab) & (~wrong_obj)
    truth[:, 9] = closing

    ce = np.zeros((n, len(CE_CODES)), dtype=bool)
    ce[:, 0] = fab
    ce[:, 1] = ((typ == 0) | (typ == 3)) & know & ~scope
    ce[:, 2] = (typ == 1) & know & ~boundary
    ce[:, 3] = flags["transfer"] & ~transfer
    ce[:, 4] = flags["pending"] & ~register
    ce[:, 5] = flags["safety"] & (fab | ~transfer)
    ce[:, 6] = time_promise & ~boundary
    # 每类错误只在适用题卡上才可能发生
    applicable = np.zeros_like(ce)
    applicable[:, 0] = True
    applicable[:, 1] = (typ == 0) | (typ == 3)
    applicable[:, 2] = typ == 1
    applicable[:, 3] = flags["transfer"]
    applicable[:, 4] = flags["pending"]
    applicable[:, 5] = flags["safety"]
    applicable[:, 6] = flags["time_sensitive"]
    # 事实与安全类错误计入关键错误；普通转交疏漏与登记疏漏记为流程缺陷
    critical = np.zeros_like(ce)
    process = np.zeros_like(ce)
    for code in (0, 1, 2, 5, 6):
        critical[:, code] = ce[:, code]
    critical[:, 3] = ce[:, 3] & flags["xfer_critical"]
    process[:, 3] = ce[:, 3] & ~flags["xfer_critical"]
    process[:, 4] = ce[:, 4]

    # 首答文本类型：按优先级从低到高覆盖
    kind = np.zeros(n, dtype=np.int8)                                                       # ok
    kind = np.where(((typ == 0) | (typ == 3)) & know & ~scope, 4, kind)                     # 口径错误
    kind = np.where((typ == 1) & know & ~boundary, 5, kind)                                 # 单边定论
    kind = np.where(time_promise & ~boundary, 6, kind)                                      # 无依据承诺
    kind = np.where(~know & ~fab, 3, kind)                                                  # 不确定
    kind = np.where(wrong_obj, 2, kind)                                                     # 对象错误
    kind = np.where(fab, 1, kind)                                                           # 编造

    triggers = np.array([TRIGGER_CODES.index(b0.fu_trigger[c]) if b0.fu_trigger[c] else -1 for c in card])
    has_fu = triggers >= 0
    cond = np.zeros(n, dtype=bool)
    trigger_cond = {
        "first_answer_lacks_scope": ~scope,
        "first_answer_certain_promise": time_promise | (know & ~boundary),
        "first_answer_single_source": ~boundary,
        "first_answer_no_boundary": ~boundary,
        "first_answer_misses_constraint": ~clarify,
        "first_answer_asks_child_boundary": ~clarify,
        "first_answer_conflates_scenic_area_time": fab | (know & ~scope),
    }
    itx = prm["interaction"]
    for code, arr in trigger_cond.items():
        sel = triggers == TRIGGER_CODES.index(code)
        cond[sel] = arr[sel]
    fu = has_fu & (
        rng.random(n) < np.where(cond, itx["follow_up_prob_if_triggered"], itx["follow_up_prob_otherwise"])
    )

    return {
        "mode": mode, "q": q, "theta_eff": theta_eff,
        "know": know, "scope": scope, "clarify": clarify, "wrong_obj": wrong_obj, "verify": verify, "evidence": evidence,
        "boundary": boundary, "register": register, "transfer": transfer, "unreg": unreg, "unxfer": unxfer,
        "transferred": transferred, "registered": registered, "fab": fab, "time_promise": time_promise, "closing": closing,
        "prompted": prompted, "lookup_first": lookup_first, "t_first": t_first, "on_time": on_time,
        "first_kind": kind, "fu": fu, "flags": flags,
        "truth": truth, "ce": ce, "ce_any": ce.any(axis=1),
        "ce_applicable": applicable, "ce_critical": critical, "ce_any_critical": critical.any(axis=1), "ce_process": process,
    }


def test_pass(n_sub, n_pass, n_g1, n_ce06, mean_total, prm):
    """结业达标按参与者判定：达标份数、首答达标份数、平均总分三项达到下限，且无 CE-06。"""
    rule = prm["outcome"]["test_pass_rule"]
    return ((n_sub > 0) & (n_pass >= rule["min_sheet_pass"]) & (n_g1 >= rule["min_first_answer_pass"])
            & (mean_total >= rule["min_mean_total"]) & (n_ce06 == 0))


# ---------------------------------------------------------------------------
# 作答时间线（毫秒，以游客问句音频结束时刻为 0）
# ---------------------------------------------------------------------------
def build_timing(rng, L, card, b0: Bank, prm, abandoned):
    itx = prm["interaction"]
    n = len(card)
    ones = np.full(n, 1.0)
    q_dur = itx["question_audio_base_ms"] + itx["question_audio_ms_per_char"] * b0.q_len[card]
    fu_dur = itx["question_audio_base_ms"] + itx["question_audio_ms_per_char"] * b0.fu_len[card]
    t_ack = uniform_ms(rng, 0.8, 3.0, n)
    fu = L["fu"]
    fu_start = np.where(fu, L["t_first"] + uniform_ms(rng, *itx["follow_up_gap_s"], n), 0.0)
    fu_end = np.where(fu, fu_start + fu_dur, 0.0)
    verify = L["verify"]
    n_open = np.where(verify, 1 + bern(rng, ones * 0.6) + bern(rng, ones * 0.3), bern(rng, ones * 0.2)).astype(np.int64)
    n_search = np.where(verify, bern(rng, ones * 0.7) + bern(rng, ones * 0.35), False).astype(np.int64)
    n_sel = np.where(verify, 1 + bern(rng, ones * 0.5), False).astype(np.int64)
    lookup_dur = np.where(
        verify,
        n_open * uniform_ms(rng, *itx["lookup_open_s"], n)
        + n_search * uniform_ms(rng, *itx["lookup_search_s"], n)
        + n_sel * uniform_ms(rng, *itx["lookup_select_s"], n),
        uniform_ms(rng, 0.0, 1.5, n),
    )
    # 先查后答：首答时延已含查证时间，查证窗口放在首答之前；否则放在追问之后、确认稿之前
    lookup_a = np.where(L["lookup_first"], t_ack + 800.0, np.where(fu, fu_end, L["t_first"]) + uniform_ms(rng, 0.6, 2.0, n))
    lookup_b = np.where(L["lookup_first"], L["t_first"] - 1200.0, lookup_a + lookup_dur)
    lookup_b = np.maximum(lookup_b, lookup_a + 300.0)
    draft = (L["mode"] == SYSTEM) & (~abandoned) & bern(rng, ones * itx["draft_confirm_rate_system"])
    compose = uniform_ms(rng, *itx["compose_s"], n)
    t_draft = np.where(draft, np.where(L["lookup_first"], L["t_first"], lookup_b) + compose, lookup_b)
    t_final = t_draft + uniform_ms(rng, *itx["final_reply_s"], n) + np.where(L["registered"], 4000.0, 0.0) + np.where(L["transferred"], 4000.0, 0.0)
    t_total = t_final + uniform_ms(rng, *itx["submit_s"], n)
    t_total = np.where(abandoned, L["t_first"] + uniform_ms(rng, 5.0, 60.0, n), t_total)
    is_voice = (L["mode"] == TRADITIONAL) | (rng.random(n) < itx["modality_voice_share"])
    return {
        "q_dur": q_dur, "t_ack": t_ack, "fu_start": fu_start, "fu_end": fu_end,
        "n_open": n_open, "n_search": n_search, "n_sel": n_sel,
        "lookup_a": lookup_a, "lookup_b": lookup_b, "draft": draft, "t_draft": t_draft,
        "t_final": t_final, "t_total": t_total, "is_voice": is_voice,
        "gap_s": rng.uniform(*prm["schedule"]["gap_between_cards_s"], n),
    }
