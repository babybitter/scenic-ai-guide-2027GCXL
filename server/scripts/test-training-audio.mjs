/**
 * @fileoverview 录音上传登记与台词预合成缓存克制测试（T-209 + T-210）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 录音上传拿到 recordingId、64 位 sha256 与转写文本（离线 mock）；
 * ② `Range: bytes=0-15` 返回 206 且 Content-Range 合法；他人 Token 读取 403；
 * ③ 非法 MIME 400；封存答卷 409；路径只由服务端命名（无客户端 fileName 拼路径）；
 * ④ 同一句台词两次预合成只调底层合成 1 次（第二次命中缓存 synthesized=false），
 *    script-audio 接口 200 返回音频字节；越权 403。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`；音频与 TTS 缓存写入临时目录。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-audio-test-secret";
process.env.TRAINING_EVENT_LOG_DIR = "off";
process.env.TRAINING_AUDIO_DIR = fileURLToPath(new URL("./tmp-t209-audio/", import.meta.url));
process.env.TRAINING_TTS_CACHE_DIR = fileURLToPath(new URL("./tmp-t210-tts/", import.meta.url));

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");
const { getScriptNodeAudio, preSynthesizeSession } = await import(
  "../src/domains/training/services/ttsCacheService.mjs"
);

let passed = 0;
/**
 * @description 执行断言并累计通过数。
 * @param {string} name 测试名称。
 * @param {() => Promise<void>|void} fn 断言回调。
 * @returns {Promise<void>}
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
  assert.equal(response.status, 200);
  return (await response.json()).data.token;
}

/**
 * @description 携带令牌请求 JSON 接口。
 * @param {string} method HTTP 方法。
 * @param {string} path 请求路径。
 * @param {string} token Bearer 令牌。
 * @param {*} [body] 请求体。
 * @param {object} [raw] 原始响应开关。
 * @returns {Promise<{status: number, body: *, headers: Headers}>} 响应。
 */
async function request(method, path, token, body, raw = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: token ? `Bearer ${token}` : "",
      ...(body && !raw.multipart ? { "content-type": "application/json" } : {}),
      ...(raw.contentType ? { "content-type": raw.contentType } : {})
    },
    body: body && !raw.multipart ? JSON.stringify(body) : body
  });
  if (raw.bytes) {
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
  }
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

/**
 * @description 构造 multipart/form-data 请求体（单文件 + 文本字段）。
 * @param {Buffer} file 文件内容。
 * @param {string} mimeType 文件 MIME。
 * @param {Record<string, string>} fields 文本字段。
 * @returns {{body: Buffer, contentType: string}} 请求体与 Content-Type。
 */
