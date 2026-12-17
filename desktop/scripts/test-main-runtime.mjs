/**
 * @fileoverview Electron 主进程静态回归测试。
 * @description 读取主进程、预加载及构建脚本源码，校验启动保护、IPC 桥接和运行时约束。
 * @remarks T-508：渲染进程桥接不再暴露数字人长期凭证读取；长期密钥仅保留在本地服务端进程。
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mainSource = readFileSync(new URL("../main.mjs", import.meta.url), "utf8");
const preloadSource = readFileSync(new URL("../preload.cjs", import.meta.url), "utf8");
const builderSource = readFileSync(new URL("./run-builder.mjs", import.meta.url), "utf8");
const sqliteTestSource = readFileSync(
  new URL("./test-node-sqlite-runtime.mjs", import.meta.url),
  "utf8"
);

assert.match(mainSource, /let bootstrapPromise = null;/);
assert.match(mainSource, /if \(bootstrapPromise\) \{\s*return bootstrapPromise;\s*\}/s);
assert.match(mainSource, /app\.on\("activate", async \(\) => \{\s*await app\.whenReady\(\);/s);
assert.match(mainSource, /app\.on\("activate"[\s\S]*?await bootstrap\(\);/);
assert.match(mainSource, /app\.whenReady\(\)\.then\(async \(\) =>/);
assert.match(mainSource, /function provisionServerEnvironment\(paths\)/);
assert.match(mainSource, /join\(process\.resourcesPath, "runtime", "default-server\.env"\)/);
assert.match(mainSource, /currentConfig\.startsWith\(managedHeader\)/);
assert.match(mainSource, /provisionServerEnvironment\(paths\);[\s\S]*?utilityProcess\.fork/);
assert.match(mainSource, /DESKTOP_USE_NODE_SQLITE: "1"/);
// T-508：主进程不得再提供向渲染进程返回长期数字人凭证的 IPC 通道。
assert.doesNotMatch(mainSource, /function getAvatarCredentials\(\)/);
assert.doesNotMatch(mainSource, /desktop:get-avatar-credentials/);
assert.match(mainSource, /function readRuntimeEnvironment\(paths\)/);
assert.match(mainSource, /\.\.\.readRuntimeEnvironment\(paths\)/);
assert.match(mainSource, /async function prepareSmokeSession\(window, port\)/);
assert.match(mainSource, /preload: join\(desktopRoot\(\), "preload\.cjs"\)/);
assert.match(mainSource, /Desktop LLM smoke test passed: provider=/);
assert.match(mainSource, /Desktop avatar smoke test passed: state=/);
assert.match(mainSource, /Desktop service configuration smoke test passed\./);
assert.match(mainSource, /JSON\.stringify\(\{ username: 'admin', password: 'admin123', role: 'admin' \}\)/);
// T-508：预加载桥不得暴露长期凭证读取，仅保留应用信息与外部链接。
assert.doesNotMatch(preloadSource, /getAvatarCredentials|get-avatar-credentials/);
assert.match(preloadSource, /getAppInfo: \(\) => ipcRenderer\.invoke\("desktop:get-app-info"\)/);
assert.match(builderSource, /resolve\(workspaceDir, "LocalTemp", "desktop-dist"\)/);
assert.match(sqliteTestSource, /spawnSync\(process\.execPath, \[databaseTests\]/);
assert.doesNotMatch(sqliteTestSource, /import electronBinary|process\.platform|Electron\.app\/Contents\/MacOS/);
assert.match(sqliteTestSource, /assert\.equal\(\s*result\.error,\s*undefined,/s);
assert.match(sqliteTestSource, /assert\.equal\(\s*result\.signal,\s*null,/s);

console.log("Desktop main-process lifecycle tests passed.");
