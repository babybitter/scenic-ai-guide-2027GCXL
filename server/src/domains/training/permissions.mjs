/**
 * @fileoverview 实训域权限键、角色能力映射与路由守卫。
 * @description 六个实训权限键与《扩展重构方案.md》3.5 节一致：
 * admin 全量（`*`）；instructor（教员）拥有题库、场次、评分、复训、报表及练习演示访问；
 * trainee（学员）仅拥有演练权限。权限判定以 `system_roles` 表为准
 * （`getRolePermissions`，校验 `enabled = 1`），内置角色的键矩阵仅作前缀越权收窄。
 */
import { getBearerToken } from "../../http/request.mjs";
import { fail } from "../../http/response.mjs";
import { verifyToken } from "../../services/auth.mjs";
import { getRolePermissions } from "../../services/roleAdmin.mjs";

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

/**
 * @description 内置角色到实训权限键的映射。
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const ROLE_TRAINING_KEYS = Object.freeze({
  admin: ["*"],
  instructor: [
    TRAINING_PERMISSIONS.BANK,
    TRAINING_PERMISSIONS.SESSION,
    TRAINING_PERMISSIONS.SCORE,
    TRAINING_PERMISSIONS.RETRAIN,
    TRAINING_PERMISSIONS.REPORT,
    TRAINING_PERMISSIONS.PRACTICE
  ],
  trainee: [TRAINING_PERMISSIONS.PRACTICE]
});

/**
 * @description 判断角色是否拥有指定实训权限键。
 * 以 `getRolePermissions()`（`system_roles` 表，强制校验 `enabled = 1`）为主判定，
 * 角色被禁用或权限被清空/收窄后立即生效；`ROLE_TRAINING_KEYS` 仅用于
 * 收窄内置角色因 `/training` 前缀匹配而覆盖全部实训键的越权（学员不得凭前缀命中管理键）。
 * @param {string} role 登录角色代码。
 * @param {string} permissionKey 实训权限键（末尾斜杠会被忽略）。
 * @returns {boolean} 拥有时为 `true`。
 */
export function hasTrainingPermission(role, permissionKey) {
  const required = String(permissionKey || "").replace(/\/$/u, "");
  if (!required) return false;
  // 数据库权限判定优先：禁用角色、清空或改权即时生效（T-112 Fix-2）。
  // 大厅的 /training 前缀只授权演练，不能使自定义角色获得题库或评分权限。
  const permissions = getRolePermissions(role).map((path) => path.replace(/\/$/u, ""));
  const granted = permissions.includes("*") || permissions.includes(required) ||
    (required === TRAINING_PERMISSIONS.PRACTICE
      ? permissions.includes("/training")
      : permissions.includes("/admin/training"));
  if (!granted) return false;
  const keys = Object.hasOwn(ROLE_TRAINING_KEYS, role) ? ROLE_TRAINING_KEYS[role] : null;
  if (!keys) return true;
  // 内置角色仍受实训键矩阵约束，防止 `/training` 前缀把管理端键泄露给学员。
  return keys.includes("*") || keys.includes(required);
}

/**
 * @description 校验请求身份并要求指定实训权限键。
 * @param {import("node:http").IncomingMessage} req HTTP 请求。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @param {string} permissionKey 实训权限键。
 * @returns {Record<string, unknown>|null} 有效身份载荷；失败时已写 401/403 响应并返回 `null`。
 */
export function requireTrainingPermission(req, res, permissionKey) {
  const payload = verifyToken(getBearerToken(req));
  if (!payload) {
    fail(res, 401, "UNAUTHORIZED", "Login is required.");
    return null;
  }
  if (!hasTrainingPermission(payload.role, permissionKey)) {
    fail(res, 403, "FORBIDDEN", "This role does not have permission to access this training resource.");
    return null;
  }
  return payload;
}
