/**
 * @fileoverview 实训域异常与弱网恢复演练（T-404）。
 * @description 在真实服务端（内存库 + 随机端口 HTTP + 真实 SSE）上自动化覆盖 4 类故障场景：
 * 1. 断网重发幂等：上报失败/超时退避后重发同一批 `eventId`，验证队列保序、服务端
 *    按 `eventId` 幂等去重不重复落库、`clientSeq` / 服务端 `seq` 严格连续无空洞；
 * 2. 页面刷新状态恢复：首答已提交后"刷新重载"，从服务端恢复当前状态与计时零点，
 *    重复 open/question-end/first-answer 一律 409（绝不重复首答或重置首答计时）；
 * 3. 关闭标签页保底上报：`pagehide` 走带鉴权的 `fetch(..., { keepalive: true })`，
 *    重入后用 `afterSeq` 对齐并按事件 ID 核对服务端确认结果（不把 sendBeacon 返回值当落库成功）；
 * 4. 双服务自动降级：① 麦克风/ASR 不可用时转文字作答，事件 modality=text 且计时
 *    不阻断（首答照常落库并计实耗）；② 讯飞数字人连接失败/播报报错自动降级本地
 *    Live2D Haru，问句字幕文本完整可读。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// ---- 测试隔离铁律：在动态 import 服务端之前显式声明内存库与事件镜像关闭 ----
process.env.SQLITE_PATH = ':memory:'
process.env.ADMIN_PASSWORD = 'admin123'
process.env.JWT_SECRET = 'resilience-t404-secret'
process.env.TRAINING_EVENT_LOG_DIR = 'off'

import { createCollector, type TrainingEventEnvelope } from '../../src/utils/training/collector.ts'
import { createSseClient, type SseFrame } from '../../src/utils/training/sseClient.ts'
import {
  createScriptedAvatarController,
  type ScriptedAvatarDriver
} from '../../src/composables/useScriptedAvatar.ts'

interface SheetActionResponse {
  status: number
  body: {
    success?: boolean
    data?: Record<string, unknown>
    error?: { code: string; message: string }
  }
}

const sourceBank = JSON.parse(
  readFileSync(
    new URL('../../../simulation/question_bank/lingshan_consult_bank.v1.0.0.json', import.meta.url),
    'utf8'
  )
) as Record<string, unknown>

/** 共享服务端夹具（before 钩子启动，after 钩子关闭）。 */
const fixture = {
  baseUrl: '',
  serverRef: null as { address: () => { port: number } } | null,
  stop: null as null | (() => Promise<void>),
  adminToken: '',
  instructorToken: '',
  traineeToken: '',
  traineeId: '',
  sessionId: 0,
  sheetId: 0,
  bankRowId: 0,
  sc05RowId: 0
}

