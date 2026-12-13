# CAI

CAI 是一个可以自行部署的网页版 AI 对话工作台，使用方式类似 ChatGPT，但账号、会话、消息、附件、知识库和提示词都由自己的服务端和数据库管理。

当前项目已具备多模型切换、知识库检索、联网搜索、Agent 工具调用、用量统计和较完整的界面个性化能力。

## 主要功能

- 流式 AI 聊天，支持停止、重新生成、编辑问题和新分支
- 消息分页，长会话可按需加载更早历史
- 会话列表分页加载，最近、收藏、归档和分组筛选由服务端完成
- 会话历史、搜索、重命名、收藏、归档、分组和删除，支持批量管理
- 对话只读分享链接，支持有效期、重新生成和随时撤销
- 支持按会话标题和消息内容搜索，展示命中片段并支持分页加载
- 上传 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON、LOG 并让 AI 阅读
- 粘贴或上传 PNG、JPEG、WebP、GIF 图片，让支持视觉的模型直接分析
- 提示词库，保存常用指令并一键使用
- 访客空间、注册登录、账号数据合并和跨设备同步
- 多模型切换，按会话记住所用模型
- 推理过程展示、Token 用量、模型参数和连接测试
- 知识库问答，支持关键词 + 语义混合检索和引用来源
- 联网搜索和网页读取，支持粘贴网址
- Agent 工具调用，可自主搜索知识库、联网和读取网页
- 用量统计，查看本周和全部 Token、消息和模型分布
- 浅色/深色主题、强调色、密度、动效、背景和自定义视觉方案
- SCSS 样式体系，统一设计令牌、语义色、焦点态、滚动条和暗色模式规范
- 命令面板（Ctrl/⌘ K）可搜索全部会话，并快速执行操作或插入提示词
- Markdown 排版、代码高亮、复制和完整会话导出
- 接口限流、上传校验、数据库备份和 GitHub Actions CI

## 项目结构

```text
cai/
├─ apps/api          Fastify + Prisma 后端
├─ apps/web          Vue 3 + Vite 前端
├─ packages/shared   前后端共享 TypeScript 类型
├─ docs              项目文档
├─ deploy            Nginx、监控和证书目录
├─ tools             部署、回滚、备份和恢复脚本
├─ .github/workflows CI
├─ docker-compose.yml      开发用 MySQL
├─ docker-compose.prod.yml 生产编排
└─ package.json
```

## 技术栈

- Web：Vue 3、Vite、Pinia、Vue Router、marked、highlight.js、DOMPurify
- API：Fastify、TypeScript、Zod、Prisma、MySQL、SSE
- 生产：Docker Compose、Nginx、HTTPS、Redis、BullMQ
- 监控：Prometheus、Sentry、结构化日志、请求 ID
- 测试：Node.js Test Runner + tsx
- CI：GitHub Actions
- AI：OpenAI 兼容协议，默认 mock 流式回答

## 快速开始

### 环境要求

- Node.js 20+
- npm 10+
- Docker（用于 MySQL）
- Windows、macOS 或 Linux

### 安装与启动

```bash
npm install

copy apps\api\.env.example apps\api\.env
copy apps\web\.env.example apps\web\.env
```

`apps/api/.env` 优先于仓库根目录 `.env`。修改 `.env` 后需要重启 API，`tsx watch` 不会监听 `.env` 变化。系统环境变量（例如 CI、Docker Compose、测试命令）优先于 `.env` 文件。

启动 MySQL：

```bash
docker compose up -d mysql
```

创建 Prisma 开发用 shadow 数据库：

```bash
docker compose exec -T mysql mysql -uroot -pcai_root -e "CREATE DATABASE IF NOT EXISTS cai_shadow;"
```

生成 Prisma Client 并应用迁移：

```bash
npm run prisma:generate
npm run prisma:migrate
```

启动前后端：

```bash
npm run dev
```

访问：

- 前端：http://localhost:5173
- 后端：http://localhost:4000
- 健康检查：http://localhost:4000/health
- 数据库健康检查：http://localhost:4000/health/db

