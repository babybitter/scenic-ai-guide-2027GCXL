/**
 * @fileoverview 单浏览器双角色演示一次性票据服务（T-313）。
 * @description
 * - 内存一次性票据表：默认 60 秒过期（最大 60 秒），单次核销即作废；
 * - `issueDemoTicket()`：仅 `instructor` / `admin` 可为指定 `trainee` 签发一次性票据并写审计日志；
 * - `redeemDemoTicket()`：校验票据存在、未过期且未使用 → 立即作废 → 签发仅限该学员的短期
 *   `trainee` 会话 Token（与 `auth.mjs` HMAC-SHA256 同构，每次请求仍查库校验真实角色，
 *   绝不可借票据提权访问任何管理端接口）。
 */
import { createHmac, randomBytes } from "node:crypto";
import { config } from "../../../config.mjs";
import { getDb } from "../../../db/database.mjs";
import { recordAdminAudit } from "../../../services/adminAudit.mjs";

/** @type {number} 默认票据有效期（毫秒，硬上限 60 秒）。 */
export const DEMO_TICKET_MAX_TTL_MS = 60_000;

/** @type {number} 换取的短期学员演示令牌有效期（秒，2 小时）。 */
const DEMO_SESSION_TTL_SECONDS = 2 * 3600;

/** @type {Map<string, { traineeId: string, traineeUsername: string, displayName: string, sessionId: number|null, issuedBy: string, createdAt: number, expiresAt: number, used: boolean, usedAt: number|null }>} */
const ticketStore = new Map();

let nowProvider = () => Date.now();

/**
 * @description 仅测试用：覆盖当前时钟函数（传入 null 恢复 Date.now）。
 * @param {(() => number)|null} fn 时钟函数。
 * @returns {void}
 */
export function _setDemoTicketClockForTest(fn) {
  nowProvider = typeof fn === "function" ? fn : () => Date.now();
}

/**
 * @description 仅测试用：清空内存票据表。
 * @returns {void}
 */
export function _clearDemoTicketsForTest() {
  ticketStore.clear();
}

function purgeExpired(now) {
  for (const [key, entry] of ticketStore.entries()) {
    if (entry.expiresAt <= now || entry.used) {
      if (now - entry.expiresAt > 5 * 60_000) {
        ticketStore.delete(key);
      }
    }
  }
}

