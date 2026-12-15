/**
 * @fileoverview 实训考核域 HTTP 路由入口。
 * @description 仅处理 `/api/training/*` 与 `/api/admin/training/*` 两个命名空间；
 * 由 `app.mjs` 的 `route()` 在 `serveStatic` 之前以一次调用接入。
 * 各业务子模块（题库、场次、评分、复核、复训）按任务清单逐步挂载到本文件。
 */

import { fail, ok } from "../../http/response.mjs";
import { readJson } from "../../http/request.mjs";
import { TRAINING_PERMISSIONS, requireTrainingPermission } from "./permissions.mjs";
import { listMaterialSources, registerMaterialSource } from "./services/materialService.mjs";

/**
 * @description 实训域接口版本号。
 * @type {string}
 */
const TRAINING_API_VERSION = "0.1.0";

/**
 * @description 分派实训域请求。
 * @param {import("node:http").IncomingMessage} req HTTP 请求。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @param {URL} url 已解析的请求 URL。
 * @param {{authPayload?: Record<string, unknown>|null}} [ctx] 可选的调用上下文（预留）。
 * @returns {Promise<boolean>} 请求已由本域处理（含 404 兜底）时为 `true`，否则 `false`。
 */
export async function handleTrainingRoute(req, res, url, ctx = {}) {
  if (url.pathname === "/api/training/health" && req.method === "GET") {
    ok(res, { domain: "training", status: "ok", version: TRAINING_API_VERSION });
    return true;
  }

  // ---- 资料来源登记（T-107）：查询与登记来源甲/乙，要求题库维护权限 ----
  if (url.pathname === "/api/admin/training/materials") {
    if (req.method === "GET") {
      if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
      ok(res, { materials: listMaterialSources() });
      return true;
    }
    if (req.method === "POST") {
      if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
      try {
        // readJson 的异常（畸形 JSON → 400 INVALID_JSON）必须纳入统一错误处理（T-112 Fix-8）。
        const body = await readJson(req);
        const result = registerMaterialSource({
          code: body?.code,
          title: body?.title,
          documentId: body?.documentId,
          remark: body?.remark
        });
        ok(res, result);
      } catch (error) {
        fail(res, error.statusCode || 500, error.code || "MATERIAL_REGISTER_FAILED", error.message);
      }
      return true;
    }
    fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET and POST are allowed for training materials.");
    return true;
  }

  // TODO(T-201+): 挂载题库、场次、答卷动作、事件、评分、复核、复训、KPI 等子路由。

  // 命名空间内未匹配的路径统一返回 404，避免落入 serveStatic 返回 SPA 的 index.html。
  fail(res, 404, "TRAINING_ROUTE_NOT_FOUND", "Training resource not found.");
  return true;
}
