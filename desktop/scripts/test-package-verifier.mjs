/**
 * @fileoverview 桌面打包验证工具单元测试（T-508 凭证隔离版）。
 * @description 构造临时 ASAR 与资源目录，覆盖原生模块拦截、长期凭证泄露拦截与桥接隔离验证。
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPackage } from "@electron/asar";

import { createAsarReader, verifyPackagedTree } from "./package-verifier.mjs";

const temp = mkdtempSync(join(tmpdir(), "desktop-package-verifier-"));
const source = join(temp, "source");
const root = join(temp, "application");
const resources = join(root, "resources");
mkdirSync(join(source, "runtime", "server", "src", "db"), { recursive: true });
for (const asset of [
  "web/dist/live2d/core/live2dcubismcore.min.js",
  "web/dist/live2d/motionsync/core/live2dcubismmotionsynccore.min.js",
  "web/dist/live2d/characters/Haru/Haru.model3.json",
  "web/dist/live2d/characters/Haru/haru.moc3",
  "web/dist/live2d/characters/Hiyori/Hiyori.model3.json",
  "web/dist/live2d/characters/Kei/Kei.model3.json",
  "web/dist/live2d/characters/Hibiki/Hibiki.model3.json"
]) {
  const path = join(source, ...asset.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "asset");
}
mkdirSync(resources, { recursive: true });
mkdirSync(join(resources, "runtime"), { recursive: true });

writeFileSync(join(source, "main.mjs"), 'ipcMain.handle("desktop:get-app-info", () => ({}));');
writeFileSync(join(source, "preload.cjs"), 'contextBridge.exposeInMainWorld("shuzhiyouzongDesktop", { getAppInfo: true });');
writeFileSync(
  join(resources, "runtime", "default-server.env"),
  "DEMO_MODE=true\nLLM_PROVIDER=mock\nXFYUN_AVATAR_SESSION_TTL_SECONDS=180\n"
);
writeFileSync(
  join(source, "runtime", "server", "src", "db", "database.mjs"),
  'if (process.env.DESKTOP_USE_NODE_SQLITE) require("node:sqlite");'
);
await createPackage(source, join(resources, "app.asar"));

try {
  assert.doesNotThrow(() => verifyPackagedTree(root, { readAsar: createAsarReader }));
  const nativePath = join(resources, "app.asar.unpacked", "addon.node");
  mkdirSync(join(resources, "app.asar.unpacked"), { recursive: true });
  writeFileSync(nativePath, "native");
  assert.throws(
    () => verifyPackagedTree(root, { readAsar: createAsarReader }),
    /Unexpected native SQLite files/
  );
  rmSync(join(resources, "app.asar.unpacked"), { recursive: true, force: true });

  // 反例：若 default-server.env 意外混入长期密钥，校验必须拒绝。
  writeFileSync(
    join(resources, "runtime", "default-server.env"),
    "DEMO_MODE=true\nXFYUN_API_SECRET=leaked-secret\n"
  );
  assert.throws(
    () => verifyPackagedTree(root, { readAsar: createAsarReader }),
    /must not embed long-term secret/
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}

console.log("Desktop package verifier tests passed.");
