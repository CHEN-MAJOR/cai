# 架构说明

本文描述 CAI 的模块边界、关键链路和工程约束。目标是让新功能尽量落在明确的层里，而不是继续堆进路由或页面组件。

## 仓库结构

```text
cai/
├─ apps/api          Fastify 后端
│  ├─ prisma         数据模型与迁移
│  └─ src
│     ├─ config      环境变量与启动配置
│     ├─ lib         鉴权、存储、指标、邮件、任务等基础设施
│     └─ modules     按领域拆分的路由与服务
├─ apps/web          Vue 3 前端
│  └─ src
│     ├─ views       路由页面
│     ├─ components  可复用界面组件
│     ├─ composables 可测试的状态逻辑
│     ├─ stores      Pinia 状态
│     ├─ services    API 客户端
│     └─ styles      设计令牌与全局样式
├─ packages/shared   前后端共享类型
├─ deploy            Nginx、监控、证书
├─ scripts           构建与质量检查脚本
└─ tools             部署、备份、恢复脚本
```

## 前端分层

- `views/` 只负责页面编排和路由级状态。
- `components/` 放无业务副作用的展示组件，例如 `MarkdownContent`、`AttachmentPreview`。
- `composables/` 放可独立测试的逻辑，例如 `useComposerAttachments`、`useModalFocus`。
- `stores/chat.ts` 管理会话、消息、流式状态和模型选择。
- `services/api.ts` 是唯一的 HTTP 入口，统一处理 Cookie、CSRF、错误和上传。
- `styles/` 使用设计令牌；业务组件通过语义变量取色，不直接写死主题色。

页面级懒加载和重组件按需加载是硬约束：

- `ChatView`、`SharedConversationView` 通过路由懒加载。
- `MarkdownContent`、`WorkspaceLibrary`、`SciFiParticleField` 使用异步组件。
- `npm run size` 会检查主包、聊天页、Markdown 和 CSS 的 gzip 预算。

## 后端模块

| 模块 | 职责 |
| --- | --- |
| `auth` | 注册登录、会话、OAuth、邮箱验证、密码重置、账号删除 |
| `chat` | 会话、消息、分支、搜索、分享、SSE 流式对话 |
| `ai` | 供应商配置、模型选择、OpenAI 兼容请求和连接测试 |
| `knowledge` | 知识库、文档解析、切分、关键词与语义检索 |
| `attachment` | 文件上传、签名校验、文本提取、图片读取 |
| `web` | 联网搜索、网页抓取、SSRF 防护 |
| `tools` | Agent 工具定义、执行和工具调用循环 |
| `usage` | Token 统计、周额度和管理 |
| `metrics` | Prometheus 指标 |
| `health` | 存活、就绪和数据库检查 |
| `workspace` | 会话分组、提示词库和访客数据合并 |

`chat` 模块内部已经按职责拆出：

- `chat.routes.ts`：HTTP 路由与 SSE 编排
- `context.ts`：消息上下文构建、图片多模态转换
- `mappers.ts`：数据库模型到 API 模型的映射
- `shares.ts`：分享 token 哈希和消息路径计算

`auth` 模块同样区分路由与服务：

- `auth.routes.ts`：HTTP 路由、参数校验和响应编排
- `auth.service.ts`：会话创建、密码哈希与校验、OAuth 完成、邮箱验证、访客数据合并
- `auth-audit.ts` / `auth-tokens.ts`：安全审计与一次性 token

## 聊天请求链路

```text
浏览器
  → POST /api/chat/stream
  → 身份解析、CSRF/来源校验、限流、周额度检查
  → 创建或复用会话
  → 解析供应商与模型
  → 绑定附件、检索知识库、抓取网页
  → buildContext()
  → streamAiResponse() 或 streamChatWithTools()
  → SSE: conversation / user_message / reasoning_delta / message_delta / tool_* / usage / done
  → 持久化助手消息、引用、工具记录和 Token 用量
```

图片附件不会写入 `extractedText`。`buildContext()` 会读取原图并转换成：

```json
{ "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
```

单次上下文最多携带最近 4 张图片，单张上限 8 MB。

## 附件与分享

上传链路：

```text
POST /api/attachments
  → 扩展名与文件签名校验
  → 存储配额检查
  → 本地或 S3 存储
  → 文本文件/PDF/DOCX/XLSX 提取文本
  → 图片只保存 MIME 和原始文件
```

私有图片通过 `GET /api/attachments/:id/content` 读取，必须校验附件归属。前端用 `fetch` 取 Blob，再转成临时 `blob:` URL，避免把访问凭据放进 `<img src>`。

只读分享图片通过：

```text
GET /api/public/shares/:token/attachments/:attachmentId/content
```

接口会校验分享 token、有效期、撤销状态以及附件是否属于该会话。分享撤销或过期后，文字和图片都返回 404。

## 安全模型

- 登录会话使用 `HttpOnly + SameSite=Lax` Cookie，数据库只保存 token 哈希。
- 所有写请求校验 `Origin`/`Referer` 白名单和 CSRF Token。
- 密码使用 scrypt；连续失败锁定；密码强度和常见弱密码检查。
- 全局、登录、注册、聊天、上传、OAuth 等接口分别限流。
- 上传检查扩展名、签名、UTF-8、JSON 结构和大小。
- 网页读取限制协议、私网地址、重定向和响应大小。
- 生产 Nginx 配置 HSTS、CSP、X-Frame-Options、Referrer-Policy、Permissions-Policy。
- 依赖审计由 `audit-ci` 把关；Prisma CLI 工具链的已知漏洞在 `SECURITY.md` 中显式基线化。

## 数据与迁移

- 数据模型在 `apps/api/prisma/schema.prisma`。
- 所有结构变更必须新增迁移，不允许只改 schema。
- 消息使用 `parentMessageId + variantIndex` 表达分支。
- 删除会话会级联删除消息；附件的 `messageId` 使用 `SetNull`，因此账号删除和文件清理需要显式处理。
- 知识库、附件和上传文件分别受账号级存储配额约束。

## 测试与质量门禁

```bash
npm run audit          # 生产依赖安全审计
npm run lint           # ESLint
npm run format:check   # Prettier
npm run typecheck      # shared + api + web
npm test              # API + Web 工具测试 + Vitest
npm run test:coverage # 前端覆盖率，当前阈值 70%
npm run build
npm run size           # 前端性能预算
```

- API 测试使用 Node Test Runner + 真实 MySQL。
- Web 组件与组合式函数使用 Vitest + Vue Test Utils + jsdom。
- E2E 使用 Playwright，覆盖真实前后端和流式对话。
- CI 会执行依赖审计、lint、格式、类型、构建、测试、覆盖率和性能预算。

## 新功能落点

- 纯界面组件 → `apps/web/src/components`
- 可复用状态逻辑 → `apps/web/src/composables`
- HTTP 调用 → `apps/web/src/services/api.ts`
- 新领域接口 → `apps/api/src/modules/<domain>`
- 跨模块基础设施 → `apps/api/src/lib`
- 共享请求/响应类型 → `packages/shared/src`
- 数据库变更 → Prisma schema + migration
- 行为变更 → API 测试或 Vitest 测试，必要时补 E2E