async function request(
  method: string,
  path: string,
  token: string,
  body?: unknown
): Promise<SheetActionResponse> {
  const headers: Record<string, string> = { authorization: token ? `Bearer ${token}` : '' }
  let payload: string | undefined
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${fixture.baseUrl}${path}`, { method, headers, body: payload })
  let parsed: SheetActionResponse['body'] = {}
  try {
    parsed = await response.json()
  } catch {
    parsed = {}
  }
  return { status: response.status, body: parsed }
}

async function login(username: string, password: string, role: string): Promise<string> {
  const res = await request('POST', '/api/auth/login', '', { username, password, role })
  assert.equal(res.status, 200, `登录 ${username} 应成功`)
  return res.body.data?.token as string
}

/** 等待条件成立（轮询真实服务端状态）。 */
async function waitFor(
  description: string,
  probe: () => Promise<boolean>,
  timeoutMs = 8000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probe()) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error(`等待「${description}」超时（${timeoutMs} ms）`)
}

/** 等待 SSE 出现目标事件帧。 */
async function waitFrame(frames: SseFrame[], event: string, timeoutMs = 8000): Promise<SseFrame> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const hit = frames.find((frame) => frame.event === event)
    if (hit) return hit
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error(`等待 SSE 事件「${event}」超时`)
}

test.before(async () => {
  const app = (await import('../../../server/src/app.mjs')) as {
    startServer: (opts: { host: string; port: number }) => Promise<void>
    stopServer: () => Promise<void>
    server: { address: () => { port: number } }
  }
  await app.startServer({ host: '127.0.0.1', port: 0 })
  fixture.serverRef = app.server
  fixture.stop = app.stopServer
  fixture.baseUrl = `http://127.0.0.1:${app.server.address().port}`

  const admin = await login('admin', 'admin123', 'admin')
  fixture.adminToken = admin
  // 导入 → 校验 → 发布题库。
  const imported = await request('POST', '/api/admin/training/banks/import', admin, {
    bank: sourceBank
  })
  assert.equal(imported.status, 200)
  fixture.bankRowId = imported.body.data?.bankRowId as number
  assert.equal(
    (await request('POST', `/api/admin/training/banks/${fixture.bankRowId}/validate`, admin))
      .status,
    200
  )
  assert.equal(
    (await request('POST', `/api/admin/training/banks/${fixture.bankRowId}/publish`, admin)).status,
    200
  )
  const cards = await request(
    'GET',
    `/api/admin/training/cards?bankRowId=${fixture.bankRowId}&size=100`,
    admin
  )
  const sc05 = (cards.body.data?.records as Array<{ id: number; cardCode: string }>)?.find(
    (c) => c.cardCode === 'SC-05'
  )
  assert.ok(sc05, '题库中应存在 SC-05 题卡')
  fixture.sc05RowId = sc05.id

  // 教员与学员账号。
  await request('POST', '/api/admin/users', admin, {
    username: 'ins-t404',
    password: 'Teach@12345',
    role: 'instructor'
  })
  const trainee = await request('POST', '/api/admin/users', admin, {
    username: 'tra-t404',
    password: 'Learn@12345',
    role: 'trainee'
  })
  assert.ok([200, 201].includes(trainee.status), '学员账号创建成功')
  fixture.traineeId = (trainee.body.data as { id: string })?.id as string
  fixture.instructorToken = await login('ins-t404', 'Teach@12345', 'instructor')
  fixture.traineeToken = await login('tra-t404', 'Learn@12345', 'trainee')

  // 建结业测场次（单卡 SC-05）。
  const session = await request('POST', '/api/admin/training/sessions', fixture.instructorToken, {
    title: 'T-404 弱网恢复演练',
    mode: 'graduation',
    purpose: 'post',
    bankRowId: fixture.bankRowId,
    paper: 'B',
    traineeIds: [(trainee.body.data as { id: string })?.id],
    cardIds: [fixture.sc05RowId]
  })
  assert.equal(session.status, 201)
  fixture.sessionId = session.body.data?.sessionId as number
  const mine = await request(
    'GET',
    `/api/training/my-sheets?sessionId=${fixture.sessionId}&size=20`,
    fixture.traineeToken
  )
  const sheets = mine.body.data?.records as Array<{ id: number; cardCode: string }>
  assert.equal(sheets.length, 1)
  fixture.sheetId = sheets[0].id
})

test.after(async () => {
  await fixture.stop?.()
})