function signTraineeToken({ uid, username, displayName }) {
  const exp = nowProvider() + DEMO_SESSION_TTL_SECONDS * 1000;
  const payload = {
    sub: username,
    uid: String(uid),
    role: "trainee",
    exp
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", config.jwtSecret).update(encoded).digest("base64url");
  return {
    token: `${encoded}.${sig}`,
    expiresAt: exp,
    user: {
      id: String(uid),
      userId: String(uid),
      userName: displayName || username,
      username,
      role: "trainee",
      roles: ["R_TRAINEE", "trainee"]
    }
  };
}

/**
 * @description 教员/管理员为指定学员签发一次性演示票据（60 秒过期、单次核销）。
 * @param {object} input 签发参数。
 * @param {string|number} input.traineeId 目标学员 ID 或用户名。
 * @param {number|null} [input.sessionId] 可选场次 ID（仅作审计与跳转提示）。
 * @param {{ uid?: string, role?: string }} input.actor 发起人令牌载荷。
 * @returns {{ ticket: string, expiresAt: number, traineeId: string, ttlMs: number }} 票据信息。
 * @throws {Error & { statusCode: number, code: string }} 403 非教员/管理员或 404 学员不存在。
 */
export function issueDemoTicket({ traineeId, sessionId = null, actor = {} } = {}) {
  const isPrivileged = actor?.role === "admin" || actor?.role === "instructor";
  if (!isPrivileged) {
    const error = new Error("仅教员或管理员可签发学员演示票据。");
    error.statusCode = 403;
    error.code = "DEMO_TICKET_FORBIDDEN";
    throw error;
  }
  const rawTrainee = String(traineeId ?? "").trim();
  if (!rawTrainee) {
    const error = new Error("必须指定有效的 traineeId。");
    error.statusCode = 400;
    error.code = "DEMO_TICKET_TRAINEE_REQUIRED";
    throw error;
  }
  const db = getDb();
  const trainee = db
    .prepare(
      `SELECT id, username, display_name AS displayName, role, status
       FROM admin_users
       WHERE (CAST(id AS TEXT) = ? OR username = ?) AND role = 'trainee'
       LIMIT 1`
    )
    .get(rawTrainee, rawTrainee);
  if (!trainee || trainee.status !== "active") {
    const error = new Error("目标学员账号不存在或未启用。");
    error.statusCode = 404;
    error.code = "TRAINEE_NOT_FOUND";
    throw error;
  }

  const now = nowProvider();
  purgeExpired(now);
  const ticket = randomBytes(24).toString("base64url");
  const expiresAt = now + DEMO_TICKET_MAX_TTL_MS;
  const record = {
    traineeId: String(trainee.id),
    traineeUsername: String(trainee.username),
    displayName: String(trainee.displayName || trainee.username),
    sessionId: sessionId != null && Number.isFinite(Number(sessionId)) ? Number(sessionId) : null,
    issuedBy: String(actor?.uid || ""),
    createdAt: now,
    expiresAt,
    used: false,
    usedAt: null
  };
  ticketStore.set(ticket, record);
  recordAdminAudit({
    actorId: record.issuedBy,
    actorRole: String(actor?.role || ""),
    action: "training.demo_ticket.issue",
    targetType: "trainee",
    targetId: record.traineeId,
    status: "success",
    details: { sessionId: record.sessionId, ttlMs: DEMO_TICKET_MAX_TTL_MS }
  });
  return {
    ticket,
    expiresAt,
    traineeId: record.traineeId,
    ttlMs: DEMO_TICKET_MAX_TTL_MS
  };
}

/**
 * @description 兑换一次性演示票据，返回仅限该学员的短期会话 Token（单次有效、过期 401）。
 * @param {object} input 兑换参数。
 * @param {string} input.ticket 一次性票据字符串。
 * @returns {{ token: string, user: object, expiresAt: number, traineeId: string }} 短期学员会话。
 * @throws {Error & { statusCode: 401 }} 票据无效、已过期或已被使用。
 */
export function redeemDemoTicket({ ticket } = {}) {
  const rawTicket = String(ticket || "").trim();
  const record = rawTicket ? ticketStore.get(rawTicket) : null;
  if (!record) {
    const error = new Error("演示票据无效或不存在。");
    error.statusCode = 401;
    error.code = "DEMO_TICKET_INVALID";
    throw error;
  }
  if (record.used) {
    const error = new Error("演示票据已被使用，不可重复兑换。");
    error.statusCode = 401;
    error.code = "DEMO_TICKET_USED";
    throw error;
  }
  const now = nowProvider();
  if (now > record.expiresAt) {
    ticketStore.delete(rawTicket);
    const error = new Error("演示票据已超过 60 秒有效期。");
    error.statusCode = 401;
    error.code = "DEMO_TICKET_EXPIRED";
    throw error;
  }
  // 立即标记作废（单次核销）。
  record.used = true;
  record.usedAt = now;
  const session = signTraineeToken({
    uid: record.traineeId,
    username: record.traineeUsername,
    displayName: record.displayName
  });
  recordAdminAudit({
    actorId: record.traineeId,
    actorRole: "trainee",
    action: "training.demo_ticket.redeem",
    targetType: "trainee",
    targetId: record.traineeId,
    status: "success",
    details: { issuedBy: record.issuedBy, sessionId: record.sessionId }
  });
  return {
    token: session.token,
    user: session.user,
    expiresAt: session.expiresAt,
    traineeId: record.traineeId
  };
}
