# 部署与使用手册

本手册对应 `feat/training-domain` 中共用服务端的灵山胜境 AI 导览与实训考核。运行现版见下文。第五阶段拟改动的功能与授权核验另见[开发方案](phase5-development-plan.md)和[云端联调说明](phase5-cloud-integration.md)，尚未联调的能力不能作为已上线功能演示。

## 一、运行环境

| 组件     | 要求                                                       |
| -------- | ---------------------------------------------------------- |
| Node.js  | ≥ 20（开发验证于 Node 25）                                 |
| 包管理器 | 后端 npm；前端 pnpm（≥ 9）                                 |
| 操作系统 | Windows / macOS / Linux 均可                               |
| 数据库   | 内置 SQLite（better-sqlite3），无需额外安装                |
| 网络     | 使用讯飞数字人 / 云端大模型时需外网；离线演示可用内置 Mock |

## 二、目录结构

```
scenic-ai-guide/
  web/        前端（Vue3 + Element Plus，游客端 + 管理端）
  server/     后端（Node.js API + SQLite + RAG 知识库）
  docs/       文档与景区素材
```

## 三、后端启动

```bash
cd server
npm install
npm run db:init      # 建表 + 预置管理员/景点/数字人配置 + 导入行为分析 Excel
npm start            # 监听 http://127.0.0.1:5178
```

默认管理员账号：`admin` / `admin123`（首次登录后请在“系统管理-用户管理”中修改）。

### 后端环境变量（`server/.env`，可从 `.env.example` 复制）

- `PORT`：服务端口，默认 5178。
- `LLM_PROVIDER`：`mock`（离线）或 `openai`（兼容 OpenAI 接口的云端大模型，如 DeepSeek/Qwen/Moonshot）。
- `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL`：使用云端大模型时填写。
- `ASR_PROVIDER` / `TTS_PROVIDER`：语音识别 / 合成提供方，默认 `mock`。
- `DEMO_MODE=true` 开启演示模式。完全离线彩排需明确将 `LLM_PROVIDER`、`ASR_PROVIDER`、`TTS_PROVIDER` 设为 `mock`，关闭远程检索，提前核对本地资源。已选云端时，上游报错仍可能中断请求。
- `SQLITE_PATH`：数据库文件路径，默认 `./data/scenic.sqlite`。

### 配置 OpenAI 或 OpenAI 兼容大模型

只在服务端进程加载凭证。可以使用仓库外的 `CONFIG_ENV_FILE`，也可使用已忽略的 `server/.env`。进程中已有的同名变量会覆盖文件值。以下只展示配置结构。

```dotenv
LLM_PROVIDER=openai
LLM_API_KEY=
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=gpt-4o-mini
DEMO_MODE=true
```