### 局域网访问

开发服务器监听所有网卡。用 `ipconfig` 查看本机局域网 IP，然后在其他设备打开：

```text
http://<本机局域网IP>:5173
```

浏览器会自动使用当前页面主机名访问 4000 端口的 API，不需要额外配置。如果被防火墙拦截，请允许 5173 和 4000 端口。

## 生产部署

生产环境使用独立的 Compose 编排：

```text
Nginx/HTTPS → API → MySQL
                  → Redis → worker
                  → Prometheus
```

首次部署：

```powershell
copy .env.prod.example .env.prod
npm run cert:dev          # 本地测试证书；生产请使用正式证书
npm run deploy:prod
```

发布与回滚：

```powershell
npm run deploy:prod
npm run rollback:prod
```

健康检查：

- `GET /health/live`
- `GET /health/ready`
- `GET /health/db`
- `/healthz`（Nginx）

监控：

- Prometheus：`http://127.0.0.1:9090`
- 指标：`/metrics`
- 可选 Sentry 异常上报
- 告警规则：`deploy/monitoring/alerts.yml`

生产环境内置：

- Redis 分布式限流
- BullMQ 邮件和知识库向量任务队列，独立 worker
- 强制 Token 配额
- 请求 ID 和结构化日志
- 数据库和上传文件备份脚本

完整步骤见 [docs/deployment.md](docs/deployment.md)。

## 模型配置

### 内置供应商

国外：

- OpenAI
- Anthropic Claude
- xAI Grok
- Google Gemini
- OpenRouter

国内：

- DeepSeek
- 通义千问 Qwen
- Kimi
- 智谱 GLM
- MiniMax
- 豆包 · 火山方舟
- 腾讯混元
- 硅基流动

也支持任意自定义 OpenAI 兼容服务。

配置哪些供应商的 Key，页面模型选择器就会出现哪些分组。每个供应商支持：

- `*_API_KEY`
- `*_BASE_URL`
- `*_MODELS`

模型名可以通过 `*_MODELS` 覆盖，不限制为内置列表。

### 示例

```env
# 默认使用 DeepSeek
AI_PROVIDER=deepseek
DEEPSEEK_API_KEY="your_key"
DEEPSEEK_MODELS="deepseek-chat,deepseek-reasoner"

# 同时启用 Claude
ANTHROPIC_API_KEY="sk-ant-..."
ANTHROPIC_MODELS="claude-sonnet-4-5,claude-haiku-4-5"

# 同时启用 Grok
XAI_API_KEY="xai-..."
XAI_MODELS="grok-4,grok-4-fast,grok-3-mini"
```

Claude 使用 Anthropic 的 OpenAI 兼容端点：

```text
https://api.anthropic.com/v1
```

Gemini 使用：

```text
https://generativelanguage.googleapis.com/v1beta/openai
```

自定义服务：

```env
AI_PROVIDER=openai-compatible
AI_BASE_URL="https://your-gateway.example.com/v1"
AI_API_KEY="your_key"
AI_MODELS="model-a,model-b"
```

更多供应商配置见 [docs/model-setup.md](docs/model-setup.md)。

### 模型能力

- 推理模型的思考过程会保存并以“思考过程”展示
- 每条助手消息记录实际使用的供应商和模型
- 展示输入、输出和总 Token
- 可调整温度和最大输出长度
- 可测试当前模型连接和延迟
- 支持工具调用，具体取决于模型能力

## 知识库

可以创建知识库并上传资料，让 CAI 基于自己的文档回答。

- 支持 PDF、DOCX、XLSX、TXT、Markdown、CSV、JSON、LOG
- 支持直接粘贴文本
- 自动切分文档
- 支持关键词检索和可选语义检索
- 未配置 Embedding 时自动回退关键词检索
- 语义向量在后台生成，支持重试和状态展示
- 回答下方显示参考资料
- 支持重建语义索引
- 支持账号级存储配额

语义检索配置示例：

