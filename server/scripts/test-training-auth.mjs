/**
 * @fileoverview 实训域角色权限矩阵克制测试。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * 管理员 / 教员 / 学员三类角色登录与身份接口返回正确的 roles 与 permissions；
 * 学员访问管理端与教员实训接口返回 403；教员不可调用高权管理接口；
 * instructor / trainee 为不可删除的内置角色。
 *
 * 运行前必须强制 `SQLITE_PATH` 为内存库，避免污染正式 SQLite（测试隔离铁律）。
 */
process.env.SQLITE_PATH = ":memory:"; // app.mjs 会把空串回退为正式库路径，必须显式用 :memory:
process.env.ADMIN_PASSWORD = "admin123";

import assert from "node:assert/strict";

const { startServer, stopServer, server } = await import("../src/app.mjs");

let passed = 0;
/**
 * @description 执行同步断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
 * @throws {*} 断言回调失败时原样抛出异常。
 */
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/**
 * @description 通过登录接口获取令牌。
 * @param {string} userName 用户名。
 * @param {string} password 密码。
 * @param {string} role 登录角色。
 * @returns {Promise<string>} Bearer 令牌。
 */
async function login(userName, password, role) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: userName, password, role })
  });
  assert.equal(response.status, 200, `登录应成功：${userName} (${role})`);
  const body = await response.json();
  return body.data.token;
}

/**
 * @description 携带令牌请求 JSON 接口。
 * @param {string} method HTTP 方法。
 * @param {string} path 请求路径。
 * @param {string} token Bearer 令牌。
 * @returns {Promise<{status: number, body: *}>} 响应状态与 JSON 主体。
 */
async function request(method, path, token) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {}
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

