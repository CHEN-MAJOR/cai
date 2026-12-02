# 生产部署

本文说明 CAI 的生产部署方式：Docker Compose + Nginx + MySQL + Redis + Prometheus。

## 架构

```text
浏览器
  │ HTTPS 443
  ▼
Nginx (web 容器)
  ├─ 静态前端 /usr/share/nginx/html
  └─ /api、/health → api:4000
                       │
          ┌────────────┼─────────────┐
          ▼            ▼             ▼
        MySQL        Redis       Prometheus
                       │
                       ▼
                  worker（邮件 / 向量任务）
```

- 前端和 API 通过同一个域名访问，Cookie、CORS 和 CSRF 配置更简单
- MySQL、Redis、API 不直接暴露到公网
- Prometheus 只绑定 `127.0.0.1:9090`
- API 和 worker 使用同一个镜像，worker 只处理后台任务

## 环境要求

- Docker Engine 24+
- Docker Compose v2
- 一台有公网 IP 的 Linux 服务器
- 域名解析到服务器
- 80 / 443 端口可访问
- TLS 证书：`fullchain.pem` 和 `privkey.pem`

推荐服务器配置：

- 2 vCPU / 4 GB 内存起步
- 20 GB 以上磁盘
- 生产环境建议使用独立备份盘或对象存储

## 首次部署

### 1. 准备配置

```bash
cp .env.prod.example .env.prod
```

填写：

- `DOMAIN`
- `MYSQL_PASSWORD`
- `MYSQL_ROOT_PASSWORD`
- `REDIS_PASSWORD`
- 至少一个 AI 供应商 Key
- SMTP（邮箱验证和找回密码）
- `SENTRY_DSN`（可选）

注意：

- `MYSQL_PASSWORD`、`REDIS_PASSWORD` 会被拼进连接 URL，请使用 URL 安全字符
- `.env.prod` 已被 `.gitignore` 忽略，不要提交
- `WEEKLY_TOKEN_QUOTA` 现在是**每个用户每周的硬额度**，`0` 表示不限制

### 2. 准备证书

生产环境把 Let's Encrypt 或其他 CA 的证书放到：

```text
deploy/certs/fullchain.pem
deploy/certs/privkey.pem
```

本地或测试环境可以生成自签名证书：

```powershell
npm run cert:dev
```

Linux/macOS：

```bash
bash tools/generate-dev-cert.sh
```

自签名证书浏览器会提示不受信任，仅用于验证部署链路。

### 3. 启动

Windows：

```powershell
npm run deploy:prod
```

Linux/macOS：

```bash
chmod +x tools/*.sh
bash tools/deploy.sh
```

脚本会：

1. 生成版本号
2. 构建 API、worker、migrate、Web 镜像
3. 执行 `prisma migrate deploy`
4. 启动全部服务
5. 等待 API `/health/ready`
6. 检查 Nginx `/healthz`
7. 记录当前版本到 `.deploy/current`

首次部署时间会较长，因为需要下载和构建镜像。

### 4. 验证

```bash
curl -fsS https://你的域名/health/live
curl -fsS https://你的域名/health/ready
```

返回：

```json
{
  "ok": true,
  "service": "cai-api",
  "checks": {
    "database": "connected",
    "redis": "connected"
  }
}
```

然后打开：

```text
https://你的域名
```

## 发布与回滚

### 发布

Windows：

```powershell
npm run deploy:prod
```

Linux/macOS：

```bash
bash tools/deploy.sh
```

常用参数：

```powershell
# 只重启，不重新构建
npm run deploy:prod -- -SkipBuild

# 跳过迁移（仅限确认不需要迁移时）
npm run deploy:prod -- -SkipMigration
```

### 回滚应用版本

Windows：

```powershell
npm run rollback:prod
```

Linux/macOS：

```bash
bash tools/rollback.sh
```

回滚只会切换应用镜像，不会自动回滚数据库迁移。

生产迁移应遵循：

- 先加字段/表，再改代码
- 不直接删除旧字段
- 大表变更先评估锁表时间
- 迁移前做数据库备份

## 监控

### Prometheus

启动后访问：

```text
http://127.0.0.1:9090
```

通过 SSH 隧道访问：

```bash
ssh -L 9090:127.0.0.1:9090 user@server
```

抓取目标：

```text
api:4000/metrics
```

已提供指标：

- `cai_http_requests_total`
- `cai_http_request_duration_seconds`
- `cai_ai_requests_total`
- `cai_ai_request_duration_seconds`
- `cai_ai_tokens_total`
- `cai_quota_rejections_total`
- `cai_dependency_up`
- Node.js 进程和事件循环默认指标

### 告警规则

`deploy/monitoring/alerts.yml` 包含：

- API 不可用
- 5xx 比例过高
- P95 延迟过高
- 模型调用失败率过高
- 配额拒绝异常
- 数据库 / Redis 不可用

Prometheus 负责评估规则。要发送到钉钉、飞书、Slack、PagerDuty 或邮件，需要接入 Alertmanager，并把 `alertmanager` 的 webhook 指向对应服务。

### Sentry

在 `.env.prod` 设置：

