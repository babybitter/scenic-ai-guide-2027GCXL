# 第五阶段云端联调与凭证保护

2026-12-18 · [开发方案](phase5-development-plan.md) · [交接与回归](phase5-context-handoff.md) · [任务 T-508 至 T-512](实训考核开发任务清单.md#t-508) · [云端配置与实测台账](phase5-digital-human-setup.md)

> **2026-12-18 实测已更新**：DeepSeek、讯飞语音合成（TTS）、讯飞流式听写（ASR 合成回送）及工创赛讯飞云端数字人（`APPID: 8f352acd` / `接口服务 ID: 391936047187103744` / `Sophia 201350001` 等 4 款已授权形象）均已在隔离环境与真实浏览器中实测通过。长期密钥已全部移出前端与 Electron，仅存于服务端本地受忽略配置；详细实测指标与 1 路并发/真机复核事项见 [云端配置与实测台账](phase5-digital-human-setup.md#4-四项云端服务脱敏实测台账2026-12-18)。

<a id="inventory"></a>

## 1. 已核对的本地材料

材料位于仓库上一级的 `工创赛-数字人env` 目录。文本只核对字段与文档链接，四张截图只在本机识别产品和字段标签。原件均留在原位置。不要提交附件、粘贴截图、打印配置内容或把所有文件作为环境文件批量加载。

| 材料 | 可以确认 | 真实接入前需核实 |
| --- | --- | --- |
| `DeepSeekAPIKEY.txt` | 有 API Key 条目及 DeepSeek 文档入口 | 账户余额、可用模型、限流和首次非缓存回答 |
| `超拟人交互API鉴权.txt`、同名产品截图 | 有 AppID、APIKey、APISecret 标签 | 核实所属应用和授权产品。超拟人交互、语音听写、在线合成、虚拟人形象分别验证，不能从一组三字段推断四项都获授权 |
| `语音听写.png`、`在线语音合成.png` | 含应用、鉴权及服务信息 | 分别对照控制台核对流式听写、合成发音人、并发、有效期和可用额度 |
| `在线语音合成鉴权.txt`、`在线语音合成API文档.txt` | 前者只有单项未标明用途的值，后者指向讯飞在线语音合成文档 | 未确认归属前不将单项值猜填到 Key 或 Secret，不混用不同应用的字段 |
| 另一张虚拟人控制台截图 | 有虚拟人、形象、资源和授权相关信息 | 核对互动虚拟人 Web SDK 权限、应用与形象、音色匹配、场景要求、并发和到期情况。静态截图不能证明能建立实时视频流 |

仓库 `server/.env` 已被 Git 忽略。本次仅检查开关和是否填写。文件中 `DEMO_MODE=true`，`LLM_PROVIDER`、`ASR_PROVIDER`、`TTS_PROVIDER` 均为 `mock`。模型密钥、讯飞通用三项、虚拟人专用三项为空。形象、音色和会话密钥有配置项，未验证真实有效性或强度。该结论不代表已启动进程、同级部署副本或外部服务器的实际状态。

## 2. 最小配置与安全改造顺序

| 服务 | 当前代码读取的服务端变量 | 接入与判断 |
| --- | --- | --- |
| DeepSeek 问答 | `LLM_PROVIDER=openai`、`LLM_BASE_URL=https://api.deepseek.com`、`LLM_MODEL`、`LLM_API_KEY`、`LLM_TIMEOUT_MS`、`LLM_MAX_RETRIES` | `llm.mjs` 用 `openai` 选择兼容适配器并拼接 `/chat/completions`。本版直接填 `deepseek` 会落入模拟分支。可先核验 `deepseek-flash`，以账号实测为准。[DeepSeek 首次调用](https://api-docs.deepseek.com/zh-cn/) |
| 讯飞语音识别 | `ASR_PROVIDER=xfyun`、`XFYUN_APP_ID`、`XFYUN_API_KEY`、`XFYUN_API_SECRET`、`XFYUN_ASR_HOST`、`XFYUN_ASR_PATH`、`XFYUN_ASR_TIMEOUT_MS` | 现有 `voice.mjs` 使用流式听写。需验证真实音频和 `provider=xfyun`，仅传现成文字会返回 `provided-transcript`。[流式听写说明](https://www.xfyun.cn/doc/asr/voicedictation/API.html) |
| 讯飞语音合成 | `TTS_PROVIDER=xfyun`、上述通用三项、`XFYUN_TTS_VOICE`，可核对 `XFYUN_TTS_HOST`、`XFYUN_TTS_PATH`、`XFYUN_TTS_TIMEOUT_MS` | 校验返回渠道、非空音频、可听内容和实际音色。`ASR_API_KEY`、`TTS_API_KEY` 两个通用占位值无法替代讯飞签名三项。[在线合成说明](https://www.xfyun.cn/doc/tts/online_tts/API.html) |
| 讯飞云端数字人 | `XFYUN_AVATAR_APP_ID`、`XFYUN_AVATAR_API_KEY`、`XFYUN_AVATAR_API_SECRET`、`XFYUN_AVATAR_SERVER_URL`、按需设置 `XFYUN_AVATAR_SCENE_ID` 和 `XFYUN_AVATAR_SCENE_VERSION` | `config.mjs` 逐项回退通用凭证，要避免混配。`DEFAULT_AVATAR_ID`、`DEFAULT_AVATAR_VCN` 用于初始种子，已有库以当前启用的 `digital_human_configs` 为准。核对实际交付版本，[官方虚拟人 Web SDK 指南](https://www.xfyun.cn/doc/tts/virtual_human/Web-SDK.html)与仓内 SDK 的 API 以各自版本为准 |
| 本机短期会话 | `XFYUN_AVATAR_SESSION_SECRET`、`XFYUN_AVATAR_SESSION_TTL_SECONDS` | 使用独立随机密钥，依[原接入说明](xfyun-digital-human-integration.md)至少 32 个字符。代码把票据有效期限制在 30–300 秒，默认 180 秒。它与实训一次性演示票据是两套机制 |

**先隔离长期密钥。** `server/src/config.mjs` 读取 `CONFIG_ENV_FILE` 指定文件，未指定时读当前工作目录的 `.env`。已有进程变量优先，空值也会覆盖文件。后续建议在仓库外准备专用的服务端联调文件，限制读取权限，只在后端独立进程指定其路径。不要把凭证写进命令历史、前端构建终端、全局环境或提交的样例。原始说明文件不是能直接加载的 dotenv 配置。

1. **Web 和桌面**　`web/vite.config.ts` 当前允许 `XFYUN_` 前缀，`useXfAvatar.ts` 仍读前端环境和桌面 `getAvatarCredentials`。先收窄前缀、移除长密钥读取和明文桥接，调整 `desktop/main.mjs`、`preload.cjs`、运行配置与包校验中要求携带凭证的旧逻辑。验证构建包、源码映射、安装包解包目录和日志不含长期密钥。旧桌面打包说明不能直接套用。
2. **复用短期签名**　`POST /api/digital-human/web/session` 选择已启用的在线讯飞配置，`GET /api/digital-human/web/bootstrap` 支持以短期票据作 Bearer 鉴权。新 Web 调用优先使用请求头，避免与登录令牌混淆。将返回的 `apiInfo.signedUrl` 和受控参数交给仓内 `ApiInfo` 支持的 SDK。保留既有移动受控页兼容，校验用途、过期、频控、异常和缓存策略。两条运行时路由当前未列入 OpenAPI，补文档与契约测试时单独记录路径数变化。
3. **保护临时值**　签名地址可能含可解码的鉴权信息。票据、签名 URL 和原始请求头只在必要链路短时使用，禁止写入浏览器持久存储、访问日志、错误详情、截图、录屏和统计。清除地址栏临时参数，服务端与代理均需脱敏。保留服务状态、非敏感错误类别、耗时和脱敏追踪号。
4. **单独测试**　在线联调只启用已核实的能力，测试时显式区分严格联网和允许本地回退两种模式。其他能力继续本地运行。使用独立测试库和无个人信息的问句。不得将学员身份、录音、成绩、标准答案或教员备注送入导览问答。使用真实录音前向体验者说明用途和保留范围。

<a id="chains"></a>

## 3. 两条交互链路

### 游客导览

`web/src/views/guide/experience.vue` → `web/src/api/guide.ts` → `/api/chat/ask`（另有 `/api/chat/stream`）→ `chat.mjs` 的检索、上下文、资料冲突和回答边界 → `llm.mjs` 的兼容请求 → 返回答案和出处 → `DigitalHumanAvatar.vue` 播报 → 地图讲解与 `/api/feedback`。保留常见问答、缓存、路线、拒答及多语言处理。资料不足时只说明缺口和可核实渠道。

- 当前游客麦克风从浏览器 `SpeechRecognition` 取文字。要提供讯飞听写需接入 `/api/voice/asr` 或复用 `/api/voice/ask`，区分浏览器识别、讯飞识别与键盘输入。若语音接口已合成音频，播放端只选一条音轨，避免数字人再读一遍。
- 用新会话和未命中常见问答、缓存的有据问题验证模型。核对上游成功、模型回执、实际采用的文本、引用与本轮标识。兼容适配器名 `openai`、`/api/health` 的 `providers`、配置页“在线”、本地缓存命中均不足以判定本轮由 DeepSeek 实时生成。
- `llmComplete` 当前会向上抛出上游错误，`DEMO_MODE=true` 不能覆盖所有断网场景。为超时、限流、无权限、空回答和中断设有限重试与明确回退，保留检索和拒答边界。丢弃过期响应，不重复存消息、播报或提交反馈。区分用户主动取消和服务失败。

### 实训考核

`scriptCompiler.mjs` 由冻结题卡生成提问、画像回答和条件追问 → `AvatarStage.vue` 播放 → `question-end` → 学员首次回答 → `firstAnswerClassifier.mjs` 判定追问 → 限定资料查证与处置 → 封存、规则评分、教员复核。澄清继续调用答卷 `/clarify`。**模型不生成实训考题、临场追问、标准答案或分数。** 同题、同配置、同输入和同事件应得到相同评分业务结果。

- 预合成脚本音频走受控 `/script-audio/{nodeId}`。当前 `ttsCacheService.mjs` 以正文、音色、语速建键，需区分提供方、实际音色、格式和缓存版本。`voice.mjs` 的模拟 WAV 是提示音，模拟识别也不能当作学员原话。禁止把提示音缓存当成朗读或把模拟文字自动提交。离线可选已核实的本地录音、可用本机朗读或完整字幕。
- 现有 `MediaRecorder` 常产出 WebM/Opus、Ogg 或 MP4，上传白名单与真实 ASR 解码范围不同。优先复用音频处理能力，提供经验证的 16 kHz 单声道 16 位 PCM WAV 等兼容输入，实际检查采样与容器。回放保留受控录音关系，验证最近一次录音与对应首答关联、权限、失败重试和文字改答。
- `server/scripts/env-check.mjs` 当前对非模拟听写检查通用 `ASR_API_KEY`，但实际讯飞适配器检查应用三项。联调时同步校正预检逻辑并加分支测试，避免为了通过预检填入无关密钥。`recordingService.mjs` 当前只回传转写文本和置信度，需要实际来源时按兼容方式增补并同步类型与契约。
- [讯飞流式听写文档](https://www.xfyun.cn/doc/asr/voicedictation/API.html)列出的单次音频最长 60 秒。现有前端录音上限 120 秒，服务端默认识别超时 45 秒，录音结束后才上传。应按服务限制做分段采集与及时转写，按序去重合并，保留可编辑文本并给出剩余时间提示。验证长语音、断段和迟到结果不会覆盖已编辑内容。两分钟是首次提交窗口，录音或转写没有额外赠时。
- 现有 `DigitalHumanAvatar` 已转发 `speak-start/speak-end/subtitle`。实际舞台仍轮询状态并有估时上限。用答卷、节点和播放轮次关联完成事件。云端播放失败必须先终止旧音轨、重试同一节点或展示字幕。用 [计时验收规则](phase5-development-plan.md#timing)检查提问和追问。云端文字驱动、外部音频驱动、本地 Live2D 口型与纯字幕分别取证。

<a id="evidence"></a>

## 4. 联调顺序和证据台账

**界面按能力分别报告实际结果。** 例如“回答来自 DeepSeek · 本地数字人 · 讯飞语音播报 · 键盘输入”。实训显示“按题卡提问 · 按规则评分”。无实测时显示“未检测”或“正在连接”，失败时说明影响和可用动作。缓存结果标注“已保存的回答”或“预先录制的讲解”。本地形象配云端声音也要分别标明。恢复网络后下一轮再切回，避免打断正在作答的学员。

| 核验项 | 实施时的检查动作与通过证据 | 本次状态 |
| --- | --- | --- |
| 离线基线 | 隔离库、三项 `mock`，断外网后运行导览文字问答、本地地图和完整交卷。实训 25/25、导览与底座 20/20、Web 单测与构建全通过 | **已实测通过（2026-12-18）** |
| DeepSeek | 浏览器与脚本实测非缓存有据提问（`灵山大佛有多高？`）及连续追问，核对模型回执、引用与来源标签 | **已实测通过（`deepseek-flash`，956–1054ms，3 条引用，无降级）** |
| 讯飞合成 | `npm run test:xfyun-tts` + 3 音色实测（`x4_xiaoyan`、`x6_jingqudaolannvsheng_mini`、`x5_lingxiaoyue_flow`） | **已实测通过（`provider: xfyun`，`fallbackUsed: false`，336–542ms）** |
| 讯飞听写 | `npm run test:xfyun-asr` 合成音频回送识别（准确还原原句，1457ms）+ 16 kHz PCM WAV ≤40s 分段单测 3/3；浏览器麦克风 UI 已通 | **合成回送已实测通过；真实人声麦克风待赛场实机复核** |
| 云端数字人 | `APPID: 8f352acd` + `391936047187103744` + `201350001 (Sophia)` WS `ctrl:start` 返回 `stream_url: xrtcs://...`；真实浏览器在 `/guide/experience` 与 `/training/sheets/:id` 均成功渲染实时 `<video>` 与语音播报，支持云端↔本地一键互切 | **已实测通过（含 1 路并发限制与 2027-01-12 到期提示）** |
| 综合演练 | 问答、地图、反馈、实训提问与追问、云端↔本地互切、断网/失败自动回退 Live2D `Haru` 与字幕/键盘全流程走通；修复云端失败卡死与视频层遮挡点击缺陷 | **浏览器全流程已实测通过；赛场真机与 Electron 打包窗体待现场复核** |
| 凭证与隐私 | 注入哨兵密钥构建 `pnpm build`、`pnpm quality:sensitive`（4501 文件 0 发现）、`desktop/scripts/verify-web-build.mjs`、`test-main-runtime.mjs`、`test-runtime-env.mjs` 全部通过；长期密钥仅存于受 Git 忽略的 `server/.env` | **已实测通过（2026-12-18）** |

每次实测填入日期、分支提交、平台、网络条件、测试步骤、预期与实测、回退渠道、脱敏证据位置和遗留项。无权限、过期、额度不足或设备缺失须列出具体能力，其他链路继续验证。回退时切回隔离的离线配置，重启本机服务，确认新会话和缓存来源，保留在途答卷与已签发结果。