适配器在 `LLM_BASE_URL` 后追加 `/chat/completions`。切换至 DeepSeek 时保留 `LLM_PROVIDER=openai`，同步更换服务地址、服务端密钥和账号可用的模型名，见[接入参数与验证步骤](phase5-cloud-integration.md#inventory)。重启后端后，`/api/health` 只能确认配置选择。另用一次未命中缓存的真实问答核对实际提供方、回答与来源。

## Windows 11 一键安装

在项目根目录打开 PowerShell。首次运行脚本时如被执行策略阻止，只对当前进程临时放行：

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

离线 Mock 模式安装、初始化数据库并构建生产版本：

```powershell
.\scripts\setup-windows.ps1
```

只检查新电脑环境，不安装软件、不修改配置和数据：

```powershell
.\scripts\setup-windows.ps1 -CheckOnly
```

交互式输入 API Key，配置 OpenAI 兼容模型，并在安装后启动生产服务：

```powershell
.\scripts\setup-windows.ps1 `
  -ConfigureCloudLlm `
  -LlmBaseUrl "https://api.openai.com/v1" `
  -LlmModel "填写账号实际可用的模型ID" `
  -StartAfterInstall
```

脚本会自动检查或通过 `winget` 安装 Node.js LTS，安装 pnpm，执行后端 `npm ci`、
数据库初始化、工程检查、前端依赖安装与生产构建。`npm ci` 会重新安装
`better-sqlite3`，避免复制旧电脑的 `node_modules` 后出现 Node ABI 不匹配。建议只复制源码和锁文件，
不要把两端的 `node_modules` 一起拷到新电脑。

常用边界参数：

- `-Mode Development`：额外检查前端开发端口 3006，并在完成后提示双终端开发命令。
- `-NpmRegistry "https://registry.npmmirror.com/"`：官方 npm 网络不可达时显式指定可用镜像。
- `-InstallBuildTools`：若 `better-sqlite3` 没有匹配当前 Node 的预编译包，自动安装 Visual C++ Build Tools 后重试。
- `-SkipNetworkCheck`：仅跳过前置联网探测，依赖尚未缓存时安装仍然需要网络。
- `-SkipTests`：跳过数据库、检索、路线、数字人和降级测试；正式部署和比赛电脑不建议使用。
- `-StartAfterInstall`：生产健康检查通过后保留服务运行，否则脚本会关闭临时测试服务。

默认边界检查包括 Windows 版本与 64 位架构、PowerShell 版本、项目锁文件、剩余磁盘、
npm 网络、5178/3006 端口、Node 与 pnpm 版本、LLM 配置完整性、SQLite 备份、原生依赖安装、
数据库往返、检索、路线、数字人配置、离线降级、前端类型检查、生产构建和 `/api/health` 冒烟测试。

## 四、前端启动

```bash
cd web
pnpm install
pnpm dev             # 打开 http://localhost:3006
```

开发环境下 `/api` 通过 Vite 代理转发到后端（`VITE_API_PROXY_URL`，默认 `http://127.0.0.1:5178`）。

### 数字人凭证与客户端边界

不要将真实长期密钥填写到 `web/.env`、`VITE_*`、前端构建进程或桌面安装包。即使文件被 Git 忽略，构建后的浏览器资源仍可能包含其中的值。当前 Web 驱动和桌面桥接还有旧的取密路径，[T-508](实训考核开发任务清单.md#t-508) 将改为复用服务端短期签名。完成验证前，展示机优先使用本地形象、字幕与文字输入。

形象和音色以后台启用的配置为准。平台授权、签名、真实画面、声音和口型分开验证，详见[联调台账](phase5-cloud-integration.md#evidence)。

### 在线地图与离线兜底（`web/.env`）

- `VITE_TENCENT_MAP_KEY`：腾讯位置服务 JavaScript API GL Key；配置后联网时优先使用腾讯底图。
- Key 缺失、网络离线或腾讯 SDK 加载失败时，页面自动切回 Leaflet，并继续展示本地手绘地图、点位和路线。
- 腾讯底图使用 GCJ-02；项目会先还原手绘地图旋转，再执行坐标转换，避免点位和路线产生二次偏移。
- 该 Key 会随前端构建产物提供给浏览器，应在腾讯位置服务控制台设置适用的域名限制；真实值只放在未跟踪的 `web/.env`，不要提交到 Git。

## 五、生产部署（单机同源）

```bash
cd web && pnpm build          # 产物输出到 web/dist
cd ../server && npm start     # 后端同时提供 /api 与 web/dist 静态资源与 SPA 回退
```

浏览器访问后端地址即可（默认 `http://127.0.0.1:5178`）。

### 公网站点部署

生产站点使用 `https://www.shuzhiyouzong.cn`，由 Nginx 终止 TLS 并反向代理到仅监听
`127.0.0.1:5178` 的 Node 服务。发布目录采用不可变版本和软链接切换：

```text
/opt/scenic-ai-guide/
  current -> releases/<YYYYMMDD-HHmmss>
  releases/<YYYYMMDD-HHmmss>/
    server/
    web/dist/

/var/lib/scenic-ai-guide/data/
  scenic.sqlite
  uploads/
```

`scenic-ai-guide.service` 以非 root 用户运行，环境文件从上一版本安全复制，不写入 Git。
每次上线先备份 SQLite、上传目录和 `.env`，在新 release 中安装后端生产依赖并完成健康
检查，最后以原子方式切换 `current` 并重启服务；回滚时把软链接切回上一版本即可。

Nginx 需要转发普通 API、SSE 流式响应和 WebSocket 升级请求，并为带哈希的静态资源
配置长期缓存；`index.html` 不应长期缓存。证书由 Certbot 管理，HTTP 统一跳转 HTTPS。

备案信息固定显示为“云叙山河 · 闽ICP备2025107095号-3”，并链接至工信部备案查询站。
根域名 `shuzhiyouzong.cn` 也需要单独配置 A 记录指向生产公网 IP；记录生效后再将根域名
加入证书，并重定向到 `www`，避免 HTTPS 证书名称不匹配。

## 六、常用运维脚本（server/）

- `npm run db:init`：初始化 / 重建数据库并导入行为分析数据。
- `npm run check`：工程完整性检查。
- `npm run eval:chat`：问答准确率自测（标准测试集 50 题）。
- `npm run eval:retrieval` / `test:retrieval`：检索命中评测。
- `npm run env:check`：环境与密钥检查。
- `npm run backup` / `restore`：数据备份 / 恢复。

## 七、演示动线建议

1. 游客端“AI 数字人导览”：数字人问候 → 语音/文字提问“灵山大佛多高” → 数字人播报并展示来源与响应耗时。
2. 点击景点卡片 / 生成推荐路线 → 数字人分段讲解。
3. 提交满意度反馈。
4. 管理后台：知识库文档与景点管理 → 数字人形象/音色配置 → 运营数据大屏 → 会话与反馈分析 → 用户管理。

## 八、故障与降级

- 数字人无法连接：游客端自动切换为“文本模式”，问答与讲解仍可用。
- 外网不可用时，切回已验证的离线配置并确认本机 API 可达。模拟语音不是本人录音转写，实训改用文字提交。若本机服务也中断，先恢复服务并核对答卷状态，再继续操作。
- 数据库异常时先停止写入并保存现场，使用已核验的备份在独立路径验证恢复。不要用重置脚本覆盖正式库。

## 九、实训考核域启动与使用

实训考核域（`/api/training/*`、`/api/admin/training/*`）随同一后端进程启动，无独立部署单元：完成 §三/§四 的启动步骤后即可访问 `http://127.0.0.1:5178/api/training/health`（匿名 200）确认域已挂载。接口调用顺序、双频道 SSE 与评分/双盲/签发说明见 `docs/training-api-guide.md`，评分口径见 `docs/training-scoring-rules.md`，题库编写见 `docs/training-bank-authoring.md`。

### 模拟数据导入（480 人档，仅用于联调）

```bash
cd server
SQLITE_PATH=/tmp/sim-t104.sqlite node scripts/training-import-sim.mjs --dataset ../simulation/out/topic
```

- 目标库由 `SQLITE_PATH` 决定（不设置会写入正式 `server/data/scenic.sqlite`，导入演示数据前务必显式指定临时/演示库路径）；
- 导入内容：24 卡扁平题库 + 480 人档 8,887 份答卷、102,902 条事件、三层评分与复核；幂等可重复执行；
- `--participants 20` 可快速试跑前 20 名参与者；`--dataset ../simulation/out/large` 支持导入 24,000 人大档（流式逐行读取，须使用独立临时库并在用后清理 `-wal`/`-shm` 旁文件，严禁写入正式库）；
- 导入账号为占位密码（仅本地联调），学员 `P******`、评分人角色 `instructor`。

### 双浏览器会话隔离与一次性演示票据

- 教员端与学员端使用两个独立浏览器配置文件（或一个普通窗口 + 一个无痕窗口）分别登录，避免共享 localStorage 造成角色串扰；
- 单浏览器演示双角色时，教员在场次监控页点“打开学员视图（一次性票据）”，选择学员。`POST /api/admin/training/demo-ticket` 签发 60 秒一次性票据，新标签页经 `POST /api/training/demo-ticket/redeem` 换取仅限该学员的短期令牌。令牌仅存于该标签页的 `sessionStorage.training_demo_token`，管理操作应被拒绝。
- 票据单次核销即作废，超时（>60s）兑换返回 401，需重新签发。

### 桌面端（Electron）实训演练

桌面端使用 Electron 43 运行同一 Web 构建产物，实训演练数据与主库隔离时通过环境变量指定独立用户数据目录：

```powershell
# 在 desktop 目录执行，事先完成 Web 构建和桌面端依赖安装
$env:DESKTOP_USER_DATA_DIR = Join-Path $env:TEMP ("scenic-desktop-" + [guid]::NewGuid().ToString('N'))
npm start
```

- `DESKTOP_USER_DATA_DIR` 未设置时使用 Electron 默认用户目录；演示机上建议每次演示指向全新目录，避免上一场的 `sessionStorage`/缓存残留；
- 桌面端可设 `DESKTOP_USE_NODE_SQLITE=1` 走 `node:sqlite` 适配链路（与 `better-sqlite3` 双链路兼容）；
- 真实麦克风一回合演练需在系统设置中授予桌面应用麦克风权限；无麦克风/无讯飞凭证时自动降级为文本输入与本地 Live2D Haru（问句文本完整可读，见 `docs/training-resilience-report.md`）。

### 实训域常用机检命令（server/）

```bash
npm run test:training:e2e        # 三类核心题卡端到端联调（10 组闭环，含动态选证反例与漏转明细校验）
npm run test:training:timing     # T-506/T-507 两分钟题库 v1.1.0/v1.0.0 共存与 120s 精确边界
npm run test:training:security   # 权限矩阵/越权/防篡改/票据隔离（6 组）
npm run test:digital-human       # 数字人短期签名、已授权云端形象目录与权限边界
npm run bench:training           # 50 并发 SSE + 单卷评分 + 万级 KPI 压测
npm run test:training:all        # 实训域全量脚本串跑
```

### 第五阶段云端数字人、DeepSeek 与凭证安全配置

- Web 与 Electron 端已彻底移除长期密钥读取与注入；所有云端凭证（`LLM_API_KEY`、`XFYUN_*`、`XFYUN_AVATAR_*`）仅配置在受 Git 忽略的服务端 `server/.env` 或外部 `CONFIG_ENV_FILE` 中；
- 工创赛虚拟人交互平台已授权 4 款标准虚拟人形象（`201350001` Sophia、`201365001` 语熙一新、`111334001` 江丁、`201362001` 云辰，接口服务 `391936047187103744`，1 路并发），与本地 Live2D（`Haru` / `Hiyori` / `Kei` / `Hibiki`）可在后台管理、游客导览页及实训演练舞台一键切换；
- 详细配置、脱敏实测台账与回退步骤见 `docs/phase5-digital-human-setup.md` 与 `docs/phase5-acceptance-report.md`。
