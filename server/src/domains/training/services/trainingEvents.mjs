/**
 * @fileoverview 实训域进程内事件总线。
 * @description 领域事件（如 `sheet.submitted`、`review.signed`）的进程内发布/订阅，
 * 供交卷自动评分（T-214）等联动使用。与 HTTP SSE 推送（T-208 eventBroker）分层：
 * 本总线只做服务端内部联动，不直接推送浏览器。
 */
import { EventEmitter } from "node:events";

/**
 * @description 实训域事件总线单例。
 * @type {EventEmitter}
 */
export const trainingEvents = new EventEmitter();

// 领域事件订阅者异常不应拖垮主流程：捕获监听器错误仅记日志。
trainingEvents.on("error", (error) => {
  console.error(`[training-events] listener error: ${error?.message || error}`);
});

/**
 * @description 发布领域事件（同步触发全部监听器，单个监听器异常被隔离）。
 * @param {string} name 事件名（如 "sheet.submitted"）。
 * @param {object} [payload] 事件载荷。
 * @returns {boolean} 是否有监听器接收。
 */
export function emitTrainingEvent(name, payload = {}) {
  try {
    return trainingEvents.emit(String(name), payload);
  } catch (error) {
    console.error(`[training-events] emit ${name} failed: ${error?.message || error}`);
    return false;
  }
}