```env
EMBEDDING_PROVIDER="gemini"
EMBEDDING_MODEL="gemini-embedding-001"
EMBEDDING_DIMENSIONS=768
EMBEDDING_MAX_CHUNKS=600
```

存储配额：

```env
USER_STORAGE_QUOTA_MB=1024
```

`0` 表示不限制。

详细说明见 [docs/knowledge-base.md](docs/knowledge-base.md)。

## 联网搜索与网页读取

输入框下方有“联网”开关。

- 开启后，消息中的网址会被自动读取
- 配置搜索服务后，会根据问题自动搜索网页
- 回答下方显示“联网来源”，可点击打开原网页
- 没有搜索 Key 时，仍然可以通过粘贴网址使用网页读取

支持的搜索服务：

```env
WEB_SEARCH_PROVIDER="tavily"   # none | tavily | serper | brave
WEB_SEARCH_API_KEY="your_key"
WEB_SEARCH_MAX_RESULTS=5
```

详细说明见 [docs/web-search.md](docs/web-search.md)。

## Agent 工具调用

输入框下方还有“工具”开关。开启后，模型可以自主调用：

- `knowledge_search`：搜索知识库
- `web_search`：联网搜索
- `fetch_url`：读取网页
- `current_time`：获取当前时间

消息会保存工具调用记录，回答下方可以展开查看参数、结果、状态和耗时。

Agent 模式依赖模型的 function calling 能力。已验证 Gemini 2.5 Flash 可以正常调用知识库工具。详细说明见 [docs/agent-tools.md](docs/agent-tools.md)。

## 用量统计

页面顶部和侧栏可以打开“用量统计”，查看：

- 本周新增会话、活跃会话、消息和 AI 回复
- 本周输入、输出和总 Token
- 最近 7 天每日用量
- 各模型使用占比
- 全部累计用量

可设置每个用户每周的 Token 硬额度：

```env
WEEKLY_TOKEN_QUOTA=1000000
```

`0` 表示不限制。达到上限后聊天接口会返回 `429`。

## 数据与安全

### 账号

