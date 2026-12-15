/**
 * @fileoverview 实训域 SSE 事件总线：双频道订阅、环形缓冲与断线补发（T-208）。
 * @description
 * 频道命名：`sheet:{sheetId}`（学员端与复核页）与 `session:{sessionId}`（教员端监控页）。
 * 每个答卷频道维护最近 200 条事件的内存环形缓冲，订阅端带 `Last-Event-ID`/`afterSeq`
 * 重连时先从缓冲补发缺失帧；客户端游标早于缓冲起点时发 `event: resync`，
 * 通知客户端改走 REST `GET /timeline?afterSeq=` 全量对齐。
 * 会话频道只广播 `state`、`score`、`review`、`control` 与四类关键事件（首答、确认稿、
 * 交卷、状态变化），不广播高频打字/检索事件（方案 4.3(二) 第 9 条）。
 */

/**
 * @description 每个答卷频道的环形缓冲容量。
 * @type {number}
 */
export const RING_BUFFER_SIZE = 200;

/**
 * @description 会话频道允许广播的事件名（其余事件不下发教员端总览）。
 * @type {ReadonlyArray<string>}
 */
export const SESSION_CHANNEL_EVENTS = Object.freeze([
  "state",
  "score",
  "review",
  "control",
  "key-event"
]);

/**
 * @description 订阅者表：`channel → Map<subscriberId, subscriber>`。
 * @type {Map<string, Map<number, {onFrame: Function, onClose: Function|null}>>}
 */
const subscribers = new Map();

/**
 * @description 答卷频道环形缓冲：`sheet:{sheetId} → Array<{id, event, data}>`。
 * @type {Map<string, Array<object>>}
 */
const ringBuffers = new Map();

/**
 * @description 订阅者自增 ID。
 * @type {number}
 */
let nextSubscriberId = 1;

/**
 * @description 判断是否答卷频道。
 * @param {string} channel 频道名。
 * @returns {boolean} 以 `sheet:` 开头为 `true`。
 */
function isSheetChannel(channel) {
  return String(channel || "").startsWith("sheet:");
}

/**
 * @description 订阅频道。
 * @param {string} channel 频道名（`sheet:{id}` 或 `session:{id}`）。
 * @param {{onFrame: (frame: {id: number|null, event: string, data: unknown}) => void,
 *   onClose?: () => void}} handlers 帧回调与关闭回调。
 * @returns {{subscriberId: number, channel: string}} 订阅句柄。
 */
export function subscribe(channel, handlers) {
  const name = String(channel || "");
  if (!name) throw new Error("SSE channel name is required.");
  const subscriberId = nextSubscriberId++;
  if (!subscribers.has(name)) subscribers.set(name, new Map());
  subscribers.get(name).set(subscriberId, {
    onFrame: handlers?.onFrame || (() => {}),
    onClose: typeof handlers?.onClose === "function" ? handlers.onClose : null
  });
  return { subscriberId, channel: name };
}

/**
 * @description 取消订阅（客户端断开时调用，防止句柄泄漏）。
 * @param {number} subscriberId 订阅句柄 ID。
 * @returns {boolean} 是否成功移除。
 */
export function unsubscribe(subscriberId) {
  for (const [channel, channelSubscribers] of subscribers.entries()) {
    if (channelSubscribers.delete(subscriberId)) {
      if (channelSubscribers.size === 0) subscribers.delete(channel);
      return true;
    }
  }
  return false;
}

/**
 * @description 发布一帧到频道（答卷频道仅将带数字 seq 的事件帧写入环形缓冲）。
 * @param {string} channel 频道名。
 * @param {{id?: number|null, event?: string, data: unknown}} frame 帧内容（id 通常为事件 seq）。
 * @returns {number} 接收到帧的订阅者数量。
 */
export function publish(channel, { id = null, event = "log", data }) {
  const name = String(channel || "");
  const frame = { id, event, data };
  if (isSheetChannel(name) && typeof id === "number" && Number.isFinite(id)) {
    const buffer = ringBuffers.get(name) || [];
    buffer.push(frame);
    if (buffer.length > RING_BUFFER_SIZE) buffer.splice(0, buffer.length - RING_BUFFER_SIZE);
    ringBuffers.set(name, buffer);
  }
  const channelSubscribers = subscribers.get(name);
  if (!channelSubscribers || channelSubscribers.size === 0) return 0;
  let delivered = 0;
  for (const subscriber of channelSubscribers.values()) {
    try {
      subscriber.onFrame(frame);
      delivered += 1;
    } catch (error) {
      console.error(`[event-broker] onFrame failed for ${name}: ${error?.message || error}`);
    }
  }
  return delivered;
}

/**
 * @description 从环形缓冲读取 seq 大于 afterSeq 的帧（断线补发）。
 * @param {string} channel 频道名。
 * @param {number} afterSeq 客户端已有游标。
 * @returns {{frames: Array<object>, bufferStartSeq: number|null, hasBuffer: boolean}} 补发帧与缓冲范围。
 */
export function getRingBufferAfter(channel, afterSeq) {
  const buffer = ringBuffers.get(String(channel || ""));
  if (!buffer || buffer.length === 0) {
    return { frames: [], bufferStartSeq: null, hasBuffer: false };
  }
  const firstWithId = buffer.find((frame) => typeof frame.id === "number" && Number.isFinite(frame.id));
  const cursor = Number.isFinite(Number(afterSeq)) ? Number(afterSeq) : 0;
  return {
    frames: buffer.filter((frame) => typeof frame.id === "number" && Number.isFinite(frame.id) && frame.id > cursor),
    bufferStartSeq: firstWithId ? firstWithId.id : null,
    hasBuffer: true
  };
}

/**
 * @description 清理频道缓冲与订阅者（答卷终态后回收内存）。
 * @param {string} channel 频道名。
 * @returns {void}
 */
export function clearChannel(channel) {
  ringBuffers.delete(String(channel || ""));
  subscribers.delete(String(channel || ""));
}

/**
 * @description 查询当前订阅者数量（测试与监控用）。
 * @param {string} [channel] 可选频道过滤。
 * @returns {number} 订阅者数量。
 */
export function countSubscribers(channel) {
  if (channel) return subscribers.get(String(channel))?.size || 0;
  let total = 0;
  for (const channelSubscribers of subscribers.values()) total += channelSubscribers.size;
  return total;
}
