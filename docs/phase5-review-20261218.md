# 第五阶段提交后复审记录

2026-12-18 · 分支 `feat/training-domain` · 起点 `995e0d0` · [开发任务清单](实训考核开发任务清单.md#phase-5)

本次复审覆盖本地源码与独立演示库。没有重置正式库，也没有发布或推送。先提交登录与权限、菜单、数字人三组修改，再按清单审查。复审追加了旧库透明流、九位形象编号、空权限退出、停用角色下的用户操作和接口契约修复。

## 演示时可直接核对的行为

- 以 development 模式在回环地址打开独立演示库，五个内置角色可分别预填。用户首次成功登录并勾选“记住密码”后，保存该角色的用户名和 30 天签名凭据。密码框用掩码表示已保存，不能从中查看原密码。切换账号、改密和取消记住均已复验。生产包不提供内置演示口令。
- 管理员看到两个折叠组及独立的官方文档和更新日志。教员只看到实训组，运营人员只看到知识库与会话反馈，游客看到游客导览与两个帮助入口。学员沿用专注大厅和作答布局。最终以启用角色的实际权限为准。
- 导览页可在讯飞与 Live2D 间往返切换。实训页允许在开始前选择形象，也可在两句之间切换。单句播报中暂锁切换，防止问题中断后过早计时。两种形象均已在 Chromium 中截图检查。
- 实训复用本机服务端配置的 DeepSeek 云接口。模型根据当前问题及近期核实问题选择冻结题卡允许的游客台词，模型自由文本不进入播报或评分。模型不可用时退回题卡规则。学员提问将发送给 DeepSeek，请勿输入个人敏感信息。
- SC-05 实测中，先用云端形象问“您是自己来玩还是带团来的？”，得到“我是带团的领队，主要想确认座位够不够。”切到 Live2D 后询问能否稍候核实，得到“好的，麻烦您帮我核实一下，我等您回复。”两次返回模型均为 `deepseek-flash`，相应题卡音频均由讯飞合成，随后可切回云端。实训没有调用游客问答接口。

## 逐项审查与验证

| 任务 | 本轮证据及结论 |
| --- | --- |
| T-501 基线 | `test:training:all` 的 22 组脚本合计 199 项通过，含完整端到端 10/10、事件 8/8、契约 10/10。核对 SC-05 冻结证据、错误选证和交卷可见性。 |
| T-502 导航 | 浏览器逐一登录五个内置角色，检查实际落点、展开、收起及空组。新增自定义角色仅授权更新日志，随后在用户管理创建账号，从未授权链接登录后转到更新日志。无权限账号进入 403 并能退出。新运营账号登录、记住后重登及单角色清除通过。`test:auth` 8/8、实训授权 7/7、演示票据 3/3。 |
| T-503 操作文案 | 实测实训大厅、开始接待、提问、澄清和来源显示。检查首次回答、确认稿、最终答复相关组件。没有组织新用户无指导试用。 |
| T-504 结果与复训 | 复核、复训、统计及回放测试通过。端到端覆盖应转分母、漏转、错转、双评和签发。 |
| T-505 导览管理 | Web 地图与导览测试 86/86。浏览器走通云端和本地形象问答、角色与账号管理。未对移动游客端和每种语言逐屏验收。 |
| T-506 题库 | 双版本、时限与延时 5/5。独立库两次初始化耗时 790 ms、1712 ms，均保留签发样例与待开始卷。 |
| T-507 计时 | 规则 16/16、状态机 11/11，Web 实训 21/21。真实浏览器观察到问题音频先播放，播报结束后才发出一次 question-end。 |
| T-508 凭证 | 数字人短期会话与签名校验通过。新增角色目录独立校验，同时保留旧 64 条接口数量和路径集合摘要。生产构建敏感信息扫描 5359 文件零发现，另查演示密码没有进入生产 JS。 |
| T-509 DeepSeek | 导览实际问答有模型来源，实训实际调用仅返回台词编号。聊天单测 28/28，检索 150 例零失败，标题前三命中率 100%。离线问答评测仍有下表所列差距。 |
| T-510 语音 | `test:voice`、实训音频、真实讯飞 TTS 和合成语音回送 ASR 均通过。真人现场拾音和扬声器听感待验。 |
| T-511 双引擎 | 修正空音频末帧导致的 22106、旧库默认形象错行、云端重试和实训形象配置覆盖。复验新库及旧默认配置下的 Sophia 透明画面、Haru 画布、两端往返切换与播报。另对四种九位形象编号做保存测试，未逐一开流。 |
| T-512 故障恢复 | 浏览器中阻断会话签发，确认页面提示并显示 Live2D。模型异常、越界编号和提问上限测试通过。未实际耗尽云额度或断开赛场外网。 |
| T-513 回归 | 上述服务端测试、Web 类型检查及构建、ESLint、Stylelint、桌面运行时 4 项均通过。50 连接推送 P95 为 471.07 ms，单卷评分 P95 为 0.99 ms，万卷总览及下钻分别为 30.89 和 9.84 ms，残留订阅为 0。旧卷兼容依赖双版本和封存回归，本轮未做全量历史库迁移逐行比对。 |
| T-514 设备 | 浏览器联调和独立库重置通过。赛场真机音频、Electron 打包窗口、评委或首次使用者彩排仍待现场完成，原清单保持未勾选。 |
| T-515 交付 | [接入说明](phase5-digital-human-setup.md)与菜单结构已同步。回退时可按新到旧顺序撤销本轮提交，测试数据均在仓库外的独立库。 |

### 仍未达到原门槛的历史评测

| 命令 | 本次结果 | 与[第五阶段原验收记录](phase5-acceptance-report.md)对照 |
| --- | --- | --- |
| `npm run eval:chat` | 46/50，退出码 1 | 相同四例 qa_002、qa_007、qa_038、qa_039，答案关键词未满足 |
| `npm run eval:training:scoring` | 1863/1971，94.52%，低于 95%，退出码 1 | 与原结果一致，确定性差异 0。另行校准的 20 份标准卷逐项一致，A 卷测试 37/37 |

### 图标来源

以下两个透明图标由内置 imagegen 生成，缩放为 96 像素 PNG，以 20 像素遮罩跟随原侧栏主题色。已检查两组展开和整体收起状态。最终提示词为

- [实训教评系统](../web/src/components/core/layouts/art-menus/art-sidebar-menu/training.png) — Use case: logo-brand. One small sidebar navigation icon of an open book with a graduation cap above it. Monochrome white rounded outline strokes, uniform stroke about 7% of icon width, transparent negative space, legible at 20px, like a Lucide UI icon. Center on a square transparent canvas, 88% occupancy. No background, shadows, text, glow or tile.
- [灵山胜境 AI 导览](../web/src/components/core/layouts/art-menus/art-sidebar-menu/guide.png) — Use case: logo-brand. One small sidebar navigation icon of a single map location pin containing a simple two-peak mountain ridge. Monochrome white rounded outline strokes, uniform stroke about 7% of icon width, transparent negative space, legible at 20px, like a Lucide UI icon. Center on a square transparent canvas, 88% occupancy. No background, shadows, text, glow or tile.
