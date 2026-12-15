/**
 * @fileoverview 实训 SSE 双频道与断线补发克制测试（T-208）。
 * @description 在内存库 + 随机端口 HTTP 服务上验证：
 * ① 2 个并发 SSE 客户端订阅同一答卷均收到新事件（log 帧、id 为事件 seq）；
 * ② 断线后带 Last-Event-ID 重连补发缺失事件且不重复；
 * ③ 越权订阅（学员 B 订学员 A 的答卷）返回 403；
 * ④ 游标早于环形缓冲起点时发 event: resync；
 * ⑤ app.mjs streamChat 经抽离的 http/sse.mjs 仍正常工作（导览流零回归）。
 *
 * 运行前必须显式 `SQLITE_PATH=":memory:"`；心跳间隔由 TRAINING_SSE_HEARTBEAT_MS 压短。
 */
process.env.SQLITE_PATH = ":memory:";
process.env.ADMIN_PASSWORD = "admin123";
process.env.JWT_SECRET = "training-sse-test-secret";
process.env.TRAINING_SSE_HEARTBEAT_MS = "300";
process.env.TRAINING_EVENT_LOG_DIR = "off";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { startServer, stopServer, server } = await import("../src/app.mjs");
const { createAdminUser } = await import("../src/services/userAdmin.mjs");
const { getDb } = await import("../src/db/database.mjs");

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
 * @returns {Promise<{status: number, body: *}>} 响应。
 */
async function request(method, path, token, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: token ? `Bearer ${token}` : "",
      ...(body ? { "content-type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

/**
 * @description 建立 SSE 流式读取器：按帧解析 id/event/data，支持中途断开。
 * @param {string} url SSE 地址。
 * @param {Record<string, string>} headers 请求头。
 * @returns {{reader: AsyncGenerator<{id: number|null, event: string, data: *}>,
 *   abort: () => void, close: () => Promise<void>}} 流读取器。
 */
function openSseReader(url, headers) {
  const controller = new AbortController();
  /** @type {{id: number|null, event: string, data: *}[]} */
  const queue = [];
  let release = null;
  let closed = false;
  (async () => {
    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (response.status !== 200) {
        queue.push({ id: null, event: `__http_${response.status}`, data: null });
        closed = true;
        if (release) release();
        return;
      }
      let buffer = "";
      const decoder = new TextDecoder();
      // 用 getReader() 读循环（for-await 在多路并发流下会被 undici 饿死）。
      const bodyReader = response.body.getReader();
      while (true) {
        const { value, done } = await bodyReader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const rawFrame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let id = null;
          let event = "message";
          let data = null;
          for (const line of rawFrame.split("\n")) {
            if (line.startsWith("id:")) id = Number(line.slice(3).trim());
            else if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data = JSON.parse(line.slice(5).trim());
          }
          queue.push({ id, event, data });
          boundary = buffer.indexOf("\n\n");
        }
        if (release) {
          const currentRelease = release;
          release = null;
          currentRelease();
        }
      }
    } catch {
      /* 中断即客户端断开 */
    } finally {
      closed = true;
      if (release) release();
    }
  })();
  return {
    /**
     * @description 读取下一帧。
     * @returns {Promise<{id: number|null, event: string, data: *}|null>} 帧；连接关闭后为 null。
     */
    async reader() {
      while (true) {
        if (queue.length > 0) return queue.shift();
        if (closed) return null;
        await new Promise((resolveWait) => { release = resolveWait; });
      }
    },
    abort: () => controller.abort(),
    close: async () => {
      // 同步 abort 即断流；不可 await once(signal,'abort')——abort 先于注册触发会死锁。
      controller.abort();
    },
    /**
     * @description 读取下一帧并跳过 ping/state/心跳帧，直到目标事件出现。
     * @param {string} wantedEvent 目标事件名。
     * @param {number} [maxFrames=40] 最多扫描帧数（防止死等）。
     * @returns {Promise<{id: number|null, event: string, data: *}|null>} 目标帧。
     */
    async until(wantedEvent, maxFrames = 40) {
      for (let scanned = 0; scanned < maxFrames; scanned += 1) {
        const frame = await this.reader();
        if (!frame) return null;
        if (frame.event === wantedEvent) return frame;
      }
      return null;
    }
  };
}

const sourceBank = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json", import.meta.url)), "utf8")
);

await startServer({ host: "127.0.0.1", port: 0 });
const baseUrl = `http://127.0.0.1:${server.address().port}`;
createAdminUser({ username: "ins-t208", password: "Teach@12345", role: "instructor" });
const traineeA = createAdminUser({ username: "traA-t208", password: "Learn@12345", role: "trainee" });
const traineeB = createAdminUser({ username: "traB-t208", password: "Learn@12345", role: "trainee" });