- 未登录使用本地访客空间
- 注册登录后，会话、分组、附件、知识库和提示词归到账号
- 登录时会把访客数据合并到账号
- 支持邮箱密码登录和 GitHub / Google OAuth 登录
- 支持 GitHub / Google 主动绑定和解绑
- 可选择保持登录 30 天，不勾选则为 1 天
- 登录会话保存在 `HttpOnly + SameSite=Lax` Cookie 中，前端无法读取令牌
- 所有写操作同时校验来源和 CSRF Token
- 连续登录失败 5 次后临时锁定 15 分钟，可通过环境变量调整
- 支持设置/修改密码、退出当前设备、查看并单独撤销其他设备
- 支持邮箱验证和找回密码，需要配置 SMTP
- 支持导出账号数据（JSON）
- 支持密码确认和输入 DELETE 后永久注销账号，并清理数据库记录和上传文件
- 账户面板可查看最近登录和安全活动记录
- 密码至少 10 位，拒绝常见弱密码和包含邮箱地址的密码
- 密码使用 scrypt 哈希，数据库只保存会话 token 的 SHA-256 哈希
- 响应增加 `X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、CORP 和 HSTS 等安全头

### 邮箱验证与找回密码

配置 SMTP 后，注册会自动发送验证邮件，登录页支持“忘记密码”。

```env
APP_PUBLIC_URL="https://cai.example.com"
SMTP_HOST="smtp.example.com"
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=""
SMTP_PASS=""
MAIL_FROM="CAI <no-reply@example.com>"
```

- 邮箱验证链接有效期 24 小时
- 密码重置链接有效期 1 小时，且只能使用一次
- 重置密码后，该账号所有设备都会退出登录
- 未配置 SMTP 时，注册和登录仍可用，但无法完成邮箱验证和找回密码
- `AUTH_DEV_EXPOSE_TOKENS` 仅用于自动化测试，生产环境禁止开启

### 存储

- 会话、消息、知识库、文档和片段保存在 MySQL
- 默认把附件和知识库原始文件保存在 `apps/api/uploads`
- 可切换为 S3 / MinIO 等兼容对象存储
- 账号级存储配额可限制文件总量
- 数据库和本地附件可通过脚本备份；使用 S3 时需单独备份 bucket

S3 配置：

```env
STORAGE_DRIVER="s3"
S3_ENDPOINT="https://s3.example.com"
S3_REGION="us-east-1"
S3_BUCKET="cai"
S3_ACCESS_KEY_ID=""
S3_SECRET_ACCESS_KEY=""
S3_FORCE_PATH_STYLE=true
```

bucket 需要提前创建，且不要开放公共读权限。

### 限流

默认按 IP 限流：

- 全站：300 次/分钟
- 注册：5 次/分钟
- 登录：10 次/分钟
- 修改密码：10 次/分钟
- 找回密码 / 发送验证邮件：5 次/分钟
- 邮箱验证 / 重置密码：10 次/分钟
- 数据导出 / 注销账号：3 次/分钟
- GitHub OAuth 登录入口 / 回调：20 次/分钟
- 聊天：30 次/分钟
- 附件上传：20 次/分钟
- 模型连接测试：10 次/分钟
- 知识库上传：20 次/分钟
- 知识库重建索引：5 次/分钟
- 联网搜索和网页读取：20 次/分钟

### 上传校验

上传会检查扩展名、文件签名、UTF-8 编码、JSON 格式和文件大小，并限制为 10MB。

### 备份与恢复

```bash
npm run db:backup
npm run db:restore -- -BackupDir backups/cai-YYYYMMDD-HHMMSS
```

备份包含数据库和 `apps/api/uploads`。详见 [docs/operations.md](docs/operations.md)。

## 测试与 CI

运行测试：

```bash
npm test
npm run test:e2e
```

- API 测试需要 MySQL
- E2E 使用 Playwright 和真实前后端
- 测试使用独立用户并自动清理
- 测试不会调用真实模型或真实 Embedding
- Mock 模型覆盖推理、内容、Token 和工具相关纯逻辑

CI 配置：

```text
.github/workflows/ci.yml
```

每次推送 `main` 或创建 Pull Request 时自动：

- 启动 MySQL
- 应用迁移
- 构建前后端
- 运行 API 和前端测试
- 构建 Docker 镜像
- 运行 Playwright E2E 冒烟测试

## 文档索引

- [文档目录](docs/README.md)
- [架构说明](docs/architecture.md)
- [生产部署](docs/deployment.md)
- [第三方登录](docs/oauth.md)
- [模型配置与供应商兼容](docs/model-setup.md)
- [知识库 / RAG](docs/knowledge-base.md)
- [联网搜索与网页读取](docs/web-search.md)
- [Agent 与工具调用](docs/agent-tools.md)
- [数据库结构](docs/database.md)
- [运维与安全](docs/operations.md)
- [产品说明](docs/product.md)

## 当前限制

- 访客身份依赖客户端 `x-user-id`，不适合直接作为公网多租户服务
- 限流按 IP 生效，共享网络下的用户会共用额度
- 知识库默认最多为每个知识库前 600 个片段生成向量，其余片段仍可关键词命中
- 语义检索使用应用内余弦相似度，没有独立向量数据库
- 联网搜索需要第三方搜索服务 Key
- Agent 工具调用依赖模型支持 function calling
- 推理模型可能不支持工具调用
- 尚未提供多用户团队权限、计费和管理员后台
- Prometheus 告警规则已提供，但告警投递需要接入 Alertmanager 或自建 webhook
- `ChatView.vue` 仍然较大，后续适合继续拆分组件

## 后续方向

1. 运维：日志收集、Alertmanager 投递、自动备份和恢复演练
2. 性能：向量数据库、对象存储和文件解析队列
3. 团队：成员、权限、管理员后台和用量配额
4. 前端：进一步拆分 `ChatView.vue`，优化移动端体验
5. 工程：OpenAPI、幂等键和压测
