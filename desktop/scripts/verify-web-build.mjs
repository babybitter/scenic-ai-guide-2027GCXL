/**
 * @fileoverview 桌面端 Web 构建产物凭证隔离验证脚本（T-508）。
 * @description 确认入口与资源存在，且生成的浏览器 JS 产物中**绝不含**任何讯飞长期凭证、
 * 桌面明文凭证桥接或编译期密钥变量。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const webDist = resolve(process.argv[2] || resolve("..", "web", "dist"));
assert.ok(existsSync(join(webDist, "index.html")), `Web build is missing: ${webDist}`);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const jsFiles = walk(webDist).filter((path) => extname(path) === ".js");
const javascript = jsFiles.map((path) => readFileSync(path, "utf8")).join("\n");

// 1. 禁止出现旧的桌面明文凭证桥接调用与编译期长期 Secret 环境变量名。
const forbiddenPatterns = [
  { name: "desktop:getAvatarCredentials", pattern: /getAvatarCredentials/ },
  { name: "VITE_XF_AVATAR_APISECRET", pattern: /VITE_XF_AVATAR_APISECRET/ },
  { name: "VITE_XF_AVATAR_APIKEY", pattern: /VITE_XF_AVATAR_APIKEY/ },
  { name: "VITE_XF_AVATAR_APPID", pattern: /VITE_XF_AVATAR_APPID/ }
];
for (const rule of forbiddenPatterns) {
  assert.doesNotMatch(
    javascript,
    rule.pattern,
    `Forbidden long-term credential reference found in web build: ${rule.name}`
  );
}

// 2. 若进程环境中传入了哨兵密钥或真实密钥，严禁出现在任何构建 JS 中。
const sentinelEnvKeys = [
  "XFYUN_API_KEY",
  "XFYUN_API_SECRET",
  "XFYUN_AVATAR_API_KEY",
  "XFYUN_AVATAR_API_SECRET",
  "LLM_API_KEY"
];
for (const key of sentinelEnvKeys) {
  const value = String(process.env[key] || "").trim();
  if (value.length >= 8) {
    assert.equal(
      javascript.includes(value),
      false,
      `Secret value from ${key} leaked into generated web JavaScript.`
    );
  }
}

// 3. 确认新的服务端短期签名启动路径存在于构建产物中。
assert.ok(
  javascript.includes("/api/digital-human/web/session") &&
    javascript.includes("/api/digital-human/web/bootstrap"),
  "Web build must use server-signed short-lived digital-human session endpoints."
);

console.log("Web build credential isolation verified: no long-term secrets embedded.");
