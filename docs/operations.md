# 运维与安全

## 接口限流

默认按来源 IP 限流：

- 全站：300 次/分钟
- 注册：5 次/分钟
- 登录：10 次/分钟
- 修改密码：10 次/分钟
- 找回密码 / 发送验证邮件：5 次/分钟
- 邮箱验证 / 重置密码：10 次/分钟
- 数据导出 / 注销账号：3 次/分钟
- GitHub OAuth 登录入口 / 回调：20 次/分钟
- 聊天：30 次/分钟
- 上传附件：20 次/分钟
- 模型连接测试：10 次/分钟
- 知识库上传：20 次/分钟
- 知识库添加文本：30 次/分钟
- 知识库重建索引：5 次/分钟
- 知识库搜索：60 次/分钟
- 联网搜索：20 次/分钟
- 网页读取：20 次/分钟

健康检查接口和 `/metrics` 不受限流影响。超过限制时返回 `429`。

单机开发默认使用进程内存。生产环境配置 `REDIS_URL` 后，限流会切换到 Redis，多个 API 实例共享额度：

```env
REDIS_URL="redis://:password@redis:6379/0"
REDIS_REQUIRED=true
```

Redis 不可用时默认失败开放（`skipOnError`），避免限流组件影响整个服务；生产编排会让 `/health/ready` 返回 `503`，便于负载均衡摘除实例。

如果部署在 Nginx 或其他反向代理后面，需要在 Fastify 中开启 `trustProxy`，否则所有请求会被识别为代理的 IP。对应配置：

```env
TRUST_PROXY=true
```

## 登录会话

- 勾选“保持登录”时会话有效期为 30 天，不勾选为 1 天
- 会话令牌保存在 `HttpOnly + SameSite=Lax` Cookie 中，前端 JavaScript 无法读取
- 生产环境默认使用 `Secure` Cookie，要求站点通过 HTTPS 访问
- 每个设备登录后都有独立会话，数据库只保存 token 的 SHA-256 哈希
- 账户面板可以查看登录设备、最近使用时间、IP 和浏览器，并单独撤销某个设备
- 修改密码会删除该账号的全部旧会话，并签发新的会话 Cookie
- “退出所有设备”会删除该账号的全部会话
- 会话过期或已失效时，`/api/auth/me` 等需要登录的接口返回 `401`

### CSRF 与会话安全

- 所有 `POST`、`PATCH`、`DELETE` 请求都会校验 `Origin` / `Referer`
- 存在登录 Cookie 时，还必须携带与 `cai_csrf` Cookie 匹配的 `x-csrf-token` 请求头
- 登录和注册接口也有来源校验，防止登录 CSRF
- 认证接口统一返回 `Cache-Control: no-store`

### 登录锁定

- 密码至少 10 位，拒绝常见弱密码和包含邮箱地址的密码
- 默认连续失败 5 次后锁定 15 分钟
- 锁定按账号生效，同时保留按 IP 的接口限流
- 锁定期间返回 `429` 和 `Retry-After`
- 登录成功后会清零失败次数

```env
AUTH_MAX_FAILED_ATTEMPTS=5
AUTH_LOCK_MINUTES=15
```

### 数据导出与注销

登录用户可以在账户面板：

- 导出完整账号数据
- 注销账号

数据导出：

```text
GET /api/auth/export
```

返回 JSON，包含：

- 账号基本信息
- 会话和消息
- 分组、提示词
- 知识库和文档文本
- 最近安全活动

不会导出密码哈希、会话 token、邮件 token 或附件服务器路径。

注销账号：

```text
DELETE /api/auth/account
```

要求：

- 当前密码
- 确认文本 `DELETE`

注销会在事务中删除会话、消息、附件记录、分组、提示词、知识库、文档、登录会话和审计日志，然后删除用户；事务提交后会清理附件和知识库原始文件。注销完成后当前 Cookie 会被清除。

### 审计日志

认证相关事件会写入 `AuthAuditLog` 表，包括：

- 注册、登录成功、登录失败、登录锁定
- 退出登录、退出所有设备、撤销设备
- 修改密码、申请重置密码、重置密码
- 发送验证邮件、完成邮箱验证

账户面板可以查看最近 30 条安全活动。日志不记录密码、会话 token 或邮件 token。

### 邮箱验证与找回密码

需要配置 SMTP：

```env
APP_PUBLIC_URL="https://cai.example.com"
SMTP_HOST="smtp.example.com"
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=""
SMTP_PASS=""
MAIL_FROM="CAI <no-reply@example.com>"
```

- 验证链接有效期 24 小时
- 重置链接有效期 1 小时，只能使用一次
- 重置成功后撤销全部会话
- 未配置 SMTP 时，注册和登录仍可用，但邮箱验证和找回密码不可用
- `AUTH_DEV_EXPOSE_TOKENS=true` 只允许在测试环境使用

## 上传校验

附件上传会同时检查：

- 扩展名是否在支持列表内
- PDF 是否以 `%PDF-` 开头
- DOCX / XLSX 是否为 ZIP 容器
- 文本文件是否为有效 UTF-8，且不包含二进制空字符
- JSON 文件是否能正常解析
- 文件大小是否超过 10MB