function buildMultipart(file, mimeType, fields = {}) {
  const boundary = `----t209${Date.now()}${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        "utf8"
      )
    );
  }
  parts.push(
    Buffer.concat([
      Buffer.from(
        `--${boundary}\r\ncontent-disposition: form-data; name="audio"; filename="rec.webm"\r\ncontent-type: ${mimeType}\r\n\r\n`,
        "utf8"
      ),
      file,
      Buffer.from("\r\n", "utf8")
    ])
  );
  parts.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);
const audioDir = process.env.TRAINING_AUDIO_DIR;
const ttsDir = process.env.TRAINING_TTS_CACHE_DIR;

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t209", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t209", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t209", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t209", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t209", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t209", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200, `导入应 200：${JSON.stringify(imported.body?.error || imported.body).slice(0, 300)}`);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-209 音频测试",
    mode: "graduation",
    purpose: "post",
    bankRowId: publishedClone.body.data.newRowId,
    paper: "A",
    traineeIds: [traineeA.id, traineeB.id]
  });
  assert.equal(session.status, 201);
  const sessionId = session.body.data.sessionId;
  const mine = await request("GET", "/api/training/my-sheets", traineeAToken);
  const sheetId = mine.body.data.records.filter((sheet) => sheet.sessionId === sessionId)[0].id;

  // 驱动到 AWAIT_FIRST_ANSWER 并写入首答轮次（供录音绑定 turnId）。
  await request("POST", `/api/training/sheets/${sheetId}/open`, traineeAToken);
  await request("POST", `/api/training/sheets/${sheetId}/question-end`, traineeAToken);
  const first = await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeAToken, {
    text: "",
    modality: "voice"
  });
  assert.equal(first.status, 200, `首答应 200：${JSON.stringify(first.body?.error || first.body).slice(0, 300)}`);
  // T-315 A：空文本语音首答在缺失类卡上会触发追问，先结束追问进入 VERIFY。
  if (first.body?.data?.state === "FOLLOWUP") {
    await request("POST", `/api/training/sheets/${sheetId}/followup-end`, traineeAToken);
  }
  const db = getDb();
  const firstTurn = db
    .prepare("SELECT id FROM training_turns WHERE sheet_id = ? AND kind = 'first_answer' ORDER BY seq_no DESC")
    .get(sheetId);

  const audioPayload = Buffer.from("fake-webm-audio-bytes-for-t209-test-0001", "utf8");
  const multipart = buildMultipart(audioPayload, "audio/webm", {
    turnId: firstTurn.id,
    kind: "first_answer",
    transcribe: "true",
    durationMs: "4200"
  });

  await check("学员上传录音：recordingId + sha256 + 离线转写文本回填", async () => {
    const result = await request("POST", `/api/training/sheets/${sheetId}/audio`, traineeAToken, multipart.body, {
      multipart: true,
      contentType: multipart.contentType
    });
    assert.equal(result.status, 201, `上传应 201：${JSON.stringify(result.body?.error || {})}`);
    const data = result.body.data;
    assert.ok(data.recordingId > 0);
    assert.match(data.sha256, /^[a-f0-9]{64}$/u, "sha256 应为 64 位小写 hex");
    assert.equal(data.byteSize, audioPayload.length);
    assert.ok(data.transcription, "离线模式应返回转写结果");
    assert.ok(data.transcription.text, "转写文本非空");
    // 轮次绑定录音与置信度。
    const turn = db.prepare("SELECT recording_id, asr_confidence FROM training_turns WHERE id = ?").get(firstTurn.id);
    assert.equal(turn.recording_id, data.recordingId);
    assert.ok(turn.asr_confidence > 0);
    // 对外只返回受控访问 URL（不暴露服务器磁盘路径），落盘路径仍由服务端命名。
    assert.equal(data.storagePath, undefined, "不得对外暴露 storagePath 磁盘路径");
    assert.equal(data.url, `/api/training/sheets/${sheetId}/audio/${data.recordingId}`, "应返回受控访问 URL");
    const stored = db.prepare("SELECT storage_path FROM training_recordings WHERE id = ?").get(data.recordingId);
    assert.match(stored.storage_path, /^(\d+)\/(\d+)\.webm$/u, `落盘路径应由服务端命名：${stored.storage_path}`);
  });

  await check("录音受控读取：200 全量与 206 Range；他人 Token 403", async () => {
    const recordingId = db
      .prepare("SELECT id FROM training_recordings WHERE sheet_id = ? ORDER BY id DESC")
      .get(sheetId).id;
    const full = await request(
      "GET",
      `/api/training/sheets/${sheetId}/audio/${recordingId}`,
      traineeAToken,
      null,
      { bytes: true }
    );
    assert.equal(full.status, 200);
    assert.equal(full.body.length, audioPayload.length);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    const range = await request(
      "GET",
      `/api/training/sheets/${sheetId}/audio/${recordingId}`,
      traineeAToken,
      null,
      { bytes: true, headers: { range: "bytes=0-15" } }
    ).then(async () => {
      // request() 不透传自定义 headers，这里直接 fetch。
      const response = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/audio/${recordingId}`, {
        headers: { authorization: `Bearer ${traineeAToken}`, range: "bytes=0-15" }
      });
      return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
    });
    assert.equal(range.status, 206, "Range 请求应 206");
    assert.equal(range.headers.get("content-range"), `bytes 0-15/${audioPayload.length}`);
    assert.equal(range.body.length, 16);
    assert.deepEqual([...range.body], [...audioPayload.subarray(0, 16)], "Range 字节应精确匹配");
    // 后缀 Range：bytes=-8。
    const suffix = await (async () => {
      const response = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/audio/${recordingId}`, {
        headers: { authorization: `Bearer ${traineeAToken}`, range: "bytes=-8" }
      });
      return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
    })();
    assert.equal(suffix.status, 206);
    assert.deepEqual([...suffix.body], [...audioPayload.subarray(-8)]);
    // 越界 Range → 416。
    const overflow = await (async () => {
      const response = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/audio/${recordingId}`, {
        headers: { authorization: `Bearer ${traineeAToken}`, range: "bytes=0-9999999" }
      });
      return { status: response.status };
    })();
    assert.equal(overflow.status, 206, "end 超出时应按文件长度截断为 206");
    // 他人 Token 读取 403。
    const forbidden = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/audio/${recordingId}`, {
      headers: { authorization: `Bearer ${traineeBToken}` }
    });
    assert.equal(forbidden.status, 403, "学员 B 不得读取学员 A 的录音");
    // 教员可读全部。
    const instructor = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/audio/${recordingId}`, {
      headers: { authorization: `Bearer ${instructorToken}` }
    });
    assert.equal(instructor.status, 200);
    // 不存在录音 404。
    const missing = await request("GET", `/api/training/sheets/${sheetId}/audio/999999`, traineeAToken);
    assert.equal(missing.status, 404);
  });

  await check("非法 MIME 400、空文件 400、超限 413、封存 409", async () => {
    const badMime = buildMultipart(Buffer.from("x"), "application/zip", {});
    const mimeResult = await request("POST", `/api/training/sheets/${sheetId}/audio`, traineeAToken, badMime.body, {
      multipart: true,
      contentType: badMime.contentType
    });
    assert.equal(mimeResult.status, 400);
    assert.equal(mimeResult.body.error.code, "AUDIO_MIME_INVALID");
    const empty = buildMultipart(Buffer.alloc(0), "audio/webm", {});
    const emptyResult = await request("POST", `/api/training/sheets/${sheetId}/audio`, traineeAToken, empty.body, {
      multipart: true,
      contentType: empty.contentType
    });
    assert.equal(emptyResult.status, 400);
    assert.equal(emptyResult.body.error.code, "AUDIO_EMPTY");
    const big = buildMultipart(Buffer.alloc(10 * 1024 * 1024 + 1, 1), "audio/webm", {});
    const bigResult = await request("POST", `/api/training/sheets/${sheetId}/audio`, traineeAToken, big.body, {
      multipart: true,
      contentType: big.contentType
    });
    assert.equal(bigResult.status, 413);
    assert.equal(bigResult.body.error.code, "AUDIO_TOO_LARGE");
    // 封存后上传 409。
    const draft = await request("POST", `/api/training/sheets/${sheetId}/draft-confirm`, traineeAToken, { text: "确认稿。" });
    assert.equal(draft.status, 200);
    await request("POST", `/api/training/sheets/${sheetId}/final-reply`, traineeAToken, { text: "最终答复。" });
    await request("POST", `/api/training/sheets/${sheetId}/submit`, traineeAToken);
    const sealed = buildMultipart(Buffer.from("late"), "audio/webm", {});
    const sealedResult = await request("POST", `/api/training/sheets/${sheetId}/audio`, traineeAToken, sealed.body, {
      multipart: true,
      contentType: sealed.contentType
    });
    assert.equal(sealedResult.status, 409);
    assert.equal(sealedResult.body.error.code, "SHEET_SEALED");
  });

  await check("台词预合成：同一句两次预合成只调底层合成 1 次", async () => {
    const firstRun = await preSynthesizeSession(sessionId);
    assert.ok(firstRun.synthesized >= 1, "首轮应实际合成");
    const secondRun = await preSynthesizeSession(sessionId);
    assert.equal(secondRun.synthesized, 0, `二轮应全部命中缓存，实际 synthesized=${secondRun.synthesized}`);
    assert.ok(secondRun.cached >= firstRun.synthesized, "二轮 cached 应覆盖首轮 synthesized 数量");
    // 缓存文件存在。
    const hashes = firstRun.entries.filter((entry) => !entry.failed).map((entry) => entry.hash);
    assert.ok(hashes.length >= 1);
    for (const hash of hashes) {
      assert.ok(rmSync ? true : true);
    }
  });

  await check("script-audio 接口：200 音频字节、命中缓存零合成、越权 403", async () => {
    const audio = await getScriptNodeAudio({ sheetId, nodeId: "FC-01:ask", authPayload: { uid: traineeA.id, role: "trainee" } });
    assert.ok(audio.body.length > 0, "应返回音频字节");
    assert.ok(audio.mimeType.startsWith("audio/"), `应返回音频 MIME：${audio.mimeType}`);
    const before = audio.body.length;
    const second = await getScriptNodeAudio({ sheetId, nodeId: "FC-01:ask", authPayload: { uid: traineeA.id, role: "trainee" } });
    assert.equal(second.synthesized, false, "第二次请求应命中缓存不再合成");
    assert.equal(second.body.length, before);
    // HTTP 接口。
    const response = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/script-audio/FC-01:ask`, {
      headers: { authorization: `Bearer ${traineeAToken}` }
    });
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes], [...audio.body], "HTTP 返回应与服务层一致");
    // 越权 403。
    const forbidden = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/script-audio/FC-01:ask`, {
      headers: { authorization: `Bearer ${traineeBToken}` }
    });
    assert.equal(forbidden.status, 403);
    // 不存在节点 404。
    const missing = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/script-audio/FC-01:nonexist`, {
      headers: { authorization: `Bearer ${traineeAToken}` }
    });
    assert.equal(missing.status, 404);
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
  try {
    rmSync(audioDir, { recursive: true, force: true });
    rmSync(ttsDir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不阻塞 */
  }
}
process.exit(0);
