# Database

数据库使用 MySQL + Prisma，覆盖账号、会话、消息、知识库、工具调用、认证会话和安全审计。

## Tables

### User

账号信息。

- `id`
- `name`
- `email`: 唯一邮箱
- `passwordHash`: scrypt 哈希
- `emailVerified` / `emailVerifiedAt`: 邮箱验证状态
- `failedLoginAttempts` / `lockedUntil`: 登录失败计数和临时锁定
- `lastLoginAt`
- `createdAt` / `updatedAt`

### UserSession

登录会话。

- `id`
- `userId`
- `tokenHash`: 会话 token 的 SHA-256 哈希
- `expiresAt`
- `lastUsedAt`
- `ipAddress`
- `userAgent`
- `createdAt`

### AuthToken

邮箱验证和密码重置的一次性 token。

- `id`
- `userId`
- `type`: `email_verify` 或 `password_reset`
- `tokenHash`
- `expiresAt`
- `usedAt`
- `createdAt`

### AuthAuditLog

认证安全审计日志。

- `id`
- `userId`: 用户删除后置空
- `email`
- `event`: 注册、登录、改密、重置密码、验证邮箱、撤销设备等
- `success`
- `ipAddress`
- `userAgent`
- `metadata`: 不含密码或 token 的附加信息
- `createdAt`

### Conversation

Stores one chat thread.

- `id`
- `userId`
- `title`
- `isFavorite`
- `isArchived`
- `groupId`
- `aiProvider`
- `aiModel`
- `knowledgeBaseId`
- `createdAt`
- `updatedAt`

### Message

Stores each chat message.

- `id`
- `conversationId`
- `role`: `SYSTEM`, `USER`, or `ASSISTANT`
- `content`
- `reasoningContent`: 推理模型的思考过程
- `aiProvider` / `aiModel`: 生成该条助手消息时使用的模型
- `promptTokens` / `completionTokens` / `totalTokens`: 模型返回的 Token 用量
- `citations`: 知识库引用来源
- `webCitations`: 联网来源
- `toolCalls`: Agent 工具调用记录
- `parentMessageId` / `variantIndex`: 消息分支
- `createdAt`

### KnowledgeBase

用户创建的知识库。

- `id`
- `userId`
- `name`
- `description`
- `createdAt`
- `updatedAt`

### KnowledgeDocument

知识库中的文档。

- `id`
- `knowledgeBaseId`
- `userId`
- `name`
- `mimeType`
- `size`
- `storagePath`
- `extractedText`
- `status`
- `createdAt`
- `updatedAt`

### KnowledgeChunk

文档切分后的检索片段。

- `id`
- `knowledgeBaseId`
- `documentId`
- `chunkIndex`
- `content`
- `embedding`: 语义向量
- `embeddingModel`: 生成向量使用的模型
- `createdAt`

## Migration

After MySQL is running and `apps/api/.env` has a valid `DATABASE_URL`, run:

```bash
docker compose exec -T mysql mysql -uroot -pcai_root -e "CREATE DATABASE IF NOT EXISTS cai_shadow;"
npm run prisma:migrate
```