try {
  const adminToken = await login("admin", "admin123", "admin");
  const instructorToken = await login("ins-t208", "Teach@12345", "instructor");
  const traineeAToken = await login("traA-t208", "Learn@12345", "trainee");
  const traineeBToken = await login("traB-t208", "Learn@12345", "trainee");

  const imported = await request("POST", "/api/admin/training/banks/import", adminToken, { bank: sourceBank });
  assert.equal(imported.status, 200);
  const publishedClone = await request("POST", `/api/admin/training/banks/${imported.body.data.bankRowId}/clone`, adminToken, { nextVersion: "1.0.1" });
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/validate`, adminToken);
  await request("POST", `/api/admin/training/banks/${publishedClone.body.data.newRowId}/publish`, adminToken);
  const session = await request("POST", "/api/admin/training/sessions", instructorToken, {
    title: "T-208 SSE 测试",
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

  await check("越权订阅（学员 B 订学员 A 答卷）返回 403", async () => {
    const response = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/stream`, {
      headers: { authorization: `Bearer ${traineeBToken}` }
    });
    assert.equal(response.status, 403);
    // 学员本人可订阅。
    const own = await fetch(`${baseUrl}/api/training/sheets/${sheetId}/stream`, {
      headers: { authorization: `Bearer ${traineeAToken}` }
    });
    assert.equal(own.status, 200);
    assert.ok((own.headers.get("content-type") || "").includes("text/event-stream"));
    const reader = own.body.getReader();
    await reader.cancel();
  });

  await check("2 个并发客户端订阅同一答卷均收到新事件 log 帧", async () => {
    const clientA = openSseReader(`${baseUrl}/api/training/sheets/${sheetId}/stream`, {
      authorization: `Bearer ${traineeAToken}`
    });
    const clientB = openSseReader(`${baseUrl}/api/training/sheets/${sheetId}/stream`, {
      authorization: `Bearer ${traineeAToken}`
    });
    // 首帧为初始 state。
    const initialA = await clientA.reader();
    assert.equal(initialA.event, "state");
    const initialB = await clientB.reader();
    assert.equal(initialB.event, "state");
    // 上报 3 条事件。
    const batch = Array.from({ length: 3 }, (_, index) => ({
      eventId: `evt-sse-${index + 1}`,
      type: "SEARCH",
      actor: "trainee",
      modality: "none",
      target: `词${index + 1}`
    }));
    const posted = await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events: batch });
    assert.equal(posted.status, 200);
    const framesA = [await clientA.reader(), await clientA.reader(), await clientA.reader()];
    const framesB = [await clientB.reader(), await clientB.reader(), await clientB.reader()];
    for (const [index, frame] of framesA.entries()) {
      assert.equal(frame.event, "log", `客户端 A 第 ${index + 1} 帧应为 log`);
      assert.equal(frame.id, index + 1, "log 帧 id 应为事件 seq");
      assert.equal(frame.data.seq, index + 1);
    }
    for (const [index, frame] of framesB.entries()) {
      assert.equal(frame.event, "log");
      assert.equal(frame.data.seq, index + 1, "客户端 B 应收到相同事件且不重复");
    }
    await clientA.close();
    await clientB.close();
  });

  await check("断线重连带 Last-Event-ID 补发缺失事件且不重复", async () => {
    // 客户端先收到 seq 1..2 后断开。
    const first = openSseReader(`${baseUrl}/api/training/sheets/${sheetId}/stream`, {
      authorization: `Bearer ${traineeAToken}`
    });
    await first.reader();
    await first.reader();
    await first.close();
    // 再上报 2 条（seq 4、5）。
    await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, {
      events: [
        { eventId: "evt-sse-4", type: "MAT_OPEN", actor: "trainee", modality: "none", target: "A" },
        { eventId: "evt-sse-5", type: "EVID_SELECT", actor: "trainee", modality: "none", target: "chunk_x" }
      ]
    });
    // 重连：Last-Event-ID=3 → 仅补发 4、5。
    const reconnected = openSseReader(`${baseUrl}/api/training/sheets/${sheetId}/stream?afterSeq=3`, {
      authorization: `Bearer ${traineeAToken}`,
      "last-event-id": "3"
    });
    const initial = await reconnected.reader();
    assert.equal(initial.event, "state");
    const seqs = [];
    while (seqs.length < 2) {
      const frame = await reconnected.reader();
      if (frame.event === "log") seqs.push(frame.data.seq);
    }
    assert.deepEqual(seqs, [4, 5], "应恰好补发 seq 4、5（不丢不重）");
    await reconnected.close();
  });

  await check("会话频道只广播 state/key-event/control 且教员可订阅", async () => {
    const monitor = openSseReader(`${baseUrl}/api/admin/training/sessions/${sessionId}/stream`, {
      authorization: `Bearer ${instructorToken}`
    });
    const initial = await monitor.reader();
    assert.equal(initial.event, "state");
    assert.equal(initial.data.sessionId, sessionId);
    // 学员触发关键事件（首答）：先把答卷驱动到 AWAIT_FIRST_ANSWER。
    await request("POST", `/api/training/sheets/${sheetId}/open`, traineeAToken);
    await request("POST", `/api/training/sheets/${sheetId}/question-end`, traineeAToken);
    await request("POST", `/api/training/sheets/${sheetId}/first-answer`, traineeAToken, { text: "通高88米。" });
    const keyFrame = await monitor.until("key-event");
    assert.ok(keyFrame, "会话频道应收到首答关键事件（跳过 state/ping 帧）");
    assert.equal(keyFrame.data.type, "FIRST_ANSWER");
    // 教员控制 → control 帧。
    const control = await request("POST", `/api/training/sheets/${sheetId}/control`, instructorToken, { action: "pause" });
    assert.equal(control.status, 200);
    const controlFrame = await monitor.until("control");
    assert.ok(controlFrame, "会话频道应收到教员控制帧");
    assert.equal(controlFrame.data.control, "pause");
    // 学员订阅会话频道 → 403。
    const forbidden = await fetch(`${baseUrl}/api/admin/training/sessions/${sessionId}/stream`, {
      headers: { authorization: `Bearer ${traineeAToken}` }
    });
    assert.equal(forbidden.status, 403);
    await monitor.close();
  });

  await check("游标早于环形缓冲起点时发 event: resync", async () => {
    // 灌入 205 条事件使缓冲（200 条）裁剪掉最早 5 条。
    for (let part = 0; part < 3; part += 1) {
      const events = Array.from({ length: part === 2 ? 5 : 100 }, (_, index) => ({
        eventId: `evt-flood-${part}-${index}`,
        type: "IDLE_15S",
        actor: "trainee",
        modality: "none",
        target: "idle"
      }));
      await request("POST", `/api/training/sheets/${sheetId}/events`, traineeAToken, { events });
    }
    const client = openSseReader(`${baseUrl}/api/training/sheets/${sheetId}/stream?afterSeq=3`, {
      authorization: `Bearer ${traineeAToken}`
    });
    const initial = await client.reader();
    assert.equal(initial.event, "state");
    const resync = await client.reader();
    assert.equal(resync.event, "resync", "游标 3 早于缓冲起点(约 11)应触发 resync");
    assert.equal(resync.data.reason, "buffer_exceeded");
    // T-213 Fix-6：bufferStartSeq 取首个数字 seq（state 等无 id 帧不得挤占缓冲游标）。
    assert.ok(Number.isInteger(resync.data.bufferStartSeq) && resync.data.bufferStartSeq >= 10,
      `bufferStartSeq 应为首个事件 seq，实际 ${resync.data.bufferStartSeq}`);
    await client.close();
  });

  await check("无 id 的 state/score 帧不进入环形缓冲（T-213 Fix-6）", async () => {
    const { publish, getRingBufferAfter, clearChannel } = await import(
      "../src/domains/training/services/eventBroker.mjs"
    );
    const channel = "sheet:999999901";
    publish(channel, { id: null, event: "state", data: { state: "ANSWERING" } });
    publish(channel, { id: 7, event: "log", data: { seq: 7 } });
    publish(channel, { id: null, event: "score", data: { totalScore: 8 } });
    publish(channel, { id: 9, event: "log", data: { seq: 9 } });
    const after5 = getRingBufferAfter(channel, 5);
    assert.equal(after5.bufferStartSeq, 7, "缓冲起点应为首个数字 seq");
    assert.deepEqual(after5.frames.map((frame) => frame.id), [7, 9], "仅带数字 seq 的事件帧进入缓冲");
    const after8 = getRingBufferAfter(channel, 8);
    assert.deepEqual(after8.frames.map((frame) => frame.id), [9]);
    clearChannel(channel);
    assert.equal(getRingBufferAfter(channel, 0).hasBuffer, false, "清理后缓冲为空");
  });

  await check("抽离后的 streamChat 仍正常输出导览问答流（零回归）", async () => {
    const response = await fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "灵山大佛在哪里？", sessionId: "sse-regression" })
    });
    assert.equal(response.status, 200);
    assert.ok((response.headers.get("content-type") || "").includes("text/event-stream"), "抽离后响应头保持一致");
    const text = await response.text();
    assert.ok(text.includes("event: delta"), "应包含 delta 帧");
    assert.ok(text.includes("event: done"), "应包含 done 帧");
  });

  console.log(`${passed}/${passed} passed`);
} finally {
  // 断言失败时仍可能有 SSE 连接存活，stopServer 会等连接关闭 —— 用竞速超时避免挂起吞错。
  await Promise.race([stopServer(), new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
}
process.exit(0);
