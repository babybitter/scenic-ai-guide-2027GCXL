/**
 * @fileoverview 通用 Server-Sent Events 响应写入（T-208 抽离）。
 * @description 供 `app.mjs` 的 `streamChat()`（导览问答流）与实训域 SSE 端点共用：
 * 统一设置 `text/event-stream; charset=utf-8`、`cache-control: no-cache, no-transform`、
 * `connection: keep-alive`，并以 `id:`/`event:`/`data:` 帧格式写出。
 * 帧格式与抽离前逐字节一致（无 id 时不写 `id:` 行）。
 */

/**
 * @description 初始化 SSE 响应头（与既有 streamChat 响应头逐字节一致）。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @returns {void}
 */
export function initSseResponse(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive"
  });
}

/**
 * @description 写出一个 SSE 事件帧。
 * @param {import("node:http").ServerResponse} res HTTP 响应。
 * @param {object} frame 帧内容。
 * @param {string|number|null} [frame.id=null] 事件 ID（SSE `Last-Event-ID` 断线补发用；null 不写）。
 * @param {string} [frame.event="message"] 事件名。
 * @param {unknown} frame.data 可 JSON 序列化的事件负载。
 * @returns {void}
 */
export function writeSseFrame(res, { id = null, event = "message", data }) {
  if (id !== null && id !== undefined) {
    res.write(`id: ${id}\n`);
  }
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}
