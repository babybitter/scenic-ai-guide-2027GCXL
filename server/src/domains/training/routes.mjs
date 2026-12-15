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
import {
  importBankJson,
  listBanks,
  getBankDetail,
  exportBankJson,
  validateBankVersion,
  publishBankVersion,
  archiveBankVersion,
  cloneBankToNewVersion,
  diffBankVersions
} from "./services/bankService.mjs";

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

  // ---- 题库版本流转（T-202）：校验/发布/归档/克隆/差异对比，要求题库维护权限 ----
  const bankVersionAction = url.pathname.match(/^\/api\/admin\/training\/banks\/(\d+)\/(validate|publish|archive|clone)$/u);
  if (bankVersionAction && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    const rowId = Number(bankVersionAction[1]);
    const action = bankVersionAction[2];
    try {
      const body = action === "clone" ? await readJson(req) : {};
      let result;
      if (action === "validate") result = validateBankVersion(rowId, authPayload);
      else if (action === "publish") result = publishBankVersion(rowId, authPayload);
      else if (action === "archive") result = archiveBankVersion(rowId, authPayload);
      else result = cloneBankToNewVersion(rowId, body?.nextVersion, body?.changelog, authPayload);
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_ACTION_FAILED", error.message, error.details || null);
    }
    return true;
  }
  if (url.pathname === "/api/admin/training/banks/diff" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const from = Number(url.searchParams.get("from"));
    const to = Number(url.searchParams.get("to"));
    if (!from || !to) {
      fail(res, 400, "BANK_DIFF_PARAMS_REQUIRED", "Query params `from` and `to` are required.");
      return true;
    }
    try {
      ok(res, diffBankVersions(from, to));
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_DIFF_FAILED", error.message);
    }
    return true;
  }

  // ---- 题库管理（T-201）：列表 / JSON 导入 / 详情 / 导出，要求题库维护权限 ----
  if (url.pathname === "/api/admin/training/banks" && req.method === "GET") {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const current = Number(url.searchParams.get("current") || 1);
    const size = Number(url.searchParams.get("size") || 20);
    ok(res, listBanks({ current, size, status: url.searchParams.get("status") || "" }));
    return true;
  }
  if (url.pathname === "/api/admin/training/banks/import" && req.method === "POST") {
    const authPayload = requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK);
    if (!authPayload) return true;
    try {
      const body = await readJson(req);
      const bank = body?.bank && typeof body.bank === "object" ? body.bank : body;
      const result = importBankJson({ bank, actor: authPayload });
      ok(res, result);
    } catch (error) {
      fail(res, error.statusCode || 500, error.code || "BANK_IMPORT_FAILED", error.message, error.details || null);
    }
    return true;
  }
  const bankDetailMatch = url.pathname.match(/^\/api\/admin\/training\/banks\/(\d+)(\/export)?$/u);
  if (bankDetailMatch) {
    if (!requireTrainingPermission(req, res, TRAINING_PERMISSIONS.BANK)) return true;
    const rowId = Number(bankDetailMatch[1]);
    if (req.method === "GET" && bankDetailMatch[2] === "/export") {
      const exported = exportBankJson(rowId);
      if (!exported) {
        fail(res, 404, "BANK_NOT_FOUND", "Training bank not found.");
        return true;
      }
      ok(res, exported);
      return true;
    }
    if (req.method === "GET") {
      const detail = getBankDetail(rowId);
      if (!detail) {
        fail(res, 404, "BANK_NOT_FOUND", "Training bank not found.");
        return true;
      }
      ok(res, detail);
      return true;
    }
    fail(res, 405, "METHOD_NOT_ALLOWED", "Only GET is allowed for bank detail/export.");
    return true;
  }

  // TODO(T-202+): 挂载题库版本流转、题卡 CRUD、场次、答卷动作、事件、评分、复核、复训、KPI 等子路由。

  // 命名空间内未匹配的路径统一返回 404，避免落入 serveStatic 返回 SPA 的 index.html。
  fail(res, 404, "TRAINING_ROUTE_NOT_FOUND", "Training resource not found.");
  return true;
}
