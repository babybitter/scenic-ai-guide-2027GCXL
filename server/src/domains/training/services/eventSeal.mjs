/**
 * @fileoverview 实训域封存哈希计算。
 * @description 对答卷事件序列计算确定性 SHA-256；模拟数据导入（T-104）与交卷封存（T-206）
 * 共用同一规范化格式，保证导入答卷也能通过封存校验。
 */
import { createHash } from "node:crypto";

/**
 * @description 规范化字段顺序：seq、event_uid、type、actor、modality、target、payload_json、
 * client_t_ms、server_ts，空值以空串占位，行内以 `|` 连接、行间以 `\n` 连接后求 SHA-256。
 * @param {Array<Record<string, *>>} eventRows 按 seq 升序的事件行（字段名同 training_events 表列）。
 * @returns {string} 64 位小写十六进制哈希。
 */
export function computeSealHash(eventRows) {
  const canonical = eventRows
    .map((row) =>
      [
        row.seq,
        row.event_uid,
        row.type,
        row.actor,
        row.modality,
        row.target ?? "",
        row.payload_json ?? "",
        row.client_t_ms ?? "",
        row.server_ts
      ].join("|")
    )
    .join("\n");
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