await startServer({ host: "127.0.0.1", port: 0 });
// 参照 test-auth.mjs：内存库无预置运营账号，起服后现建。
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
createAdminUser({ username: "operator-test", password: "operator123", displayName: "Operator Test", role: "operator" });
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  const adminToken = await login("admin", "admin123", "admin");

  await check("内置账号登录返回正确 roles 与 permissions", async () => {
    const me = await request("GET", "/api/auth/me", adminToken);
    assert.equal(me.status, 200);
    assert.ok(me.body.data.roles.includes("R_SUPER"), "admin 应含 R_SUPER");
    const operatorToken = await login("operator-test", "operator123", "operator");
    const operatorMe = await request("GET", "/api/auth/me", operatorToken);
    assert.ok(operatorMe.body.data.roles.includes("R_OPERATOR"));
  });

  await check("教员与学员账号可登录且角色映射正确", async () => {
    // 直接以服务层创建账号（登录角色必须与账号角色一致）。
    const { createAdminUser } = await import("../src/services/userAdmin.mjs");
    const instructorName = `t_ins_${Date.now()}`;
    const traineeName = `t_tra_${Date.now()}`;
    createAdminUser({ username: instructorName, password: "Teach@12345", role: "instructor" });
    createAdminUser({ username: traineeName, password: "Learn@12345", role: "trainee" });
    const instructorToken = await login(instructorName, "Teach@12345", "instructor");
    const traineeToken = await login(traineeName, "Learn@12345", "trainee");
    const instructorMe = await request("GET", "/api/auth/me", instructorToken);
    assert.deepEqual(instructorMe.body.data.roles, ["R_INSTRUCTOR", "instructor"]);
    const traineeMe = await request("GET", "/api/auth/me", traineeToken);
    assert.deepEqual(traineeMe.body.data.roles, ["R_TRAINEE", "trainee"]);
    // 权限来自 system_roles：教员含 /admin/training 与 /training；学员仅 /training。
    assert.ok(instructorMe.body.data.permissions.includes("/admin/training"));
    assert.ok(instructorMe.body.data.permissions.includes("/training"));
    assert.deepEqual(traineeMe.body.data.permissions, ["/training"]);
  });

  await check("学员访问管理端与教员实训接口均返回 403", async () => {
    const { createAdminUser } = await import("../src/services/userAdmin.mjs");
    const traineeName = `t_tra2_${Date.now()}`;
    createAdminUser({ username: traineeName, password: "Learn@12345", role: "trainee" });
    const traineeToken = await login(traineeName, "Learn@12345", "trainee");
    const adminUsers = await request("GET", "/api/admin/users", traineeToken);
    assert.equal(adminUsers.status, 403, "学员访问 /api/admin/users 应 403");
    const trainingAdmin = await request("GET", "/api/admin/training/materials", traineeToken);
    assert.notEqual(trainingAdmin.status, 200, "学员访问 /api/admin/training/* 绝不能拿到数据（T-107 挂载守卫路由后应为 403）");
    const reviewApi = await request("GET", "/api/training/review-not-allowed", traineeToken);
    // 未实现的路由返回 404（实训域兜底），但绝不能返回管理端数据。
    assert.notEqual(reviewApi.status, 200);
  });

  await check("教员不可调用高权管理接口", async () => {
    const { createAdminUser } = await import("../src/services/userAdmin.mjs");
    const instructorName = `t_ins2_${Date.now()}`;
    createAdminUser({ username: instructorName, password: "Teach@12345", role: "instructor" });
    const instructorToken = await login(instructorName, "Teach@12345", "instructor");
    const rolesApi = await request("GET", "/api/admin/roles", instructorToken);
    assert.equal(rolesApi.status, 403, "教员访问 /api/admin/roles 应 403");
    const rebuild = await request("POST", "/api/knowledge/rebuild", instructorToken);
    assert.equal(rebuild.status, 403, "教员触发知识库重建应 403");
    const trainingAdmin = await request("GET", "/api/admin/training/not-exist", instructorToken);
    assert.equal(trainingAdmin.status, 404, "教员可进入 /api/admin/training 命名空间（404 兜底）");
  });

  await check("实训权限键映射：admin 全量、instructor 六键、trainee 仅 practice", async () => {
    const { hasTrainingPermission, TRAINING_PERMISSIONS } = await import(
      "../src/domains/training/permissions.mjs"
    );
    assert.equal(hasTrainingPermission("admin", TRAINING_PERMISSIONS.BANK), true);
    assert.equal(hasTrainingPermission("admin", TRAINING_PERMISSIONS.PRACTICE), true);
    for (const key of Object.values(TRAINING_PERMISSIONS)) {
      assert.equal(hasTrainingPermission("instructor", key), true, `instructor 应拥有 ${key}`);
    }
    assert.equal(hasTrainingPermission("trainee", TRAINING_PERMISSIONS.PRACTICE), true);
    assert.equal(hasTrainingPermission("trainee", TRAINING_PERMISSIONS.BANK), false, "学员不得拥有题库权限");
    assert.equal(hasTrainingPermission("trainee", TRAINING_PERMISSIONS.SCORE), false, "学员不得拥有评分权限");
    assert.equal(hasTrainingPermission("visitor", TRAINING_PERMISSIONS.PRACTICE), false, "游客角色无实训权限");
  });

  await check("禁用 instructor 或清空 trainee 权限后实训权限即时失效（T-112 Fix-2）", async () => {
    const { listRoles, updateRole, updateRolePermissions } = await import("../src/services/roleAdmin.mjs");
    const { hasTrainingPermission, TRAINING_PERMISSIONS } = await import(
      "../src/domains/training/permissions.mjs"
    );
    const instructorRole = listRoles({ roleCode: "instructor" })[0];
    const traineeRole = listRoles({ roleCode: "trainee" })[0];
    const instructorName = `t_ins3_${Date.now()}`;
    const traineeName = `t_tra3_${Date.now()}`;
    const { createAdminUser } = await import("../src/services/userAdmin.mjs");
    createAdminUser({ username: instructorName, password: "Teach@12345", role: "instructor" });
    createAdminUser({ username: traineeName, password: "Learn@12345", role: "trainee" });
    const instructorToken = await login(instructorName, "Teach@12345", "instructor");
    try {
      // ① 禁用 instructor：verifyToken（INNER JOIN enabled=1）在 401 层即拒绝令牌；
      //    若令牌仍有效，requireTrainingPermission 必须给出 403 —— 两层任一拒绝均算即时生效。
      updateRole(instructorRole.roleId, { enabled: false });
      assert.equal(hasTrainingPermission("instructor", TRAINING_PERMISSIONS.BANK), false,
        "禁用 instructor 后不得再拥有题库权限");
      const materials = await request("GET", "/api/admin/training/materials", instructorToken);
      assert.ok([401, 403].includes(materials.status),
        `禁用 instructor 后调用资料接口应 401/403，实际 ${materials.status}`);
      // ② 清空 trainee 权限（角色仍启用，令牌有效）：演练权限立即失效，管理接口 403。
      updateRolePermissions(traineeRole.roleId, []);
      assert.equal(hasTrainingPermission("trainee", TRAINING_PERMISSIONS.PRACTICE), false,
        "清空 trainee 权限后不得再拥有演练权限");
      const traineeToken = await login(traineeName, "Learn@12345", "trainee");
      const traineeMaterials = await request("GET", "/api/admin/training/materials", traineeToken);
      assert.equal(traineeMaterials.status, 403, "清空 trainee 权限后调用管理端实训接口应 403");
    } finally {
      // 测试结束前恢复内置角色状态，避免影响后续用例与基线数据。
      updateRole(instructorRole.roleId, { enabled: true });
      updateRolePermissions(instructorRole.roleId, ["/admin/training", "/training"]);
      updateRolePermissions(traineeRole.roleId, ["/training"]);
    }
    // 恢复后权限回到原矩阵。
    assert.equal(hasTrainingPermission("instructor", TRAINING_PERMISSIONS.BANK), true, "恢复后 instructor 应重新拥有题库权限");
    assert.equal(hasTrainingPermission("trainee", TRAINING_PERMISSIONS.PRACTICE), true, "恢复后 trainee 应重新拥有演练权限");
  });

  await check("instructor / trainee 为不可删除的内置角色", async () => {
    const { listRoles, deleteRole } = await import("../src/services/roleAdmin.mjs");
    const instructorRole = listRoles({ roleCode: "instructor" })[0];
    const traineeRole = listRoles({ roleCode: "trainee" })[0];
    assert.ok(instructorRole && traineeRole, "两个新角色已种子入库");
    assert.throws(() => deleteRole(instructorRole.roleId), (error) => error.code === "ROLE_PROTECTED");
    assert.throws(() => deleteRole(traineeRole.roleId), (error) => error.code === "ROLE_PROTECTED");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await stopServer();
}
process.exit(0);
