/**
 * @fileoverview 实训域权限键常量。
 * @description 六个实训权限键的定义与《扩展重构方案.md》3.5 节一致；
 * 角色到权限键的映射与 `requireTrainingPermission(req, res, permissionKey)` 校验在 T-105 实现。
 */

/**
 * @description 实训域权限键。
 * - `/training/bank`：题库与题卡维护；
 * - `/training/session`：实训场次管理；
 * - `/training/score`：评分与复核；
 * - `/training/retrain`：复训任务；
 * - `/training/report`：KPI 报表；
 * - `/training/practice`：学员演练。
 * @type {Readonly<Record<string, string>>}
 */
export const TRAINING_PERMISSIONS = Object.freeze({
  BANK: "/training/bank",
  SESSION: "/training/session",
  SCORE: "/training/score",
  RETRAIN: "/training/retrain",
  REPORT: "/training/report",
  PRACTICE: "/training/practice"
});

// TODO(T-105): 实现 requireTrainingPermission(req, res, permissionKey) 与角色权限映射
// （admin 全量；instructor 含 bank/session/score/retrain/report 与练习演示访问；trainee 仅 practice）。
