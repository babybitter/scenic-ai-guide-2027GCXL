/**
 * @fileoverview 讯飞云端数字人短期会话启动参数校验工具（T-508 凭证隔离）。
 * @description
 * 浏览器与桌面渲染进程严禁持有长期 `apiSecret` 或编译期讯飞密钥。
 * 所有 Web 端与桌面端连接均通过服务端 `POST /api/digital-human/web/session` 与
 * `GET /api/digital-human/web/bootstrap` 获取短期 `signedUrl`，在此校验其完整性且不含长期密钥字段。
 */

export interface ShortLivedAvatarApiInfo {
  appId: string
  signedUrl: string
  sceneId?: string
  sceneVersion?: string
  serverUrl?: string
}

const FORBIDDEN_LONG_TERM_KEYS = ['apiSecret', 'api_secret', 'apiKey', 'api_key'] as const

/**
 * @description 检查对象中是否意外包含禁止下发给渲染进程的长期密钥字段。
 * @param {Record<string, unknown> | null | undefined} payload 待检查对象。
 * @returns {boolean} 含禁用字段时返回 `true`。
 */
export function containsForbiddenLongTermSecret(
  payload: Record<string, unknown> | null | undefined
): boolean {
  if (!payload || typeof payload !== 'object') return false
  return FORBIDDEN_LONG_TERM_KEYS.some(
    (key) => key in payload && Boolean(String(payload[key] || '').trim())
  )
}

/**
 * @description 校验服务端下发的短期签名启动信息是否完整、合法且不含长期密钥。
 * @param {Partial<ShortLivedAvatarApiInfo> | null | undefined} apiInfo 启动接口返回的 apiInfo。
 * @returns {boolean} 合法可用时返回 `true`。
 */
export function hasShortLivedAvatarBootstrap(
  apiInfo: Partial<ShortLivedAvatarApiInfo> | null | undefined
): boolean {
  if (!apiInfo || typeof apiInfo !== 'object') return false
  if (containsForbiddenLongTermSecret(apiInfo as Record<string, unknown>)) return false
  const appId = String(apiInfo.appId || '').trim()
  const signedUrl = String(apiInfo.signedUrl || '').trim()
  if (!appId || !signedUrl) return false
  return /^wss?:\/\/[^\s]+/iu.test(signedUrl) && signedUrl.includes('authorization=')
}

/**
 * @description 从短期签名 URL 推导默认 WebSocket 服务根地址（不含鉴权查询参数，供日志安全展示）。
 * @param {string} signedUrl 短期签名 URL。
 * @returns {string} 去除查询参数的 `wss://host/path`。
 */
export function extractServerUrlFromSignedUrl(signedUrl: string): string {
  try {
    const parsed = new URL(signedUrl)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return ''
  }
}