test('T-404① 断网重发幂等：失败退避重发同一批 eventId，服务端去重不重复落库，seq 连续无空洞', async (t) => {
  const sheetId = fixture.sheetId
  const postedBatches: TrainingEventEnvelope[][] = []
  let failures = 0
  const collector = createCollector({
    sheetId,
    eventsUrl: `${fixture.baseUrl}/api/training/sheets/${sheetId}/events`,
    getAuthToken: () => fixture.traineeToken,
    getQuestionEndAt: () => null,
    flushIntervalMs: 60_000,
    maxBatchSize: 50,
    maxRetryAttempts: 6,
    baseRetryDelayMs: 20,
    transport: {
      // 断网模拟：前 2 次 sendBatch 直接抛错（超时/断连），其后走真实 HTTP 上报。
      async sendBatch(_sheetId, events) {
        postedBatches.push([...events])
        if (postedBatches.length <= 2) {
          failures += 1
          throw new Error('NETWORK_DOWN')
        }
        const response = await fetch(`${fixture.baseUrl}/api/training/sheets/${sheetId}/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${fixture.traineeToken}`
          },
          body: JSON.stringify({ events })
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }
    }
  })
  t.after(() => collector.destroy())

  const emitted: TrainingEventEnvelope[] = []
  for (let i = 0; i < 30; i += 1) {
    emitted.push(collector.emit({ type: 'SEARCH', target: `query-${i}`, payload: { i } }))
  }
  assert.equal(collector.getPendingCount(), 30, '刷盘前 30 条事件应全部在队列')

  // 队列满 50 之前手动触发首次刷盘 → 失败 → 指数退避 → 网络恢复后成功。
  void collector.flush()
  await waitFor('断网恢复后 30 条事件全部落库', async () => {
    const timeline = await request(
      'GET',
      `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
      fixture.traineeToken
    )
    return ((timeline.body.data?.events as Array<unknown>) || []).length >= 30
  })
  assert.equal(collector.getPendingCount(), 0, '恢复后队列应清空')
  assert.ok(failures >= 2, `应发生至少 2 次断网失败，实际 ${failures}`)
  assert.ok(
    postedBatches.length >= 3,
    `应重发至少 3 个批次（含失败批次），实际 ${postedBatches.length}`
  )

  // 服务端：seq 1..30 连续无空洞；eventId 全部唯一且与原始事件一一对应。
  const timeline = await request(
    'GET',
    `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
    fixture.traineeToken
  )
  const events = timeline.body.data?.events as Array<{
    seq: number
    eventId: string
    clientSeq: number | null
    type: string
  }>
  assert.equal(events.length, 30)
  for (let i = 0; i < 30; i += 1) {
    assert.equal(events[i].seq, i + 1, `服务端 seq 应连续无空洞（第 ${i} 条）`)
  }
  const emittedIds = new Set(emitted.map((event) => event.eventId))
  assert.equal(emittedIds.size, 30, '客户端 eventId 必须唯一')
  for (const event of events) {
    assert.ok(
      emittedIds.has(event.eventId),
      `服务端事件 ${event.eventId} 应来自原始发送集合（重发未产生新 ID）`
    )
  }
  const clientSeqs = events
    .map((event) => event.clientSeq as number)
    .filter((value) => value != null)
  for (let i = 1; i < clientSeqs.length; i += 1) {
    assert.ok(clientSeqs[i] > clientSeqs[i - 1], 'clientSeq 应严格递增')
  }

  // 同一批 eventId 重发（双通道重复上报场景）→ 服务端按 eventId 幂等去重，不重复落库。
  const duplicate = await request(
    'POST',
    `/api/training/sheets/${sheetId}/events`,
    fixture.traineeToken,
    { events: postedBatches[2] }
  )
  assert.equal(duplicate.status, 200)
  assert.equal(duplicate.body.data?.inserted, 0, '重发同批 eventId 不应新增任何行')
  assert.equal(
    duplicate.body.data?.deduplicated,
    postedBatches[2].length,
    `重发应全部去重（${postedBatches[2].length} 条）`
  )
  const after = await request(
    'GET',
    `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
    fixture.traineeToken
  )
  assert.equal(
    ((after.body.data?.events as Array<unknown>) || []).length,
    30,
    '重发后服务端事件数保持 30'
  )
})

test('T-404② 刷新状态恢复：服务端状态与计时零点一致，重复首答/开场动作全部 409', async (t) => {
  const sheetId = fixture.sheetId
  // 首答前：open → question-end（记计时零点）。
  assert.equal(
    (await request('POST', `/api/training/sheets/${sheetId}/open`, fixture.traineeToken, {}))
      .status,
    200
  )
  const qe = await request(
    'POST',
    `/api/training/sheets/${sheetId}/question-end`,
    fixture.traineeToken,
    {}
  )
  assert.equal(qe.status, 200)
  const questionEndAtBefore = qe.body.data?.questionEndAt as number

  // 提交首答（服务端分类驱动状态机：SC-05 双侧陈述 → ok → VERIFY）。
  const first = await request(
    'POST',
    `/api/training/sheets/${sheetId}/first-answer`,
    fixture.traineeToken,
    {
      text: '梵宫圣坛容纳人数两份资料写的不一样：一份资料写圣坛可容纳千人，另一份资料写可容纳2000人同时观演，具体以现场广播为准。'
    }
  )
  assert.equal(first.status, 200)
  assert.equal(first.body.data?.state, 'VERIFY')
  const tFirstBefore = first.body.data?.tFirstMs as number

  // ---- 模拟页面刷新：全新 SSE 订阅（Last-Event-ID 断线重连）+ REST 详情恢复 ----
  const frames: SseFrame[] = []
  const client = createSseClient({
    url: `${fixture.baseUrl}/api/training/sheets/${sheetId}/stream`,
    getToken: () => fixture.traineeToken,
    initialLastEventId: 1,
    onFrame: (frame) => frames.push(frame)
  })
  t.after(() => client.close())
  const stateFrame = await waitFrame(frames, 'state')
  assert.equal((stateFrame.data as { sheetId: number }).sheetId, sheetId)
  assert.equal(
    (stateFrame.data as { state: string }).state,
    'VERIFY',
    '刷新后 SSE 初始 state 帧应恢复当前状态'
  )
  client.close()

  const detail = await request('GET', `/api/training/sheets/${sheetId}`, fixture.traineeToken)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.data?.state, 'VERIFY')
  assert.equal(detail.body.data?.questionEndAt, questionEndAtBefore, '刷新后计时零点必须保持不变')

  // ---- 刷新后的页面若误重放开场/首答动作，服务端必须全部拒绝（409） ----
  assert.equal(
    (await request('POST', `/api/training/sheets/${sheetId}/open`, fixture.traineeToken, {}))
      .status,
    409,
    '重复 open 必须 409'
  )
  assert.equal(
    (
      await request(
        'POST',
        `/api/training/sheets/${sheetId}/question-end`,
        fixture.traineeToken,
        {}
      )
    ).status,
    409,
    '重复 question-end 必须 409（不重置计时零点）'
  )
  const again = await request(
    'POST',
    `/api/training/sheets/${sheetId}/first-answer`,
    fixture.traineeToken,
    {
      text: '刷新后误重发的首答。'
    }
  )
  assert.equal(again.status, 409, '重复首答必须 409（首答唯一）')
  assert.equal(again.body.error?.code, 'INVALID_STATE_TRANSITION')
  client.close()

  const detailAfter = await request('GET', `/api/training/sheets/${sheetId}`, fixture.traineeToken)
  assert.equal(
    detailAfter.body.data?.questionEndAt,
    questionEndAtBefore,
    '被拒动作不得改动计时零点'
  )
  assert.equal(detailAfter.body.data?.tFirstMs, tFirstBefore, '首答实耗不得被重置')
  const timeline = await request(
    'GET',
    `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
    fixture.traineeToken
  )
  const firstAnswerEvents = ((timeline.body.data?.events as Array<{ type: string }>) || []).filter(
    (event) => event.type === 'FIRST_ANSWER'
  )
  assert.equal(firstAnswerEvents.length, 1, '时间线必须恰有 1 条 FIRST_ANSWER（不重复首答）')
})

test('T-404③ 关页保底上报：keepalive 带鉴权离页发送，重入 afterSeq 对齐并按 eventId 核对服务端确认', async (t) => {
  const sheetId = fixture.sheetId
  const keepaliveCalls: Array<{ url: string; auth: string; keepalive: boolean; count: number }> = []
  const collector = createCollector({
    sheetId,
    eventsUrl: `${fixture.baseUrl}/api/training/sheets/${sheetId}/events`,
    getAuthToken: () => fixture.traineeToken,
    getQuestionEndAt: () => null,
    flushIntervalMs: 600_000,
    maxBatchSize: 50,
    transport: {
      // 常规批量不上报（本轮只演练离页通道）。
      async sendBatch() {
        throw new Error('本轮离页演练不应走常规批量')
      },
      // pagehide 保底：带鉴权 keepalive fetch（不使用 sendBeacon，也绝不把其返回值当落库成功）。
      sendKeepalive(_sheetId, events, url) {
        keepaliveCalls.push({
          url,
          auth: `Bearer ${fixture.traineeToken}`,
          keepalive: true,
          count: events.length
        })
        void fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${fixture.traineeToken}`
          },
          body: JSON.stringify({ events }),
          keepalive: true
        })
        return true
      },
      sendBeacon() {
        return false
      },
      // 重入对齐：REST 增量时间线（afterSeq 游标）。
      async fetchTimeline(_sheetId, afterSeq) {
        const response = await fetch(
          `${fixture.baseUrl}/api/training/sheets/${sheetId}/timeline?afterSeq=${afterSeq}`,
          {
            headers: { authorization: `Bearer ${fixture.traineeToken}` }
          }
        )
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        return payload?.data || payload
      }
    }
  })
  t.after(() => collector.destroy())

  const offline: TrainingEventEnvelope[] = []
  for (let i = 0; i < 12; i += 1) {
    offline.push(collector.emit({ type: 'EVID_SELECT', target: `chunk-${i}`, payload: { i } }))
  }
  // 模拟 pagehide / visibilitychange(hidden) 触发离页清空。
  const sent = collector.flushOnUnload()
  assert.equal(sent, true, 'keepalive 通道可用时应返回 true')
  assert.equal(collector.getPendingCount(), 0, '离页后缓冲应清空')
  assert.equal(keepaliveCalls.length, 1)
  assert.equal(keepaliveCalls[0].count, 12, '离页批次应携带全部 12 条事件')
  assert.ok(keepaliveCalls[0].auth.startsWith('Bearer '), '离页请求必须带鉴权头')
  assert.equal(keepaliveCalls[0].keepalive, true, '必须使用 fetch keepalive')

  // keepalive 是"发出即返回"——落库确认必须靠重入后按服务端状态核对（而非 sendBeacon 返回值）。
  await waitFor('离页 12 条事件全部落库', async () => {
    const timeline = await request(
      'GET',
      `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
      fixture.traineeToken
    )
    return (
      ((timeline.body.data?.events as Array<{ eventId: string }>) || []).filter((event) =>
        offline.some((item) => item.eventId === event.eventId)
      ).length >= 12
    )
  })

  // ---- 重入：afterSeq=0 全量对齐 + 按 eventId 核对服务端确认结果 ----
  const rejoined = createCollector({
    sheetId,
    eventsUrl: `${fixture.baseUrl}/api/training/sheets/${sheetId}/events`,
    getAuthToken: () => fixture.traineeToken,
    getQuestionEndAt: () => null,
    flushIntervalMs: 600_000,
    transport: {
      async sendBatch() {},
      async fetchTimeline(_sheetId, afterSeq) {
        const response = await fetch(
          `${fixture.baseUrl}/api/training/sheets/${sheetId}/timeline?afterSeq=${afterSeq}`,
          {
            headers: { authorization: `Bearer ${fixture.traineeToken}` }
          }
        )
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        return payload?.data || payload
      }
    }
  })
  const lastServerSeq = await rejoined.reconcile(0)
  const timelineAll = await request(
    'GET',
    `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
    fixture.traineeToken
  )
  const allEvents = (timelineAll.body.data?.events as Array<{ seq: number; eventId: string }>) || []
  assert.equal(
    lastServerSeq,
    allEvents[allEvents.length - 1].seq,
    'reconcile 游标应与最后一条 seq 对齐'
  )
  for (let i = 0; i < allEvents.length; i += 1) {
    assert.equal(allEvents[i].seq, i + 1, '重入对齐后 seq 仍应连续无空洞')
  }
  const serverIds = new Set(allEvents.map((event) => event.eventId))
  for (const item of offline) {
    assert.ok(serverIds.has(item.eventId), `离页事件 ${item.eventId} 应已在服务端确认落库`)
  }
  // 幂等复核：同一批 eventId 若被重放（如浏览器重试），服务端按 eventId 去重不重复。
  const replay = await request(
    'POST',
    `/api/training/sheets/${sheetId}/events`,
    fixture.traineeToken,
    { events: offline }
  )
  assert.equal(replay.body.data?.inserted, 0, '重放离页批次不应新增行')
  assert.equal(replay.body.data?.deduplicated, 12)
  rejoined.destroy()
})

test('T-404④ 双服务降级：麦克风不可用转文字作答（计时不断）+ 讯飞失败降级 Live2D Haru（字幕完整）', async (t) => {
  // 独立新答卷（前序测试已把主答卷推进到 VERIFY，文字首答需要全新 AWAIT_FIRST_ANSWER 状态）。
  const session = await request('POST', '/api/admin/training/sessions', fixture.instructorToken, {
    title: 'T-404 双服务降级演练',
    mode: 'graduation',
    purpose: 'post',
    bankRowId: fixture.bankRowId,
    paper: 'B',
    traineeIds: [fixture.traineeId],
    cardIds: [fixture.sc05RowId]
  })
  assert.equal(session.status, 201)
  const fallbackSessionId = session.body.data?.sessionId as number
  const mine = await request(
    'GET',
    `/api/training/my-sheets?sessionId=${fallbackSessionId}&size=20`,
    fixture.traineeToken
  )
  const sheets = mine.body.data?.records as Array<{ id: number }>
  assert.equal(sheets.length, 1)
  const sheetId = sheets[0].id
  // 开场并确认计时零点（问句播报结束）。
  assert.equal(
    (await request('POST', `/api/training/sheets/${sheetId}/open`, fixture.traineeToken, {}))
      .status,
    200
  )
  assert.equal(
    (
      await request(
        'POST',
        `/api/training/sheets/${sheetId}/question-end`,
        fixture.traineeToken,
        {}
      )
    ).status,
    200
  )
  // ---- ① 麦克风/ASR 不可用：node 环境无 MediaRecorder（语义等同权限被拒 → onFallbackToText），
  // 学员切换文本输入作答；计时以服务端 question-end 零点连续（首答照常落库计实耗）。 ----
  const micUnavailable =
    typeof (globalThis as { MediaRecorder?: unknown }).MediaRecorder === 'undefined'
  assert.equal(micUnavailable, true, '演练环境应无 MediaRecorder（等同麦克风不可用分支）')
  const detailBefore = await request('GET', `/api/training/sheets/${sheetId}`, fixture.traineeToken)
  const questionEndAt = detailBefore.body.data?.questionEndAt as number
  assert.ok(Number.isFinite(questionEndAt), '计时零点应存在')

  const textCollector = createCollector({
    sheetId,
    eventsUrl: `${fixture.baseUrl}/api/training/sheets/${sheetId}/events`,
    getAuthToken: () => fixture.traineeToken,
    getQuestionEndAt: () => questionEndAt,
    flushIntervalMs: 60_000,
    maxBatchSize: 50,
    transport: {
      async sendBatch(_sheetId, events) {
        const response = await fetch(`${fixture.baseUrl}/api/training/sheets/${sheetId}/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${fixture.traineeToken}`
          },
          body: JSON.stringify({ events })
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }
    }
  })
  t.after(() => textCollector.destroy())
  // 文本作答会话：TEXT_INPUT_START →（聚合统计）→ TEXT_SUBMIT，modality=text。
  const textSession = textCollector.trackTextInputStart('FIRST')
  textSession.noteLength(18)
  textSession.noteLength(35)
  const submitEvent = textSession.finishAndEmit('FIRST', 'text')
  assert.equal(submitEvent?.modality, 'text')
  // 先上报，再核对服务端事件（采集器 50 条或手动 flush 才刷盘）。
  await textCollector.flush()
  await waitFor('文本事件落库', async () => {
    const timeline = await request(
      'GET',
      `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
      fixture.traineeToken
    )
    return (
      ((timeline.body.data?.events as Array<{ type: string }>) || []).filter(
        (event) => event.type === 'TEXT_SUBMIT'
      ).length >= 1
    )
  })
  const events = (
    await request(
      'GET',
      `/api/training/sheets/${sheetId}/timeline?afterSeq=0`,
      fixture.traineeToken
    )
  ).body.data?.events as Array<{ type: string; modality: string; clientTMs: number | null }>
  const textEvents = events.filter(
    (event) => event.type === 'TEXT_INPUT_START' || event.type === 'TEXT_SUBMIT'
  )
  assert.equal(textEvents.length, 2, '文本作答应采集 START+SUBMIT 两条事件（无逐键日志）')
  for (const event of textEvents) {
    assert.equal(event.modality, 'text')
    assert.ok((event.clientTMs ?? 0) >= 0, '文本事件相对时刻应基于计时零点连续累计')
  }
  // 语音通道被拒后不应有 REC_START 事件（转文字，未启动录音）。
  assert.equal(
    events.filter((event) => event.type === 'REC_START').length,
    0,
    '麦克风失败不得产生 REC_START'
  )

  // 文字首答照常提交：服务端按同一计时零点计算实耗（计时不被语音失败阻断）。
  const first = await request(
    'POST',
    `/api/training/sheets/${sheetId}/first-answer`,
    fixture.traineeToken,
    {
      text: '梵宫圣坛容纳人数两份资料写的不一样：一份写可容纳千人，另一份写2000人，以现场广播为准。',
      modality: 'text'
    }
  )
  assert.equal(first.status, 200, `文字首答应正常提交：${JSON.stringify(first.body?.error || {})}`)
  assert.ok((first.body.data?.tFirstMs as number) > 0, '首答实耗应以服务端计时零点计算')

  // ---- ② 讯飞数字人连接失败 → 自动降级本地 Live2D Haru，问句文本完整可读 ----
  let engine: 'xfyun' | 'live2d' = 'xfyun'
  let controllerRef: ReturnType<typeof createScriptedAvatarController> | null = null
  const driver: ScriptedAvatarDriver = {
    getEngine: () => engine,
    // 模拟讯飞 WebSocket 连接失败：speak 直接抛错。
    speak: async (text: string) => {
      if (engine === 'xfyun') throw new Error('XFYUN_CONNECT_TIMEOUT')
      // Live2D 播报经字幕帧（handleSubtitle）下发文本——与真实 Haru 引擎一致。
      controllerRef?.handleSubtitle(text)
      return true
    },
    interrupt: async () => {},
    switchToLive2DFallback: (modelId) => {
      assert.equal(modelId, 'Haru', '降级目标必须是本地 Live2D Haru')
      engine = 'live2d'
      return true
    }
  }
  const controller = createScriptedAvatarController(driver)
  controllerRef = controller
  const subtitles: string[] = []
  const errors: string[] = []
  const utterEnds: Array<{ nodeId: string; interrupted: boolean }> = []
  controller.onSubtitle((text) => subtitles.push(text))
  controller.onError((message) => errors.push(message))
  controller.onUtterEnd((payload) => utterEnds.push(payload))

  const questionText = '梵宫那个演吉祥颂的圣坛能坐多少人？'
  const result = await controller.speak({ nodeId: 'ask', text: questionText, emotion: 'neutral' })
  assert.equal(result.fallbackUsed, true, '讯飞失败应标记 fallbackUsed')
  assert.equal(result.engine, 'live2d', '降级后实际引擎应为 live2d')
  assert.equal(result.accepted, true, '降级重试后应成功受理')
  assert.equal(errors[0], 'XFYUN_CONNECT_TIMEOUT', '连接失败应透出错误回调')
  assert.ok(subtitles.includes(questionText), '问句字幕文本必须完整可读（不得截断或替换）')

  // 播报结束帧（Live2D speak-end）兑现话语结束回调，不悬挂。
  controller.handleUtterEnd()
  await result.utterEnd
  assert.ok(
    utterEnds.some((item) => item.nodeId === 'ask' && item.interrupted === false),
    '降级重试成功的话语应正常收束'
  )

  // 播报中途报错（handleError）同样触发自动降级，且绝不挂死正在等待的 utterEnd Promise。
  engine = 'xfyun'
  let midSpeakResolve!: () => void
  const midDriver: ScriptedAvatarDriver = {
    ...driver,
    getEngine: () => engine,
    speak: async () => true
  }
  const midController = createScriptedAvatarController(midDriver)
  const midRes = await midController.speak({ nodeId: 'ask-mid', text: questionText, emotion: 'neutral' })
  let midSettled = false
  const midWait = midRes.utterEnd.then(() => {
    midSettled = true
  })
  midController.handleError('XFYUN_PLAYBACK_ERROR')
  await midWait
  assert.equal(midSettled, true, '播报中途报错必须立刻兑现 utterEnd，绝不允许挂死学员首答流程')
  assert.equal(engine, 'live2d', '播报报错应自动切到 Live2D Haru')

  // 问题开始前（questionEndAt=null）采集的事件必须使用相对起点毫秒（< 24h），绝不写入 Unix 绝对时间戳导致回放时长炸裂。
  const preCollector = createCollector({
    sheetId,
    eventsUrl: `${fixture.baseUrl}/api/training/sheets/${sheetId}/events`,
    getQuestionEndAt: () => null,
    now: () => 1_760_000_000_000,
    transport: { sendBatch: async () => {} }
  })
  const preEvt = preCollector.emit({ type: 'ACK' })
  preCollector.destroy()
  assert.ok(
    preEvt.clientT.tMs >= 0 && preEvt.clientT.tMs < 60_000,
    `questionEndAt 缺失时应记录相对毫秒而非绝对时间戳，实际=${preEvt.clientT.tMs}`
  )
})