```env
SENTRY_DSN="https://..."
SENTRY_TRACES_SAMPLE_RATE=0.1
```

API 的 5xx 和未捕获异常会上报 Sentry。默认不发送请求体、Cookie、密码或 token。

## Redis 与后台任务

生产 Compose 已内置 Redis：

- 分布式限流
- 邮件发送队列
- 知识库向量生成队列
- worker 独立消费

开发和测试没有 `REDIS_URL` 时会自动退回：

- 限流使用进程内存
- 邮件在请求内直接发送
- 知识库向量在 API 进程内后台生成

生产环境必须保持 Redis 可用。`REDIS_REQUIRED=true` 时，Redis 不可用会让 `/health/ready` 返回 `503`。

## 对象存储

默认使用本地卷：

```env
STORAGE_DRIVER=local
```

附件和知识库原始文件保存在 `cai_uploads` 卷。

如果要使用外部 S3 / MinIO：

```env
STORAGE_DRIVER=s3
S3_ENDPOINT="https://s3.example.com"
S3_REGION="us-east-1"
S3_BUCKET="cai"
S3_ACCESS_KEY_ID=""
S3_SECRET_ACCESS_KEY=""
S3_FORCE_PATH_STYLE=true
```

要求：

- bucket 已提前创建
- bucket 不开放公共读
- API 和 worker 都能访问该 endpoint
- 使用 S3 时，数据库备份脚本不再覆盖对象文件，需要单独备份 bucket

对象存储启用后，删除附件、删除知识库、注销账号都会同步删除 S3 对象。

## Token 配额

`WEEKLY_TOKEN_QUOTA` 现在会在聊天入口强制校验：

- 统计当前用户本周助手消息的总 Token
- 达到上限后返回 `429`
- 拒绝次数计入 `cai_quota_rejections_total`

示例：

```env
WEEKLY_TOKEN_QUOTA=1000000
```

设置为 `0` 表示不限制。

## 健康检查

- `/health/live`：进程存活，不检查依赖
- `/health/ready`：检查数据库；配置 Redis 时同时检查 Redis
- `/health/db`：只检查数据库
- `/healthz`：Nginx 自身健康检查

Docker 和 Nginx 的健康检查都已配置。

## 日志与请求 ID

- Nginx 为每个请求生成 `X-Request-Id`
- API 接受并回写 `X-Request-Id`
- Fastify 结构化日志包含 `reqId`
- 可在 Sentry、Prometheus 和容器日志之间关联同一请求

生产日志建议接入 Loki、ELK 或云日志服务，并保留至少 30 天。

## 备份

生产数据库不暴露端口，使用脚本通过容器备份：

Windows：

```powershell
npm run db:backup:prod
```

Linux/macOS：

```bash
bash tools/backup-prod.sh
```

输出：

```text
backups/
└─ prod-20261201-120000/
   ├─ cai.sql
   └─ uploads.tar.gz
```

备份内容包括：

- MySQL 数据库
- `cai_uploads` 卷中的附件和知识库原始文件

建议：

- 每天备份数据库和上传文件
- 备份文件复制到另一台机器或对象存储
- 每季度做一次恢复演练

### 恢复数据库

恢复会覆盖当前数据。使用脚本：

Windows：

```powershell
npm run db:restore:prod -- -BackupDir backups/prod-20261201-120000
```

Linux/macOS：

```bash
bash tools/restore-prod.sh backups/prod-20261201-120000
```

确认时输入 `YES`。脚本会：

1. 停止 API 和 worker
2. 恢复 MySQL
3. 恢复 `cai_uploads` 卷
4. 重新启动 API 和 worker

恢复后检查 `/health/ready`，确认无误再放开流量。

## 安全清单

部署前确认：

- 已使用 HTTPS
- `.env.prod` 没有提交到 Git
- MySQL 和 Redis 没有映射到公网
- `AUTH_DEV_EXPOSE_TOKENS=false`
- `METRICS_TOKEN` 按需设置
- 防火墙只开放 80/443 和必要的 SSH
- 已配置数据库备份
- 已配置 Sentry 或日志收集
- 已测试回滚

## 常见问题

### 浏览器登录后立刻退出

检查：

- 是否通过 HTTPS 访问
- `AUTH_COOKIE_SECURE` 是否为 true
- 反向代理是否传递 `X-Forwarded-Proto`
- 域名是否与 `DOMAIN` 一致

### Nginx 启动失败

检查证书文件是否存在：

```text
deploy/certs/fullchain.pem
deploy/certs/privkey.pem
```

并验证配置：

```bash
docker run --rm --add-host api:127.0.0.1 \
  -v "$PWD/deploy/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  -v "$PWD/deploy/certs:/etc/nginx/certs:ro" \
  nginx:1.27-alpine nginx -t
```

### Prometheus 没有数据

检查：

- API 容器是否健康
- `docker compose logs prometheus`
- 是否能访问 `http://api:4000/metrics`
- 设置 `METRICS_TOKEN` 时，Prometheus 抓取配置需要带 Authorization

### 邮件没有发送

检查：

- SMTP 配置
- worker 日志
- Redis 是否可用
- `npm run deploy:prod` 后 worker 是否启动

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml logs -f worker
```
