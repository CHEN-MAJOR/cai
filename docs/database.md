# Database

The first schema keeps the core chat loop small.

## Tables

### User

Reserved for login and multi-user isolation.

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
