/**
 * @fileoverview 桌面运行环境筛选与序列化测试。
 * @description 验证白名单保留、敏感配置排除、必需字段检查和 dotenv 转义行为。
 * @remarks T-508：安装包不再携带任何长期凭证（LLM Key、讯飞 Key/Secret）；真实云端能力由用户在本机服务端环境文件自行配置。
 */

import assert from "node:assert/strict";

import {
  selectServerEnvironment,
  serializeServerEnvironment,
  serverEnvKeys,
  requiredServerEnvKeys
} from "./runtime-env.mjs";

const selected = selectServerEnvironment([
  "DEMO_MODE=true",
  "LLM_PROVIDER=mock",
  "LLM_API_KEY=value=with=equals",
  "XFYUN_APP_ID=app-id",
  "XFYUN_API_KEY=key",
  "XFYUN_API_SECRET=secret",
  "ADMIN_PASSWORD=must-not-be-packaged",
  "JWT_SECRET=must-not-be-packaged",
  "UNKNOWN_KEY=must-not-be-packaged"
].join("\n"));

// T-508：长期凭证即使在输入中存在也不得进入安装包白名单输出。
assert.equal(Object.hasOwn(selected, "LLM_API_KEY"), false);
assert.equal(Object.hasOwn(selected, "XFYUN_API_KEY"), false);
assert.equal(Object.hasOwn(selected, "XFYUN_API_SECRET"), false);
assert.equal(selected.DEMO_MODE, "true");
assert.equal(selected.LLM_PROVIDER, "mock");
assert.equal(selected.XFYUN_APP_ID, "app-id");
assert.equal(Object.hasOwn(selected, "ADMIN_PASSWORD"), false);
assert.equal(Object.hasOwn(selected, "JWT_SECRET"), false);
assert.equal(Object.hasOwn(selected, "UNKNOWN_KEY"), false);
assert.deepEqual(
  Object.keys(selected),
  serverEnvKeys.filter((key) => key in selected)
);

const serialized = serializeServerEnvironment(selected);
assert.match(serialized, /^# Managed by the desktop runtime\.\n/);
assert.doesNotMatch(serialized, /value=with=equals|secret|must-not-be-packaged/);

// T-508：安装包必需的运行配置不再包含任何长期凭证键。
assert.deepEqual(requiredServerEnvKeys, []);

const sanitized = selectServerEnvironment({
  LLM_API_KEY: "line-one\nline-two",
  XFYUN_API_SECRET: "secret\rvalue"
});
assert.deepEqual(sanitized, {});

console.log("Desktop runtime environment tests passed.");
