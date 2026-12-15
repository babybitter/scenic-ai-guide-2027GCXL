/**
 * @fileoverview 实训域权限键、角色能力映射与路由守卫。
 * @description 六个实训权限键与《扩展重构方案.md》3.5 节一致：
 * admin 全量（`*`）；instructor（教员）拥有题库、场次、评分、复训、报表及练习演示访问；
 * trainee（学员）仅拥有演练权限。本地映射为主，未知角色回退到
 * `services/roleAdmin.mjs` 的数据库角色权限判定（复用现有权限体系）。
 */
import { getBearerToken } from "../../http/request.mjs";
import { fail } from "../../http/response.mjs";
import { verifyToken } from "../../services/auth.mjs";
import { hasRolePermission } from "../../services/roleAdmin.mjs";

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
 * @description 判断角色是否拥有指定实训权限键（精确匹配或 `*` 通配）。
 * @param {string} role 登录角色代码。
 * @param {string} permissionKey 实训权限键（末尾斜杠会被忽略）。
 * @returns {boolean} 拥有时为 `true`。
 */
export function hasTrainingPermission(role, permissionKey) {
  const required = String(permissionKey || "").replace(/\/$/u, "");
  if (!required) return false;
  const keys = ROLE_TRAINING_KEYS[role];
  if (keys) {
    return keys.includes("*") || keys.includes(required);
  }
  // 未知角色（例如后续通过角色管理页创建的自定义角色）回退到数据库权限判定。
  return hasRolePermission(role, required);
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
