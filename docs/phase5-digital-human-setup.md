# 第五阶段云端数字人、DeepSeek 与语音接入及凭证隔离指南（T-508 ~ T-512）

2026-12-18 · [开发方案](phase5-development-plan.md) · [交接与回归](phase5-context-handoff.md) · [任务 T-508 至 T-512](实训考核开发任务清单.md#t-508) · [第五阶段验收报告](phase5-acceptance-report.md)

> **2026-12-18 实测结论**：DeepSeek 问答、讯飞在线语音合成（TTS）、讯飞流式语音听写（ASR 合成回送）及 **讯飞云端数字人（`APPID: 8f352acd` / `Sophia 201350001` 等 4 款已授权标准虚拟人）** 均已在本地服务与真实浏览器中实测打通；云端数字人与本地 Live2D 卡通数字人可在游客导览页、实训演练舞台及管理端自由切换。长期密钥已彻底移出前端构建包与 Electron 渲染层，仅保存在服务端。

## 1. 凭证安全隔离架构（T-508）

| 层级 | 改造内容 | 实测验证方式 |
| --- | --- | --- |
| Vite 构建边界 | `web/vite.config.ts` 移除 `XFYUN_`、`DEFAULT_AVATAR_` 前缀暴露，仅允许 `VITE_`；`web/performance/sensitive-scan.json` 移除 `VITE_XF_AVATAR_*` 白名单 | 注入哨兵密钥执行 `pnpm build` + `pnpm quality:sensitive`（4501 文件 0 发现） |
| Web 数字人驱动 | `web/src/composables/useXfAvatar.ts` 移除编译期与桌面桥接密钥读取，统一调用 `POST /api/digital-human/web/session` + `GET /api/digital-human/web/bootstrap`（Bearer 请求头换取短期 `signedUrl`） | `desktop/scripts/verify-web-build.mjs`（0 源码/产物密钥）与 `web/tests/map-guide/avatar-credentials.test.ts` |
| Electron 桌面端 | `desktop/main.mjs` 与 `desktop/preload.cjs` 移除 `desktop:get-avatar-credentials` IPC；`runtime-env.mjs` 与 `package-verifier.mjs` 禁止打包明文 `LLM_API_KEY`/`XFYUN_API_KEY`/`XFYUN_API_SECRET` | `test-main-runtime.mjs`、`test-runtime-env.mjs`、`test-node-sqlite-runtime.mjs` 全通过 |
| 服务端日志与配置 | `server/src/logger.mjs` 自动脱敏 Bearer 令牌、签名 URL 与密钥参数；`config.mjs` 防止讯飞通用语音凭证与虚拟人专用凭证交叉混配 | `npm run test:digital-human` 与 `npm run env:check` |

## 2. 推荐的服务端本地配置方式（绝不入库）

本地开发与现场联调可在受 Git 忽略的 `server/.env`（或仓库外独立的 `server-cloud.env`，启动时通过 `CONFIG_ENV_FILE` 指定加载）中配置以下环境变量。**严禁写入 `web/.env`、`VITE_*`、源码、文档或提交到 Git**：

```dotenv
# 仅在服务端进程加载，严禁写入前端环境变量或提交到 Git
PORT=5178
DEMO_MODE=true

# 1. DeepSeek 大模型（OpenAI 兼容接口，游客导览生成回答，实训澄清只选择游客台词，不参与评分）
LLM_PROVIDER=openai
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat
LLM_API_KEY=<从 DeepSeekAPIKEY.txt 填入>
LLM_TIMEOUT_MS=25000
LLM_MAX_RETRIES=2

# 2. 讯飞语音识别与合成（流式听写 IAT + 在线语音合成 TTS）
#    使用《超拟人交互API鉴权.txt》顶部 20261113 新增的已核验应用（d7d57253）
ASR_PROVIDER=xfyun
TTS_PROVIDER=xfyun
XFYUN_APP_ID=d7d57253
XFYUN_API_KEY=<从 超拟人交互API鉴权.txt 顶部 20261113 凭证填入>
XFYUN_API_SECRET=<从 超拟人交互API鉴权.txt 顶部 20261113 凭证填入>
XFYUN_TTS_VOICE=x6_jingqudaolannvsheng_mini

# 3. 讯飞云端数字人短期签名会话（工创赛虚拟人交互平台 · 接口服务 391936047187103744）
#    已授权形象：201350001（Sophia）、201365001（语熙一新）、111334001（江丁）、201362001（云辰）
DEFAULT_AVATAR_ID=201350001
DEFAULT_AVATAR_VCN=x6_jingqudaolannvsheng_mini
XFYUN_AVATAR_APP_ID=8f352acd
XFYUN_AVATAR_API_KEY=<从 Snipaste_2026-12-17_20-54-29.png / 控制台接口服务页填入>
XFYUN_AVATAR_API_SECRET=<从 Snipaste_2026-12-17_20-54-29.png / 控制台接口服务页填入>
XFYUN_AVATAR_SERVER_URL=wss://avatar.cn-huadong-1.xf-yun.com/v1/interact
XFYUN_AVATAR_SCENE_ID=391936047187103744
XFYUN_AVATAR_SESSION_SECRET=<至少 32 位独立随机字符串>
XFYUN_AVATAR_SESSION_TTL_SECONDS=180
```

> **三组讯飞凭证区分说明（实测核验，避免混配）**：
> 1. **虚拟人交互平台（工创赛接口服务 `391936047187103744` / `APPID: 8f352acd`）**：已授权 4 款标准虚拟人形象（`201350001` Sophia、`201365001` 语熙一新、`111334001` 江丁、`201362001` 云辰），剩余交互时长 200 分钟（1 路并发，有效期至 `2027-01-12 20:58:59`）。仅用于 `XFYUN_AVATAR_*`；实测 `ctrl: "start"` 全部返回 `code: 0, event_type: "stream_info", stream_url: "xrtcs://..."`。
> 2. **超拟人交互应用（`APPID: d7d57253`，`超拟人交互API鉴权.txt` 顶部 20261113 新增凭证）**：经实测已通过讯飞在线语音合成（`tts-api.xfyun.cn/v2/tts`）与流式听写（`iat-api.xfyun.cn/v2/iat`）；注意该文件底部 3 行旧凭证返回 `401`，切勿混用。该应用名下未授权 `cnrmkf0e2000000006` 等超拟人形象（直连返回 `11200`）。
> 3. **切换为超拟人形象时**：若后续改用 `cnr*` 前缀的超拟人形象，需在虚拟人交互平台订阅超拟人形象并将对应 `APPID/APIKey/APISecret` 与 `avatar_id` 配套配置。

## 3. 云端数字人与本地 Live2D 双模式切换说明（T-511）

系统现已支持**云端数字人**与**本地 Live2D 卡通数字人**在三个入口无缝切换并互为兜底：

1. **后台管理 → 形象与音色（`/admin/digital-human/config`）**：
   - 预置全部 4 款已授权工创赛云端形象（`云觉·Sophia 201350001`、`云觉·语熙一新 201365001`、`景行·江丁 111334001`、`景行·云辰 201362001`）与 4 款本地 Live2D 形象（`Haru`、`Hiyori`、`Kei`、`Hibiki`）。
   - 管理员可一键「设为启用」决定游客端默认形象；默认启用 `云觉·Sophia（云端女）`。
2. **游客 AI 导览页（`/guide/experience`）**：
   - 数字人下方提供「`云端数字人` / `本地卡通`」一键切换按钮。
   - 默认启动讯飞云端动态形象（`Sophia 201350001`），若断网、额度耗尽或并发占满则自动切换本地 Live2D 并明示原因。
3. **实训考核演练舞台（`/training/sheets/:id`）**：
   - 舞台右下角提供「`云端数字人` / `本地卡通`」一键切换按钮。
   - 默认加载本地 Live2D `Haru`（配合讯飞真实语音合成与 5 类情绪表情/口型同步，0 延迟且不占 1 路云端并发）；评委或学员点击「`云端数字人`」即可现场切入讯飞云端 `Sophia (201350001)` 实时 WebRTC 画面。
   - 无论切换哪种形象，实训提问内容均严格来自冻结题卡，倒计时严格由真实播报结束事件驱动，**绝不调用导览大模型出题或改分**。

## 4. 四项云端服务脱敏实测台账（2026-12-18）

| 能力 | 实测命令 / 方式 | 实测结果 | 脱敏关键指标与来源标识 |
| --- | --- | --- | --- |
| **DeepSeek 智能问答（T-509）** | 隔离服务 `127.0.0.1:5188` + 浏览器实测 `灵山大佛有多高？` 及连续追问 | **已实测通过** | 首问 956ms–1054ms、追问 748ms；`cached: false`、`provider: "openai"`、响应模型 `deepseek-flash`、引用 `灵山大佛、祥符禅寺`；页面显示 `DeepSeek 实时生成` |
| **讯飞在线语音合成 TTS（T-510）** | `npm run test:xfyun-tts` + 多音色（`x4_xiaoyan`、`x6_jingqudaolannvsheng_mini`、`x5_lingxiaoyue_flow`） | **已实测通过** | 3 种音色全部 `provider: "xfyun"`、`fallbackUsed: false`、耗时 336–542ms、音频 28–29 KB |
| **讯飞流式语音听写 ASR（T-510）** | `npm run test:xfyun-asr`（合成音频回送识别）+ 浏览器 16 kHz 单声道 PCM WAV 编码与 ≤40s 分段单测 | **合成回送通过；真实人声麦克风待现场实机复核** | `provider: "xfyun"`、回送准确还原“灵山大佛通高88米，欢迎参观灵山圣境。”（1457ms）；`voice-segmentation.test.ts` 3/3 通过 |
| **讯飞云端数字人 WebRTC（T-508 / T-511）** | `APPID: 8f352acd` + `sceneId: 391936047187103744` + `201350001 (Sophia)` 在 `127.0.0.1:5188` 真实浏览器验证 `/guide/experience` 与 `/training/sheets/:id` | **已实测通过（实时视频流 + 播报 + 云端/本地互切）** | WS `ctrl:start` 返回 `code:0, stream_url: xrtcs://...`；浏览器成功渲染 1 路实时 `<video>`（约 724×643）、驱动播报约 12s、支持 云端↔本地 往返切换、零 `11200/11203` 错误 |
| **离线与故障降级（T-512）** | `test:demo-mode`、`test:voice`、`test:digital-human`、`resilience.test.ts`（19/19） | **已实测通过** | 云端不可用时自动切回本地景区资料兜底、本地 Live2D Haru 形象、字幕提问与键盘作答，并在界面明确标注实际来源；无静默卡死 |

## 5. 仍需人工补充或现场复核的事项

1. **1 路并发限制**：工创赛云端数字人账号当前为 `路数：1 路`（有效期至 `2027-01-12`，剩余 200 分钟）。比赛演示时若同时在多台终端或多个标签页打开云端数字人，第 2 路将触发 `11203` 并发超限并自动降级本地 Live2D；建议现场保持**单终端按需开启云端形象**，多窗口并发时实训端使用本地 Live2D `Haru`。
2. **真实麦克风与扬声器实机复核**：当前自动测试环境使用虚拟音频设备，已完成合成音频回送 ASR 闭环与浏览器麦克风 UI 流程验证；比赛用实机（真实麦克风拾音、真实扬声器外放、Electron 桌面真机声画同步）仍需团队在赛场设备上做最终彩排确认。
3. **凭证有效期与额度续期**：云端数字人服务到期时间为 `2027-01-12 20:58:59`（剩余 200 分钟），如后续决赛或加赛超过该日期或时长，需在讯飞控制台提前续期。

## 实训澄清对话与演示登录更新

实训中的数字人扮演游客。学员在“向游客进一步了解情况”输入核实问题后，服务端复用上述 DeepSeek 配置，只发送游客原问、当前问题、最近两次核实问题和候选台词。模型只能返回一个编号。游客画像、重复原问、等待查证、题卡问答和未知信息都有对应台词。模型不接收参考答案、证据、评分规则、教员备注或用户身份字段。请勿在核实问题中输入个人敏感信息。

例如 SC-05 可先问“您是自己来玩还是带团来的？”，再问“您方便等我核实一下座位情况吗？”。两种形象共用同一台词和字幕。云端连接使用透明流，实训音频最后一帧必须携带有效 PCM 数据。可在开始接待前选择形象，播报中暂时锁定切换，播完恢复。模型超时或返回无效编号时显示题卡回复。A 卷五次、B 卷三次的上限、固定问句、追问、计时和评分保持原规则。

本机演示使用独立库和 development 模式，在回环地址登录。按 [演示手册](training-demo-runbook.md) 初始化演示库后，五个内置角色可从下拉框直接切换。预填使用演示库的初始账号，管理员使用默认初始密码时可直接登录。已改密请手工输入一次。生产构建不内置演示口令。勾选“记住密码”后，各角色独立保留最近一次成功登录的用户名和 30 天有效的签名凭据，改密后失效。取消勾选立即清除该角色本机记录。公用设备请取消勾选。
