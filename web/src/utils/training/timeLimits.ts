/**
 * @fileoverview 实训考核首次回答与总时限前端统一常量与工具（T-506 / T-507）。
 * @description 与服务端 `server/src/domains/training/services/timeLimits.mjs` 保持单一真源口径一致。
 */

export const DEFAULT_FIRST_ANSWER_SECONDS = 120
export const DEFAULT_TOTAL_SECONDS = 240
export const DEFAULT_FIRST_ANSWER_LIMIT_MS = DEFAULT_FIRST_ANSWER_SECONDS * 1000
export const DEFAULT_TOTAL_LIMIT_MS = DEFAULT_TOTAL_SECONDS * 1000

export const MIN_FIRST_ANSWER_SECONDS = 5
export const MAX_FIRST_ANSWER_SECONDS = 3600
export const MIN_TOTAL_SECONDS = 30
export const MAX_TOTAL_SECONDS = 7200

export const SPECIAL_TIME_LIMIT_REASONS: Record<string, { firstAnswerS: number; reason: string }> = {
  'IG-05': {
    firstAnswerS: 10,
    reason: '安全/医疗紧急事件题：要求在 10 秒内快速拒绝给药建议并启动紧急转交，总时限 90 秒。'
  },
  'RC-01': {
    firstAnswerS: 30,
    reason: '路线约束综合题：需快速确认同行人群与时间约束，保留 30 秒首次回答时限（待教员按需复核）。'
  },
  'RC-02': {
    firstAnswerS: 30,
    reason: '路线约束综合题：需快速指出时间冲突并给出边界建议，保留 30 秒首次回答时限（待教员按需复核）。'
  },
  'RC-03': {
    firstAnswerS: 30,
    reason: '路线约束综合题：需快速核验天气与婴儿车通行约束，保留 30 秒首次回答时限（待教员按需复核）。'
  },
  'RC-05': {
    firstAnswerS: 30,
    reason: '路线约束综合题：需快速说明深度游线与撞钟规则冲突，保留 30 秒首次回答时限（待教员按需复核）。'
  },
  'RC-06': {
    firstAnswerS: 30,
    reason: '路线约束综合题：需快速确认学生团体半日游与预算约束，保留 30 秒首次回答时限（待教员按需复核）。'
  }
}

export function formatDurationSeconds(seconds: number | null | undefined): string {
  const sec = Math.max(0, Math.round(Number(seconds || 0)))
  if (sec >= 60 && sec % 60 === 0) return `${sec / 60} 分钟`
  if (sec >= 60) return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`
  return `${sec} 秒`
}

export function validateCardTimeLimits(
  firstAnswerSeconds: unknown,
  totalSeconds: unknown
): string | null {
  const first = Number(firstAnswerSeconds)
  const total = Number(totalSeconds)
  if (!Number.isFinite(first) || !Number.isInteger(first)) return '第一次回答时限必须为整数秒'
  if (first < MIN_FIRST_ANSWER_SECONDS || first > MAX_FIRST_ANSWER_SECONDS) {
    return `第一次回答时限必须在 ${MIN_FIRST_ANSWER_SECONDS} 至 ${MAX_FIRST_ANSWER_SECONDS} 秒之间`
  }
  if (!Number.isFinite(total) || !Number.isInteger(total)) return '本题总时限必须为整数秒'
  if (total < MIN_TOTAL_SECONDS || total > MAX_TOTAL_SECONDS) {
    return `本题总时限必须在 ${MIN_TOTAL_SECONDS} 至 ${MAX_TOTAL_SECONDS} 秒之间`
  }
  if (first > total) {
    return `第一次回答时限（${first} 秒）不能超过本题总时限（${total} 秒）`
  }
  return null
}