即使文件通过校验，解析失败时仍会返回 `422`。

### 账号存储配额

可以限制每个账号的附件和知识库文件总量：

```env
USER_STORAGE_QUOTA_MB=1024
```

`0` 表示不限制。上传前会统计该账号的附件和知识库文档大小，超过配额返回 `413`。

### 知识库后台索引

知识库文档会先完成文本提取和切分并写入数据库，再由 worker 后台生成向量：

- 文档状态：`PROCESSING` → `READY`
- 失败重试 3 次，最终 `FAILED`
- 前端会自动轮询状态
- 未配置 Redis 时在 API 进程内后台执行
- 生产环境使用独立 worker

## 用量统计与周额度

页面顶部和侧栏提供“用量统计”面板，数据来自：

```text
GET /api/usage
```

统计当前用户本周和全部的：

- 会话数、活跃会话数
- 消息数、提问数、AI 回复数
- 输入 / 输出 / 总 Token
- 每日用量
- 模型分布

可以在 `.env` 或 `.env.prod` 设置每个用户每周的 Token 硬额度：

```env
WEEKLY_TOKEN_QUOTA=1000000
```

`0` 表示不限制。设置为正数后：

- 面板会显示已用百分比和剩余 Token
- 聊天入口会强制校验额度
- 达到上限后返回 `429`
- 拒绝次数计入 `cai_quota_rejections_total`

## 可观测性

生产环境提供：

- `/metrics` Prometheus 指标
- `X-Request-Id` 请求关联
- 结构化 Fastify 日志
- 可选 Sentry 异常上报
- `deploy/monitoring/alerts.yml` 告警规则

配置：

```env
SENTRY_DSN=""
SENTRY_TRACES_SAMPLE_RATE=0.1
METRICS_TOKEN=""
APP_VERSION=""
```

`METRICS_TOKEN` 为空时 `/metrics` 不鉴权，但生产 Nginx 不会把该路径暴露到公网。需要额外保护时可设置 token。

监控指标包括：

- HTTP 请求量和延迟
- 5xx 比例
- 模型调用次数、失败率和延迟
- 模型 Token 用量
- 配额拒绝次数
- 数据库 / Redis 依赖状态
- Node.js 进程指标

完整的生产部署、监控和回滚说明见 [deployment.md](deployment.md)。

## 数据库备份

项目提供 PowerShell 备份脚本，备份内容包括：

- MySQL 数据库
- `apps/api/uploads` 附件和知识库原始文件目录

执行：

```powershell
npm run db:backup
```

输出目录示例：

```text
backups/
└─ cai-20261201-120000/
   ├─ cai.sql
   └─ uploads/
```

`backups/` 已加入 `.gitignore`，不会提交到 GitHub。

建议至少每天备份一次，并定期把备份复制到另一台机器或对象存储。

生产环境使用：

```powershell
npm run db:backup:prod
```

它通过 Compose 容器备份数据库和 `cai_uploads` 卷，输出到 `backups/prod-YYYYMMDD-HHmmss/`。恢复步骤见 [deployment.md](deployment.md#恢复数据库)。

## 数据库恢复

恢复会覆盖当前数据库，请先停止应用。

```powershell
npm run db:restore -- -BackupDir backups/cai-20261201-120000
```

确认时输入 `YES`。如果备份目录中存在 `uploads`，附件和知识库原始文件也会恢复。

生产环境使用：

```powershell
npm run db:restore:prod -- -BackupDir backups/prod-20261201-120000
```

生产恢复会停止 API 和 worker，恢复数据库和上传文件卷后重新启动。

## 自动化测试

运行全部测试：

```powershell
npm test
```

端到端测试：

```powershell
npx playwright install chromium
npm run test:e2e
```

分别运行：

```powershell
npm run test -w @cai/api
npm run test -w @cai/web
npm run test:e2e
```

说明：

- API 测试需要 MySQL 可用
- E2E 会启动真实前后端，使用 Mock 模型
- API 测试使用独立测试用户，并在结束后清理
- Web 单元测试不依赖浏览器
- 测试不会调用真实模型；Mock 模型覆盖推理、内容和 Token 统计

## CI

仓库包含 GitHub Actions：

```text
.github/workflows/ci.yml
```

每次推送 `main` 或创建 Pull Request 时会：

1. 启动 MySQL 8.4
2. 安装依赖
3. 生成 Prisma Client
4. 应用数据库迁移
5. 构建前后端
6. 运行 API 和前端测试
7. 构建 API / Web Docker 镜像
8. 安装 Chromium 并运行 Playwright E2E

CI 使用 `AI_PROVIDER=mock`，不会消耗真实模型额度。

## 仍然需要注意

- 访客身份依赖客户端 `x-user-id`，不适合直接作为公网多租户服务
- 限流按 IP 生效，共享网络下的用户会共用额度
- 数据库和附件仍需自行做好异地备份
- 如果开放公网访问，建议增加 HTTPS、反向代理、防火墙和更严格的账号权限
