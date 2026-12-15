/**
 * @fileoverview 实训域增量数据库 DDL（占位）。
 * @description T-103 将按《扩展重构方案.md》3.3-3.4 节补齐 19 张 `training_*` 表；
 * 全部语句使用 `CREATE TABLE IF NOT EXISTS`，在 `db/database.mjs` 的 `migrate()` 末尾执行。
 */

/**
 * @description 实训域 DDL 版本号。
 * @type {string}
 */
export const TRAINING_SCHEMA_VERSION = "0.1.0";

/**
 * @description 实训域建表语句（T-103 填充 19 张表与索引）。
 * @type {string}
 */
export const TRAINING_DDL = "";
