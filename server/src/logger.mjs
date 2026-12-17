/**
 * @fileoverview 输出适合终端和日志采集器消费的单行 JSON 日志（含敏感字段脱敏）。
 * @description 将信息和错误事件整理为单行 JSON，并自动脱敏令牌、签名 URL、密钥与鉴权头。
 *
 * @example
 *   logInfo("server started", { port: 5178 });
 */
const SENSITIVE_KEY_PATTERN = /^(?:authorization|token|session|sessionToken|signedUrl|apiKey|apiSecret|api_key|api_secret|password|secret|cookie|set-cookie)$/i;

/**
 * @description 对日志字符串中的 Bearer 令牌与 URL 敏感查询参数进行脱敏。
 * @param {string} value 原始字符串。
 * @returns {string} 脱敏后字符串。
 */
function redactString(value) {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer [REDACTED]")
    .replace(/([?&](?:authorization|session|token|signature|api_key|api_secret)=)[^&\s]+/giu, "$1[REDACTED]");
}

/**
 * @description 递归脱敏日志元数据对象，防止敏感凭证进入终端或文件日志。
 * @param {unknown} input 原始值。
 * @param {number} [depth=0] 当前递归深度。
 * @returns {unknown} 脱敏后的值。
 */
function sanitizeValue(input, depth = 0) {
  if (depth > 6 || input == null) return input;
  if (typeof input === "string") return redactString(input);
  if (typeof input !== "object") return input;
  if (Array.isArray(input)) return input.map((item) => sanitizeValue(item, depth + 1));
  const output = {};
  for (const [key, val] of Object.entries(input)) {
    output[key] = SENSITIVE_KEY_PATTERN.test(key) ? "[REDACTED]" : sanitizeValue(val, depth + 1);
  }
  return output;
}

/**
 * @description 写入一条信息级日志。
 * @param {string} message 简短、稳定的事件名称。
 * @param {Record<string, unknown>} [meta={}] 与事件关联的结构化字段。
 * @returns {void}
 */
export function logInfo(message, meta = {}) {
  writeLog("info", message, meta);
}

/**
 * @description 写入一条错误级日志。
 * @param {string} message 简短、稳定的事件名称。
 * @param {Record<string, unknown>} [meta={}] 错误码、请求路径等结构化上下文。
 * @returns {void}
 */
export function logError(message, meta = {}) {
  writeLog("error", message, meta);
}

/**
 * @description 组装脱敏后的公共日志字段并输出到标准输出或标准错误。
 * @param {"info"|"error"} level 日志级别。
 * @param {string} message 事件名称。
 * @param {Record<string, unknown>} meta 附加元数据。
 * @returns {void}
 */
function writeLog(level, message, meta) {
  const payload = {
    level,
    message: redactString(String(message || "")),
    time: new Date().toISOString(),
    ...(sanitizeValue(meta) || {})
  };

  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
    return;
  }

  console.log(line);
}
